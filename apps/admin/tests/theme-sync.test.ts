import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createServer } from "vite";

test("theme sync requires an explicit request and a progress route can retry only its own operation", async () => {
  const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const server = await createServer({
    root: adminRoot, configFile: false, logLevel: "silent", appType: "custom",
    server: { middlewareMode: true, ws: false }, resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("https://site.example") },
  });
  const dom = new JSDOM('<div id="root"></div>', { url: "https://admin.example" });
  const original = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT, fetch: globalThis.fetch };
  const requests: unknown[] = [];
  const responses = [
    Response.json({ error: { message: "CMS field needs a data migration" } }, { status: 409 }),
    Response.json({ data: { siteId: "site", modules: 1, properties: 1 } }),
  ];
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (input: URL, init: RequestInit) => {
      assert.equal(input.pathname, "/_/admin/cms-sync/sync");
      assert.equal(init.method, "POST");
      requests.push(JSON.parse(String(init.body)));
      assert.ok(responses[0], "unexpected extra sync request");
      return responses.shift();
    },
  });
  const container = document.getElementById("root")!;
  const root = createRoot(container);
  try {
    const { QueryClient, QueryClientProvider } = await server.ssrLoadModule("@tanstack/react-query");
    const { createMemoryRouter, RouterProvider } = await server.ssrLoadModule("react-router");
    const { default: ThemeSyncPage } = await server.ssrLoadModule("/features/cms/sync/pages/sync-page.tsx");
    const { startThemeSync } = await server.ssrLoadModule("/features/cms/sync/lib/sync-operation.ts");
    const client = new QueryClient();
    const router = createMemoryRouter([
      { path: "/cms/sync", Component: ThemeSyncPage },
      { path: "/cms/themes", Component: () => "Theme list" },
    ], { initialEntries: ["/cms/sync?mode=replace"] });
    await act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
    assert.match(container.textContent ?? "", /Start a theme sync from the Theme page/);
    assert.deepEqual(requests, []);

    await act(async () => {
      const operation = startThemeSync(client, "site", "replace");
      assert.equal(startThemeSync(client, "site", "add"), operation);
      await router.navigate("/cms/sync?mode=replace", { state: { themeSyncId: operation.id } });
    });
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /needs a data migration/);
    assert.deepEqual(requests, [{ mode: "replace" }]);

    await act(async () => { await router.navigate("/cms/sync?mode=replace"); });
    assert.match(container.textContent ?? "", /Start a theme sync from the Theme page/);
    assert.equal(requests.length, 1);

    await act(async () => { await router.navigate(-1); });
    const retry = [...container.querySelectorAll("button")].find(button => button.textContent === "Retry");
    assert.ok(retry);
    await act(async () => retry.click());
    assert.equal(router.state.location.pathname, "/cms/themes");
    assert.deepEqual(requests, [{ mode: "replace" }, { mode: "replace" }]);
    router.dispose();
    client.clear();
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    Object.assign(globalThis, original);
    await server.close();
  }
});
