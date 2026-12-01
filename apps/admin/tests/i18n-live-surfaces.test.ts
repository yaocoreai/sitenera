import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { act, createElement, useEffect } from "react";
import { createServer } from "vite";

import { textHash } from "../scripts/i18n/hash.ts";
import { scanFile } from "../scripts/i18n/scan.ts";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

async function mountAdminDom(t: TestContext) {
  const server = await createServer({
    root: adminRoot,
    configFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true },
    resolve: { alias: { "@admin": adminRoot } },
    esbuild: { jsx: "automatic" },
  });
  t.after(() => server.close());
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost", pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.getElementById("root")!);
  t.after(async () => {
    await act(() => root.unmount());
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });

  return { dom, root, server };
}

test("the open keyword trend translates its chart heading and metrics as results arrive", async (t) => {
  const { root, server } = await mountAdminDom(t);
  const [{ setLocale }, { installManifest }, { applyScenes, setActiveLocale }, { PerformanceTrend }] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/manifest.ts"),
    server.ssrLoadModule("/common/i18n/store.ts"),
    server.ssrLoadModule("/features/analytics/rankings/trends.tsx"),
  ]);
  const scene = "admin-ui.features.analytics.rankings.trends";
  const file = new URL("../src/features/analytics/rankings/trends.tsx", import.meta.url);
  const { texts } = scanFile(fileURLToPath(file), readFileSync(file, "utf8"), { root: adminRoot, descriptions: [] });
  const heading = "Search performance trend";
  const metric = "Average position";
  installManifest({ [scene]: { texts } });
  setLocale("zh");
  setActiveLocale("zh");
  await act(() => root.render(createElement(PerformanceTrend, { rows: [], keyword: "fixture", engine: "Google", children: null })));
  const readHeading = () => document.querySelector("h3")?.textContent;
  const readMetric = () => document.querySelector('option[value="position"]')?.textContent;
  assert.equal(readHeading(), heading);
  assert.equal(readMetric(), metric);
  assert.equal(texts[textHash(metric)], metric);

  await act(() => applyScenes("zh", { [scene]: { stamp: "1", texts: { [textHash(heading)]: "\u641c\u7d22\u8868\u73b0\u8d8b\u52bf" } } }));
  assert.equal(readHeading(), "\u641c\u7d22\u8868\u73b0\u8d8b\u52bf");
  assert.equal(readMetric(), metric);

  await act(() => applyScenes("zh", { [scene]: { stamp: "2", texts: {
    [textHash(heading)]: "\u641c\u7d22\u8868\u73b0\u8d8b\u52bf",
    [textHash(metric)]: "\u5e73\u5747\u6392\u540d",
  } } }));
  assert.equal(readMetric(), "\u5e73\u5747\u6392\u540d");
});

test("open confirmation dialogs and form errors use translations as soon as they arrive", async (t) => {
  const { root, server } = await mountAdminDom(t);
  const [
    { setLocale },
    { installManifest },
    { applyScenes, setActiveLocale },
    { ConfirmProvider, useConfirm },
    { FieldError },
  ] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/manifest.ts"),
    server.ssrLoadModule("/common/i18n/store.ts"),
    server.ssrLoadModule("/common/ui/confirm-provider.tsx"),
    server.ssrLoadModule("/common/ui/field.tsx"),
  ]);
  const scene = "admin-ui.test-live";
  const formMessage = "Form submission failed";
  const validationMessage = "Custom form validation failed";
  const confirmTitle = "Confirm action";
  const messages = [formMessage, validationMessage, confirmTitle];
  installManifest({ [scene]: { context: "live surfaces", texts: Object.fromEntries(messages.map((message) => [textHash(message), message])) } });
  setLocale("zh");
  setActiveLocale("zh");

  function OpenConfirmation() {
    const confirm = useConfirm();
    useEffect(() => { void confirm({}); }, [confirm]);
    return null;
  }

  await act(() => root.render(createElement(ConfirmProvider, null,
    createElement(OpenConfirmation),
    createElement(FieldError, { children: formMessage }),
    createElement(FieldError, { errors: [{ message: validationMessage }, { message: formMessage }] }),
  )));
  const readSurfaces = () => ({
    dialog: document.querySelector('[role="alertdialog"] [data-slot="alert-dialog-title"]')?.textContent,
    form: document.querySelector('[data-slot="field-error"]')?.textContent,
    validation: Array.from(document.querySelectorAll('[data-slot="field-error"] li'), (entry) => entry.textContent),
  });
  assert.deepEqual(readSurfaces(), { dialog: confirmTitle, form: formMessage, validation: [validationMessage, formMessage] });

  await act(() => applyScenes("zh", { [scene]: { stamp: "partial", texts: {
    [textHash(confirmTitle)]: "\u786e\u8ba4\u64cd\u4f5c",
    [textHash(formMessage)]: "\u8868\u5355\u63d0\u4ea4\u5931\u8d25",
  } } }));
  assert.deepEqual(readSurfaces(), { dialog: "\u786e\u8ba4\u64cd\u4f5c", form: "\u8868\u5355\u63d0\u4ea4\u5931\u8d25", validation: [validationMessage, "\u8868\u5355\u63d0\u4ea4\u5931\u8d25"] });

  await act(() => applyScenes("zh", { [scene]: { stamp: "complete", texts: {
    [textHash(confirmTitle)]: "\u786e\u8ba4\u64cd\u4f5c",
    [textHash(formMessage)]: "\u8868\u5355\u63d0\u4ea4\u5931\u8d25",
    [textHash(validationMessage)]: "\u81ea\u5b9a\u4e49\u8868\u5355\u6821\u9a8c\u5931\u8d25",
  } } }));
  assert.deepEqual(readSurfaces(), { dialog: "\u786e\u8ba4\u64cd\u4f5c", form: "\u8868\u5355\u63d0\u4ea4\u5931\u8d25", validation: ["\u81ea\u5b9a\u4e49\u8868\u5355\u6821\u9a8c\u5931\u8d25", "\u8868\u5355\u63d0\u4ea4\u5931\u8d25"] });
});

test("a mounted theme label can register again after its pending work disappears", async (t) => {
  const { dom, root, server } = await mountAdminDom(t);
  const [{ setLocale }, { ExactUiTextProvider, useExactUiText }] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/ui-text.tsx"),
  ]);
  setLocale("zh");
  const label = "Page background";
  const requests: boolean[] = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new URL(String(url)).pathname, "/_/admin/translation/ui");
    const { follow, texts } = JSON.parse(String(options?.body));
    assert.deepEqual(texts, [label]);
    requests.push(follow === true);
    if (requests.length === 1) return Response.json({ data: { translations: {}, pending: [label] } });
    if (follow) return Response.json({ data: { translations: {}, pending: [] } });
    return Response.json({ data: { translations: { [label]: "\u9875\u9762\u80cc\u666f" }, pending: [] } });
  });

  function Label() {
    return createElement("h1", null, useExactUiText()(label));
  }

  await act(() => root.render(createElement(ExactUiTextProvider, { texts: [label] }, createElement(Label))));
  for (let attempt = 0; requests.length < 2 && attempt < 40; attempt++) {
    await act(() => wait(50));
  }
  assert.deepEqual(requests, [true, true]);
  assert.equal(document.querySelector("h1")?.textContent, label);

  await act(() => { dom.window.dispatchEvent(new dom.window.Event("focus")); });
  assert.deepEqual(requests, [true, true, true, false]);
  assert.equal(document.querySelector("h1")?.textContent, "\u9875\u9762\u80cc\u666f");
});

test("dynamic theme labels pause their requests offline and resume on reconnect", async (t) => {
  const { dom, root, server } = await mountAdminDom(t);
  const [{ setLocale }, { ExactUiTextProvider, useExactUiText }] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/ui-text.tsx"),
  ]);
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const network = { onLine: false };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: network });
  t.after(() => {
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    else Reflect.deleteProperty(globalThis, "navigator");
  });

  const label = "Page background";
  const requests: AbortSignal[] = [];
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    requests.push(options!.signal!);
    if (requests.length === 1) {
      await release.promise;
      return Response.json({ data: { translations: { [label]: "\u65e7\u8bd1\u6587" }, pending: [] } });
    }
    return Response.json({ data: { translations: { [label]: "\u9875\u9762\u80cc\u666f" }, pending: [] } });
  });
  function Label() {
    return createElement("h1", null, useExactUiText()(label));
  }

  setLocale("zh");
  await act(() => root.render(createElement(ExactUiTextProvider, { texts: [label] }, createElement(Label))));
  assert.equal(requests.length, 0);
  assert.equal(document.querySelector("h1")?.textContent, label);

  const connect = (onLine: boolean) => {
    network.onLine = onLine;
    dom.window.dispatchEvent(new dom.window.Event(onLine ? "online" : "offline"));
  };
  await act(() => connect(true));
  assert.equal(requests.length, 1);
  await act(() => connect(false));
  assert.equal(requests[0]!.aborted, true);
  await act(() => connect(true));
  await act(() => release.resolve());
  assert.equal(requests.length, 2);
  assert.equal(document.querySelector("h1")?.textContent, "\u9875\u9762\u80cc\u666f");
});

test("shares incremental and corrected translations between overlapping dynamic label lists", async (t) => {
  const { root, server } = await mountAdminDom(t);
  const [{ setLocale }, { ExactUiTextProvider, useExactUiText }] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/ui-text.tsx"),
  ]);
  const label = "Page background";
  const other = "Body color";
  const extra = "Corner radius";
  let translation: string | undefined = "\u9875\u9762\u80cc\u666f";
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { texts } = JSON.parse(String(options?.body));
    calls += 1;
    if (texts.includes(other)) return Response.json({
      data: { translations: { [other]: "\u6b63\u6587\u989c\u8272" }, pending: [label] },
    });
    return Response.json({
      data: {
        translations: Object.fromEntries(texts.flatMap((text: string) => text === label
          ? translation ? [[text, translation]] : []
          : [[text, "\u53c2\u6570"]])),
        pending: [],
      },
    });
  });

  function Labels({ second = false }: { second?: boolean }) {
    const exact = useExactUiText();
    return createElement("section", { id: second ? "secondary" : "primary" },
      createElement("h2", null, exact(label)),
      createElement("p", null, exact(second ? extra : other)));
  }
  function Page({ secondaryLabel }: { secondaryLabel?: string }) {
    return createElement("main", null,
      createElement(ExactUiTextProvider, { texts: [label, other] }, createElement(Labels)),
      secondaryLabel ? createElement(ExactUiTextProvider, { texts: [label, secondaryLabel] }, createElement(Labels, { second: true })) : null);
  }

  setLocale("zh");
  await act(() => root.render(createElement(Page)));
  assert.equal(document.querySelector("#primary h2")?.textContent, label);
  assert.equal(document.querySelector("#primary p")?.textContent, "\u6b63\u6587\u989c\u8272");
  await act(() => root.render(createElement(Page, { secondaryLabel: extra })));
  assert.equal(calls, 2);
  assert.equal(document.querySelector("#secondary h2")?.textContent, "\u9875\u9762\u80cc\u666f");
  assert.equal(document.querySelector("#primary h2")?.textContent, "\u9875\u9762\u80cc\u666f");
  translation = "\u9875\u9762\u5e95\u8272";
  await act(() => root.render(createElement(Page, { secondaryLabel: "Padding" })));
  assert.equal(document.querySelector("#primary h2")?.textContent, "\u9875\u9762\u5e95\u8272");
  assert.equal(document.querySelector("#secondary h2")?.textContent, "\u9875\u9762\u5e95\u8272");

  translation = undefined;
  await act(() => root.render(createElement(Page, { secondaryLabel: "Margin" })));
  assert.equal(document.querySelector("#primary h2")?.textContent, label);
  assert.equal(document.querySelector("#secondary h2")?.textContent, label);
  assert.equal(calls, 5);
});

test("surfaces requesting the same labels in different orders share one request and can close independently", async (t) => {
  const { root, server } = await mountAdminDom(t);
  const [{ setLocale }, { ExactUiTextProvider, useExactUiText }] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/ui-text.tsx"),
  ]);
  const label = "Page background";
  const extra = "Body color";
  const requests: AbortSignal[] = [];
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    requests.push(options!.signal!);
    await release.promise;
    return Response.json({ data: { translations: { [label]: "\u9875\u9762\u80cc\u666f", [extra]: "\u6b63\u6587\u989c\u8272" }, pending: [] } });
  });
  function Label() {
    return createElement("h2", null, useExactUiText()(label));
  }
  function Page({ showSecond }: { showSecond: boolean }) {
    return createElement("main", null,
      createElement(ExactUiTextProvider, { texts: [label, extra] }, createElement(Label)),
      showSecond ? createElement(ExactUiTextProvider, { texts: [extra, label] }, createElement(Label)) : null);
  }

  setLocale("zh");
  await act(() => root.render(createElement(Page, { showSecond: true })));
  assert.equal(requests.length, 1);
  await act(() => root.render(createElement(Page, { showSecond: false })));
  assert.equal(requests[0]!.aborted, false);
  await act(() => release.resolve());
  assert.equal(document.querySelector("h2")?.textContent, "\u9875\u9762\u80cc\u666f");
  assert.equal(requests.length, 1);
});

test("reads ready and pending dynamic translations while unrelated admission is blocked", async (t) => {
  const { root, server } = await mountAdminDom(t);
  const [{ setLocale }, { ExactUiTextProvider, useExactUiText }] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/ui-text.tsx"),
  ]);
  const cached = "Page background";
  const pending = "Body color";
  const missing = "Corner radius";
  const labels = [cached, pending, missing];
  const calls: { follow?: boolean; texts: string[] }[] = [];
  const releaseAdmission = Promise.withResolvers<void>();
  t.after(() => releaseAdmission.resolve());
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    calls.push(body);
    if (!body.follow) {
      await releaseAdmission.promise;
      return Response.json({ data: { translations: { [missing]: "\u5706\u89d2" }, pending: [] } });
    }
    if (body.texts.includes(cached)) return Response.json({
      data: { translations: { [cached]: "\u9875\u9762\u80cc\u666f" }, pending: [pending] },
    });
    return Response.json({ data: { translations: { [pending]: "\u6b63\u6587\u989c\u8272" }, pending: [] } });
  });
  function Labels() {
    const exact = useExactUiText();
    return createElement("main", null, labels.map((label) => createElement("h2", { key: label }, exact(label))));
  }
  const shown = () => Array.from(document.querySelectorAll("h2"), (element) => element.textContent);
  setLocale("zh");
  await act(() => root.render(createElement(ExactUiTextProvider, { texts: labels }, createElement(Labels))));
  assert.deepEqual(shown(), ["\u9875\u9762\u80cc\u666f", pending, missing]);
  assert.deepEqual(calls.map(({ follow, texts }) => [follow === true, texts]), [[true, labels], [false, [missing]]]);

  for (let attempt = 0; calls.length < 3 && attempt < 40; attempt++) await act(() => wait(50));
  assert.deepEqual(shown(), ["\u9875\u9762\u80cc\u666f", "\u6b63\u6587\u989c\u8272", missing]);
  assert.deepEqual(calls.map(({ follow, texts }) => [follow === true, texts]), [[true, labels], [false, [missing]], [true, [pending]]]);
  await act(() => releaseAdmission.resolve());
  assert.deepEqual(shown(), ["\u9875\u9762\u80cc\u666f", "\u6b63\u6587\u989c\u8272", "\u5706\u89d2"]);
});

test("pending dynamic replies cannot hide a valid translation and polling still replaces it", async (t) => {
  const { root, server } = await mountAdminDom(t);
  const [{ setLocale }, { ExactUiTextProvider, useExactUiText }] = await Promise.all([
    server.ssrLoadModule("/common/i18n/locale.ts"),
    server.ssrLoadModule("/common/i18n/ui-text.tsx"),
  ]);
  const label = "Page background";
  const firstOnly = "Body color";
  const secondOnly = "Corner radius";
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let polls = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const { texts } = JSON.parse(String(options?.body));
    if (texts.includes(firstOnly)) {
      await release.promise;
      return Response.json({ data: { translations: { [label]: "\u9875\u9762\u80cc\u666f", [firstOnly]: "\u6b63\u6587\u989c\u8272" }, pending: [] } });
    }
    if (texts.includes(secondOnly)) {
      return Response.json({ data: { translations: { [secondOnly]: "\u5706\u89d2" }, pending: [label] } });
    }
    return Response.json(++polls === 1
      ? { data: { translations: {}, pending: [label] } }
      : { data: { translations: { [label]: "\u9875\u9762\u5e95\u8272" }, pending: [] } });
  });
  function Label() {
    return createElement("h2", null, useExactUiText()(label));
  }
  function Page({ second }: { second: boolean }) {
    return createElement("main", null,
      createElement(ExactUiTextProvider, { texts: [label, firstOnly] }, createElement(Label)),
      second ? createElement(ExactUiTextProvider, { texts: [label, secondOnly] }, createElement(Label)) : null);
  }
  const shown = () => Array.from(document.querySelectorAll("h2"), (heading) => heading.textContent);

  setLocale("zh");
  await act(() => root.render(createElement(Page, { second: false })));
  await act(() => root.render(createElement(Page, { second: true })));
  assert.deepEqual(shown(), [label, label]);
  await act(() => release.resolve());
  assert.deepEqual(shown(), ["\u9875\u9762\u80cc\u666f", "\u9875\u9762\u80cc\u666f"]);
  for (let attempt = 0; polls < 1 && attempt < 40; attempt++) await act(() => wait(50));
  assert.equal(polls, 1);
  assert.deepEqual(shown(), ["\u9875\u9762\u80cc\u666f", "\u9875\u9762\u80cc\u666f"]);
  for (let attempt = 0; polls < 2 && attempt < 60; attempt++) await act(() => wait(50));
  assert.equal(polls, 2);
  assert.deepEqual(shown(), ["\u9875\u9762\u5e95\u8272", "\u9875\u9762\u5e95\u8272"]);
});
