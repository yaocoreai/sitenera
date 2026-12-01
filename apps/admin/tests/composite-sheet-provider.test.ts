import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { createServer } from "vite";

import type { CompositeFrameInput, CompositeHostApi } from "../src/common/form/composite-host-context";
import { compositeFramePresentation, sameCompositeFramePresentation } from "@admin/common/form/composite-frame-title";

test("replacing a nested sheet detaches its draft and callbacks from the next sheet", async (t) => {
  const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
    plugins: [{
      name: "test-sheet-animation",
      enforce: "pre",
      load(id) {
        if (!id.endsWith("/common/shell/page-sheet.tsx")) return;
        return `
          export const sheets = new Map();
          export function PageSheet(props) {
            sheets.set(props.title, props);
            return props.children;
          }
        `;
      },
    }],
  });
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "http://localhost" });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = document.getElementById("root")!;
  const root = createRoot(container);
  try {
    const [{ CompositeSheetProvider }, { useOptionalCompositeHost }, { sheets }] = await Promise.all([
      server.ssrLoadModule("/common/form/composite-sheet-provider.tsx"),
      server.ssrLoadModule("/common/form/composite-host-context.tsx"),
      server.ssrLoadModule("/common/shell/page-sheet.tsx"),
    ]);
    t.mock.method(Date, "now", () => 1000);

    let host: CompositeHostApi | undefined;
    function CaptureHost() {
      host = useOptionalCompositeHost();
      return null;
    }
    function Draft({ initial }: { initial: string }) {
      const [value] = useState(initial);
      return createElement("output", null, value);
    }
    const changes: Array<[string, unknown]> = [];
    const callbacks = new Map<string, (value: unknown) => void>();
    const frame = (title: string): CompositeFrameInput => ({
      title,
      breadcrumbLabel: title,
      value: title,
      onLiveChange: (value) => changes.push([title, value]),
      render: ({ value, onChange }) => {
        callbacks.set(title, onChange);
        return createElement(Draft, { initial: String(value) });
      },
    });
    const drafts = () => Array.from(container.querySelectorAll("output"), (output) => output.textContent);

    await act(() => root.render(createElement(CompositeSheetProvider, null, createElement(CaptureHost))));
    assert.ok(host);
    const api = host;
    await act(() => api.openRoot(frame("Root")));
    await act(() => api.push(frame("First")));
    const staleChange = callbacks.get("First")!;
    const firstSheet = sheets.get("Level 2 · First");
    await act(() => {
      firstSheet.onOpenChange(false);
      api.jumpTo(0);
      api.push(frame("Second"));
    });
    assert.deepEqual(drafts(), ["Root", "Second"]);
    await act(() => staleChange("Late change"));
    await act(() => callbacks.get("Second")!("Current change"));
    assert.deepEqual(changes, [["Second", "Current change"]]);

    const activeSheet = sheets.get("Level 2 · Second");
    await act(() => {
      activeSheet.onOpenChange(false);
      firstSheet.onCloseAutoFocus({ preventDefault() {} });
    });
    assert.equal(host.depth, 2);
    await act(() => activeSheet.onCloseAutoFocus({ preventDefault() {} }));
    assert.equal(host.depth, 1);

    const staleRootChange = callbacks.get("Root")!;
    await act(() => api.openRoot(frame("New root")));
    await act(() => staleRootChange("Late root change"));
    assert.deepEqual(drafts(), ["New root"]);
    assert.deepEqual(changes, [["Second", "Current change"]]);
  } finally {
    t.mock.restoreAll();
    await act(() => root.unmount());
    await server.close();
    dom.window.close();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test("an unchanged editor title does not count as a new presentation", () => {
  const frame = {
    title: "Item",
    description: "Edit the item",
    summarize: (draft: unknown) => {
      const record = draft as { title?: string; body?: string };
      return { title: record.title ?? "", breadcrumbLabel: record.title ?? "", literal: true };
    },
  };
  const first = compositeFramePresentation(frame, { title: "Hello", body: "One" });
  const second = compositeFramePresentation(frame, { title: "Hello", body: "Two" });
  assert.equal(sameCompositeFramePresentation(first, second), true);
  const renamed = compositeFramePresentation(frame, { title: "Next", body: "Two" });
  assert.equal(sameCompositeFramePresentation(first, renamed), false);
});
