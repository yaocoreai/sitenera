import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createServer } from "vite";

test("a dashboard preset rolls over when visible and a custom range stays fixed", async (t) => {
  const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false },
    resolve: { alias: { "@admin": adminRoot } },
  });
  t.after(() => server.close());
  const { useAnalyticsRange } = await server.ssrLoadModule("/features/analytics/components/analytics-range.tsx") as
    typeof import("../src/features/analytics/components/analytics-range.tsx");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, sessionStorage: dom.window.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-27T15:59:50Z") });
  let active!: ReturnType<typeof useAnalyticsRange>;
  let visibility = "visible";
  Object.defineProperty(dom.window.document, "visibilityState", { get: () => visibility });
  function Probe() {
    active = useAnalyticsRange(true, "Asia/Shanghai", true);
    return null;
  }
  const router = createMemoryRouter([{ path: "/", Component: Probe }], { initialEntries: ["/?days=7"] });
  const root = createRoot(dom.window.document.getElementById("root")!);
  t.after(async () => {
    await act(() => root.unmount());
    router.dispose();
    dom.window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  await act(() => root.render(createElement(RouterProvider, { router })));
  assert.equal(active.to, "2026-11-27");

  function dispatchVisibility(next: string) {
    visibility = next;
    dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
  }

  t.mock.timers.tick(20_000);
  await act(() => dispatchVisibility("hidden"));
  assert.equal(active.to, "2026-11-27");
  await act(() => dispatchVisibility("visible"));
  assert.equal(active.from, "2026-11-22");
  assert.equal(active.to, "2026-11-28");
  assert.equal(new URLSearchParams(router.state.location.search).get("days"), "7");

  t.mock.timers.tick(86_400_000);
  await act(() => dom.window.dispatchEvent(new dom.window.Event("focus")));
  assert.equal(active.to, "2026-11-29");

  await act(() => active.setRange({ from: "2026-11-21", to: "2026-11-27" }));
  t.mock.timers.tick(86_400_000);
  await act(() => dispatchVisibility("visible"));
  assert.equal(active.from, "2026-11-21");
  assert.equal(active.to, "2026-11-27");
  assert.equal(new URLSearchParams(router.state.location.search).get("days"), null);
});
