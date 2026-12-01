import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { EditorState } from "@codemirror/state";
import { Schema } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { textAfterChanges } from "../src/common/editor/codemirror/text-after-changes.ts";
import { adjustedTextCount, plainTextCount } from "../src/common/editor/text-count.ts";

const adminRoot = fileURLToPath(new URL("../src/", import.meta.url));

function installDom() {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id=\"root\"></div></body></html>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const rect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON() { return {}; } });
  window.Range.prototype.getBoundingClientRect = rect;
  window.Range.prototype.getClientRects = () => [];
  window.Element.prototype.getClientRects = () => [];
  window.Element.prototype.scrollIntoView = () => undefined;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.Element = window.Element;
  globalThis.Node = window.Node;
  globalThis.DocumentFragment = window.DocumentFragment;
  globalThis.getComputedStyle = window.getComputedStyle.bind(window);
  globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return dom;
}

test("rich text and HTML editors show the visible character count at the bottom right", async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalHtmlElement = globalThis.HTMLElement;
  const originalElement = globalThis.Element;
  const originalNode = globalThis.Node;
  const originalFragment = globalThis.DocumentFragment;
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
    define: { "import.meta.env.SERVICE_ORIGINS": JSON.stringify("http://localhost:3000") },
  });
  const root = createRoot(document.getElementById("root")!);
  const settle = async () => {
    for (let i = 0; i < 8; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
  };
  const render = async (node: React.ReactNode) => {
    await act(async () => root.render(node));
    await settle();
  };
  const countNode = () => document.querySelector(".justify-end.border-t");
  const assertCount = (text: string) => {
    const node = countNode();
    const frame = node?.parentElement;
    assert.equal(node?.textContent, text);
    assert.equal(frame?.lastElementChild, node);
    assert.match(frame?.className ?? "", /rounded-md/);
    assert.match(frame?.className ?? "", /border/);
  };
  try {
    const urls = await server.ssrLoadModule("/features/cms/assets/lib/browser-url.ts");
    const preview = await server.ssrLoadModule("/features/cms/site/lib/public-url.ts");
    const origin = new URL(preview.cmsPreviewUrl).origin;
    assert.equal(preview.cmsPreviewHostname, new URL(preview.cmsPreviewUrl).hostname);
    assert.equal(urls.cmsAssetStoredMarkup("<p>Hello</p>"), "<p>Hello</p>");
    assert.equal(urls.cmsAssetStoredMarkup(`<img src="${origin}/_/assets/a.jpg">`), '<img src="/_/assets/a.jpg">');
    assert.equal(urls.cmsAssetStoredUrl(`${origin}/_/assets/a.jpg?v=1`), "/_/assets/a.jpg?v=1");
    assert.equal(urls.cmsAssetStoredUrl("https://cdn.example/a.jpg"), "https://cdn.example/a.jpg");
    assert.equal(urls.cmsAssetBrowserUrl("/_/assets/a.jpg"), `${origin}/_/assets/a.jpg`);
    const { cmsRichTextAgentCodec } = await server.ssrLoadModule("/features/cms/form/rich-text-agent-codec.ts");
    const sample = '<p><strong>Software development</strong> turns ideas into applications.</p><ul><li><p>Web applications</p></li><li><p>Mobile applications</p></li></ul><p><a href="/contact">Contact us</a></p>';
    const written = await cmsRichTextAgentCodec.write(sample, { content: [], references: [] });
    const html = await cmsRichTextAgentCodec.read(written);
    assert.match(html, /<strong>Software development<\/strong>/);
    assert.match(html, /<ul>.*Web applications.*Mobile applications.*<\/ul>/);
    assert.match(html, /href="\/contact"/);
    const linked = { content: [{ type: "paragraph", content: [{ type: "link", referenceKey: "doc", content: [{ type: "text", text: "Docs" }] }] }],
      references: [{ key: "doc", reference: "asset.file", id: "asset-1" }] };
    const linkedHtml = await cmsRichTextAgentCodec.read(linked);
    const restored = await cmsRichTextAgentCodec.write(linkedHtml, linked);
    assert.deepEqual(restored.references, linked.references);
    const media = { content: [{ type: "image", props: { referenceKey: "img" }, content: [], children: [] }],
      references: [{ key: "img", reference: "asset.image", id: "asset-1" }] };
    const mediaHtml = await cmsRichTextAgentCodec.read(media);
    const restoredMedia = await cmsRichTextAgentCodec.write(mediaHtml, media);
    assert.deepEqual(restoredMedia.references, media.references);
    await assert.rejects(() => cmsRichTextAgentCodec.write('<p><a href="/contact" data-cms-ref="unknown">Link</a></p>', linked));
    const { RichTextEditorImpl } = await server.ssrLoadModule("/common/editor/rich-text/rich-text-editor-impl.tsx");
    const paragraph = (text: string) => ({
      type: "paragraph",
      props: {},
      content: [{ type: "text", text, styles: {} }],
      children: [],
    });
    let writes = 0;
    const onChange = () => { writes++; };
    await render(React.createElement(RichTextEditorImpl, {
      value: [paragraph("Rich text content")],
      onChange,
      disabled: true,
    }));
    assertCount("17 characters");

    await render(React.createElement(RichTextEditorImpl, {
      value: [paragraph("ab"), paragraph("cd")],
      onChange,
      disabled: false,
    }));
    assertCount("4 characters");
    assert.equal(writes, 0);

    const { TiptapEditorImpl } = await server.ssrLoadModule("/common/editor/tiptap/tiptap-editor-impl.tsx");
    await render(React.createElement(TiptapEditorImpl, {
      value: "<p>HTML content edited with TipTap.</p>",
      onChange,
      disabled: true,
    }));
    assertCount("32 characters");

    await render(React.createElement(TiptapEditorImpl, {
      value: "<p>ab<br>cd</p><p></p>",
      onChange,
      disabled: false,
    }));
    assertCount("5 characters");
    assert.equal(writes, 0);

    function Host() {
      const [value, setValue] = React.useState([paragraph("Rich text content")]);
      const [tick, setTick] = React.useState(0);
      return React.createElement("div", null,
        React.createElement("button", { type: "button", id: "toolbar-tick", onClick: () => setTick((current) => current + 1) }, String(tick)),
        React.createElement(RichTextEditorImpl, { value, onChange: setValue }),
      );
    }
    await render(React.createElement(Host));
    const boldButton = () => document.querySelector('[role="toolbar"] [aria-label="Bold"]');
    const bold = boldButton();
    assert.ok(bold instanceof HTMLElement);
    assert.equal(bold.className.includes("bg-secondary"), false);
    await act(async () => { bold.click(); });
    await settle();
    const active = boldButton();
    assert.ok(active instanceof HTMLElement);
    assert.equal(active.className.includes("bg-secondary"), true);
    const revision = document.querySelector('[role="toolbar"]')?.getAttribute("data-revision");
    active.textContent = "MARK";
    await act(async () => { document.getElementById("toolbar-tick")?.click(); });
    await settle();
    const kept = boldButton();
    assert.equal(kept?.textContent, "MARK");
    assert.equal(document.querySelector('[role="toolbar"]')?.getAttribute("data-revision"), revision);

    const forms = await server.ssrLoadModule("react-hook-form");
    const fields = await server.ssrLoadModule("/common/form/form-value-subscription.ts");
    let readForm = () => "";
    let pushForm = (_next: string) => undefined;
    function QuietField() {
      const methods = forms.useForm({ defaultValues: { body: "old" } });
      const [stored, commit] = fields.useStoredFieldValue(methods, "body");
      readForm = () => String(methods.getValues("body"));
      pushForm = (next: string) => methods.setValue("body", next);
      return React.createElement("div", null,
        React.createElement("span", { id: "shown" }, String(stored)),
        React.createElement("button", { type: "button", id: "quiet", onClick: () => commit("typed", { refresh: false }) }),
      );
    }
    await render(React.createElement(QuietField));
    assert.equal(document.getElementById("shown")?.textContent, "old");
    await act(async () => { document.getElementById("quiet")?.click(); });
    await settle();
    assert.equal(document.getElementById("shown")?.textContent, "old");
    assert.equal(readForm(), "typed");
    await act(async () => { pushForm("external"); });
    await settle();
    assert.equal(document.getElementById("shown")?.textContent, "external");
    assert.equal(readForm(), "external");
  } finally {
    await act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 50));
    await server.close();
    dom.window.close();
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.HTMLElement = originalHtmlElement;
    globalThis.Element = originalElement;
    globalThis.Node = originalNode;
    globalThis.DocumentFragment = originalFragment;
    globalThis.getComputedStyle = originalGetComputedStyle;
    globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    globalThis.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
  }
});

test("a code edit rewrites only the changed range", () => {
  const start = EditorState.create({ doc: "hello\nworld" });
  const inserted = start.update({ changes: { from: 1, to: 1, insert: "X" } });
  const afterInsert = textAfterChanges(start.doc.toString(), inserted.changes, start.doc.length);
  assert.equal(afterInsert, "hXello\nworld");
  assert.equal(afterInsert, inserted.state.doc.toString());
  const removed = inserted.state.update({ changes: { from: 0, to: 2, insert: "" } });
  assert.equal(textAfterChanges(afterInsert ?? "", removed.changes, inserted.state.doc.length), removed.state.doc.toString());
  const replaced = start.update({ changes: [{ from: 0, to: 5, insert: "hey" }, { from: 6, to: 11, insert: "there" }] });
  assert.equal(textAfterChanges("hello\nworld", replaced.changes, start.doc.length), replaced.state.doc.toString());
  assert.equal(textAfterChanges("short", inserted.changes, start.doc.length), undefined);
});

test("a text edit counts only the replaced range", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "inline*" },
      text: { group: "inline" },
      hardBreak: { group: "inline", inline: true },
    },
    marks: { bold: {} },
  });
  const paragraph = (...content: ReturnType<typeof schema.text>[]) => schema.node("paragraph", null, content);
  const text = (value: string) => schema.text(value);
  const doc = schema.node("doc", null, [paragraph(text("hello")), paragraph(text("world"))]);
  assert.equal(plainTextCount(doc, {}), 10);
  const inserted = new Transform(doc).insert(2, text("X"));
  assert.equal(adjustedTextCount(10, inserted, {}), 11);
  assert.equal(adjustedTextCount(10, inserted, {}), plainTextCount(inserted.doc, {}));
  const removed = new Transform(inserted.doc).delete(1, 4);
  assert.equal(adjustedTextCount(11, removed, {}), plainTextCount(removed.doc, {}));
  const marked = new Transform(doc).addMark(1, 6, schema.marks.bold.create());
  assert.equal(adjustedTextCount(10, marked, {}), 10);
  const broken = new Transform(doc).insert(3, schema.node("hardBreak"));
  assert.equal(adjustedTextCount(10, broken, {}), plainTextCount(broken.doc, {}));
  const split = new Transform(doc).split(3);
  assert.equal(adjustedTextCount(10, split, {}), plainTextCount(split.doc, {}));
});
