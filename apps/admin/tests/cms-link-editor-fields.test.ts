import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { createServer } from "vite";

test("a saved custom link shows its resolved destination while keeping its reference", async () => {
  const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const server = await createServer({
    root: adminRoot, configFile: false, logLevel: "silent", appType: "custom",
    server: { middlewareMode: true }, resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("https://site.example") },
  });
  const dom = new JSDOM('<div id="root"></div>', { url: "https://admin.example" });
  const original = { window: globalThis.window, document: globalThis.document, IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.getElementById("root")!;
  const root = createRoot(container);
  const { QueryClient, QueryClientProvider } = await server.ssrLoadModule("@tanstack/react-query");
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, gcTime: Infinity } } });
  try {
    const { CmsSiteProvider, cmsSiteQueryKey } = await server.ssrLoadModule("/features/cms/site/site-state.tsx");
    const { CmsLinkEditorFields, draftToLink, linkToDraft } = await server.ssrLoadModule("/features/cms/form/link-editor-fields.tsx");
    const stored = { reference: "asset.link", id: "docs", target: "_blank" };
    const key = ["resolve", "cms-asset", "site", "batch", ["cms:docs"]];
    const destination = (name: string, url: string) => [{ key: "cms:docs", item: { id: "docs", kind: "cmsAsset", type: "link", name, url } }];
    client.setQueryData(cmsSiteQueryKey, { id: "site" });
    client.setQueryData(key, destination("Documentation page", "/docs"));
    let current = linkToDraft(stored);
    function Host() {
      const [value, onChange] = useState({ ...current, title: "Body text" });
      current = value;
      return createElement(CmsLinkEditorFields, { value, onChange, siteId: "site" });
    }
    const refresh = async (items: ReturnType<typeof destination>) => {
      await act(async () => { client.setQueryData(key, items); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
    };
    await act(async () => root.render(createElement(QueryClientProvider, { client },
      createElement(CmsSiteProvider, null, createElement(Host)))));
    assert.equal(container.querySelector("button")?.textContent, "Documentation page");
    assert.equal(container.querySelector("p")?.textContent, "/docs");
    await refresh(destination("API guide", "#var"));
    assert.equal(container.querySelector("button")?.textContent, "API guide");
    assert.equal(container.querySelector("p")?.textContent, "#var");
    assert.deepEqual(draftToLink(current), stored);
    await refresh([]);
    assert.equal(container.querySelector("button")?.textContent, "docs");
    assert.equal(container.querySelector("p"), null);
    assert.deepEqual(draftToLink(current), stored);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    await server.close();
    dom.window.close();
    Object.assign(globalThis, original);
  }
});
