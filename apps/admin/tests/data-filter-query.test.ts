import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, useState } from "react";
import type { Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";

import { useAppDataFilterQuery } from "../src/common/data/use-data-filter-query.ts";

test("retains current filters and rejects stale URL writes when recording is turned off", async (t) => {
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  let root: Root | undefined;
  let router: ReturnType<typeof createMemoryRouter> | undefined;
  t.after(async () => {
    await act(async () => root?.unmount());
    router?.dispose();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });

  const { createRoot } = await import("react-dom/client");
  const defaults = { keyword: "", local: "" };
  const fields = [{ name: "keyword", type: "input" }, { name: "local", type: "input", queryValue: false as const }];
  let active!: ReturnType<typeof useAppDataFilterQuery<typeof defaults>>;
  let disable!: () => void;
  function Probe() {
    const [enabled, setEnabled] = useState(true);
    active = useAppDataFilterQuery({ urlQuery: enabled ? "tracked" : false, defaults, fields });
    disable = () => setEnabled(false);
    return null;
  }

  const initial = new URLSearchParams({ tracked: '{"keyword":"Old","local":"Ignored"}', keep: "1" });
  const testRouter = createMemoryRouter([{ path: "/", Component: Probe }], { initialEntries: [`/?${initial}`] });
  const testRoot = createRoot(dom.window.document.getElementById("root")!);
  router = testRouter;
  root = testRoot;
  await act(async () => testRoot.render(createElement(RouterProvider, { router: testRouter })));
  assert.deepEqual(active.values, { keyword: "Old", local: "" });

  await act(async () => active.setValues({ keyword: "New", local: "Preserve" }));
  assert.deepEqual(active.values, { keyword: "New", local: "Preserve" });
  assert.equal(new URLSearchParams(testRouter.state.location.search).get("tracked"), '{"keyword":"New"}');
  await act(async () => testRouter.navigate(-1));
  assert.deepEqual(active.values, { keyword: "Old", local: "Preserve" });

  const staleSubmit = active.setValues;
  await act(async () => disable());
  await act(async () => staleSubmit({ keyword: "Stale", local: "Stale" }));
  assert.deepEqual(active.values, { keyword: "Old", local: "Preserve" });
  assert.equal(testRouter.state.location.search, `?${initial}`);

  await act(async () => active.setValues({ keyword: "Local filter", local: "Local data" }));
  assert.deepEqual(active.values, { keyword: "Local filter", local: "Local data" });
  await act(async () => active.reset());
  assert.deepEqual(active.values, defaults);
  assert.equal(testRouter.state.location.search, `?${initial}`);
});
