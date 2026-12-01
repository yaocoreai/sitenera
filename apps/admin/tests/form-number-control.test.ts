import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

function installDom() {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id=\"root\"></div></body></html>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.HTMLInputElement = window.HTMLInputElement;
  globalThis.Element = window.Element;
  globalThis.Node = window.Node;
  globalThis.DocumentFragment = window.DocumentFragment;
  globalThis.Event = window.Event;
  globalThis.InputEvent = window.InputEvent;
  globalThis.FocusEvent = window.FocusEvent;
  globalThis.getComputedStyle = window.getComputedStyle.bind(window);
  globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return dom;
}

test("number fields stay numbers after blur and submit", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalHtmlElement = globalThis.HTMLElement;
  const originalHtmlInput = globalThis.HTMLInputElement;
  const originalElement = globalThis.Element;
  const originalNode = globalThis.Node;
  const originalFragment = globalThis.DocumentFragment;
  const originalEvent = globalThis.Event;
  const originalInputEvent = globalThis.InputEvent;
  const originalFocusEvent = globalThis.FocusEvent;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
  const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
  const originalActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const dom = installDom();
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
  });
  const root = createRoot(document.getElementById("root")!);
  const schema = z.object({ maxAgeDays: z.number().int().min(1) });
  let methods: { getValues: () => { maxAgeDays?: number }; handleSubmit: (onValid: (values: { maxAgeDays: number }) => void) => (event?: unknown) => Promise<void> } | undefined;
  const submitted: { maxAgeDays?: number }[] = [];
  try {
    const [{ default: FormNumberControl }, { FormProvider, useForm }, { zodResolver }] = await Promise.all([
      server.ssrLoadModule("/common/form/number/index.tsx"),
      server.ssrLoadModule("react-hook-form"),
      server.ssrLoadModule("@hookform/resolvers/zod"),
    ]);
    function Harness() {
      const form = useForm({
        defaultValues: { maxAgeDays: 180 },
        resolver: zodResolver(schema),
        mode: "onBlur",
      });
      methods = form;
      return React.createElement(FormProvider, form,
        React.createElement("form", {
          onSubmit: (event: Event) => {
            event.preventDefault();
            void form.handleSubmit((values: { maxAgeDays: number }) => {
              submitted.push(values);
            })(event);
          },
        },
        React.createElement(FormNumberControl, {
          fieldSchema: { name: "maxAgeDays", label: "Cookie lifetime (days)", type: "number", required: true },
        }),
        React.createElement("button", { type: "submit" }, "Save")),
      );
    }
    await act(async () => { root.render(React.createElement(Harness)); });
    const input = document.querySelector("input");
    assert.ok(input instanceof window.HTMLInputElement);
    const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    assert.ok(valueSetter);
    const typeValue = async (next: string) => {
      await act(async () => {
        valueSetter.call(input, next);
        input.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
        input.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
      });
    };

    await typeValue("30");
    assert.equal(methods?.getValues().maxAgeDays, 30);
    assert.equal(typeof methods?.getValues().maxAgeDays, "number");
    assert.equal(schema.safeParse(methods?.getValues()).success, true);

    await act(async () => { document.querySelector("button")?.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    assert.equal(submitted.at(-1)?.maxAgeDays, 30);

    await typeValue("");
    assert.equal(methods?.getValues().maxAgeDays, undefined);
    const empty = schema.safeParse(methods?.getValues());
    assert.equal(empty.success, false);
    if (!empty.success) {
      assert.equal(empty.error.issues.some((issue) => issue.message.includes("received string")), false);
    }
  } finally {
    await act(async () => { root.unmount(); });
    await server.close();
    dom.window.close();
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.HTMLElement = originalHtmlElement;
    globalThis.HTMLInputElement = originalHtmlInput;
    globalThis.Element = originalElement;
    globalThis.Node = originalNode;
    globalThis.DocumentFragment = originalFragment;
    globalThis.Event = originalEvent;
    globalThis.InputEvent = originalInputEvent;
    globalThis.FocusEvent = originalFocusEvent;
    globalThis.getComputedStyle = originalGetComputedStyle;
    globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    globalThis.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
  }
});
