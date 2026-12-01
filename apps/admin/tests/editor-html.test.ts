import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createDocument, Editor, type Extensions } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { htmlBlockWriteCount, htmlFromEditor } from "../src/common/editor/tiptap/editor-html.ts";
import { CmsImage, CmsLink, CmsStarterKit, CmsVideo, CmsYoutube } from "../src/common/editor/tiptap/cms-native.ts";
import { applyCmsReferencePresentation, sameEditorContent } from "../src/common/editor/tiptap/link-presentation.ts";
import { editorLinkSelection } from "../src/common/editor/tiptap/link-selection.ts";

function withHtmlEditor(content: string, extensions: Extensions, check: (editor: Editor) => void) {
  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", { url: "http://localhost", pretendToBeVisual: true });
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousHtmlElement = globalThis.HTMLElement;
  const previousElement = globalThis.Element;
  const previousNode = globalThis.Node;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Element = dom.window.Element;
  globalThis.Node = dom.window.Node;
  const editor = new Editor({
    element: document.createElement("div"),
    extensions,
    content,
  });
  try {
    check(editor);
  } finally {
    editor.destroy();
    dom.window.close();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.HTMLElement = previousHtmlElement;
    globalThis.Element = previousElement;
    globalThis.Node = previousNode;
  }
}

test("an unchanged HTML block is serialized once", () => {
  withHtmlEditor("<p>Keep</p><p>Old</p>", [StarterKit], (editor) => {
    const before = htmlBlockWriteCount();
    assert.equal(htmlFromEditor(editor), editor.getHTML());
    const written = htmlBlockWriteCount() - before;
    assert.equal(written, 2);
    assert.equal(htmlFromEditor(editor), editor.getHTML());
    assert.equal(htmlBlockWriteCount() - before, written);
    const kept = editor.state.doc.child(0);
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, "!");
    assert.equal(editor.state.doc.child(0), kept);
    assert.equal(htmlFromEditor(editor), editor.getHTML());
    assert.equal(htmlBlockWriteCount() - before, written + 1);
  });
});

test("inline code can carry a CMS link while still excluding other inline formatting", () => {
  const content = "<p><code>Docs</code> <strong>API</strong></p><pre><code>sample</code></pre>";
  withHtmlEditor(content, [CmsStarterKit, CmsLink], (editor) => {
    const attributes = { href: "/docs", "data-cms-ref": "docs" };
    editor.commands.setTextSelection({ from: 1, to: 5 });
    assert.equal(editor.commands.setLink(attributes), true);
    assert.equal(editor.view.dom.querySelector("p code")?.textContent, "Docs");
    assert.equal(editor.view.dom.querySelector('p a[data-cms-ref="docs"]')?.textContent, "Docs");
    assert.equal(editor.can().setBold(), false);

    editor.commands.setTextSelection({ from: 6, to: 9 });
    assert.equal(editor.commands.setLink({ href: "/api" }), true);
    assert.equal(editor.commands.setCode(), true);
    assert.equal(editor.view.dom.querySelector('p a[href="/api"]')?.textContent, "API");
    assert.equal(editor.view.dom.querySelector("p strong"), null);

    const blockStart = editor.state.doc.firstChild!.nodeSize + 1;
    editor.commands.setTextSelection({ from: blockStart, to: blockStart + 6 });
    assert.equal(editor.can().setLink({ href: "/code" }), false);
  });
});

test("resolving a CMS link keeps the document, selection, and link undo history", () => {
  withHtmlEditor("<p><strong>Docs</strong> and details</p>", [StarterKit.configure({ link: false }), CmsLink], (editor) => {
    const attributes = { href: "#", "data-cms-ref": "docs" };
    editor.chain().setTextSelection({ from: 1, to: 5 }).setLink(attributes).run();
    editor.commands.setTextSelection(3);
    const document = editor.state.doc;
    const selection = editor.state.selection;
    const href = "https://example.com/docs";
    const rendered = htmlFromEditor(editor).replace('data-cms-ref="docs"', `data-cms-ref="docs" href="${href}"`);
    let updates = 0;
    editor.on("update", () => { updates++; });
    assert.equal(applyCmsReferencePresentation(editor, createDocument(rendered, editor.schema)), true);
    assert.equal(editor.state.doc, document);
    assert.equal(editor.state.selection, selection);
    assert.equal(updates, 0);
    assert.equal(editor.view.dom.querySelector("a")?.getAttribute("href"), href);
    assert.equal(editorLinkSelection(editor).attrs?.href, href);
    const copied = editor.state.doc.slice(1, 5);
    editor.view.someProp("transformCopied", (transform) => {
      const result = transform(copied, editor.view);
      assert.equal(result.content.firstChild?.marks.find((mark) => mark.type.name === "link")?.attrs.href, href);
    });
    assert.equal(applyCmsReferencePresentation(editor, createDocument(rendered.replace("details", "other"), editor.schema)), false);
    assert.equal(editor.commands.undo(), true);
    assert.equal(editor.view.dom.querySelector("a"), null);
    assert.equal(editor.commands.redo(), true);
    assert.equal(editor.view.dom.querySelector("a")?.getAttribute("href"), href);
  });
});

test("an unavailable CMS link hides its old address until resolution recovers", () => {
  const extensions = [StarterKit.configure({ link: false }), CmsLink];
  const markup = (href: string) => `<p><a data-cms-ref="docs" href="${href}">Docs</a></p>`;
  withHtmlEditor(markup("/old"), extensions, (editor) => {
    editor.commands.setTextSelection({ from: 1, to: 3 });
    const original = editor.state.doc;
    const selection = editor.state.selection;
    const address = () => editor.view.dom.querySelector("a")?.getAttribute("href");
    assert.equal(applyCmsReferencePresentation(editor, createDocument(markup(""), editor.schema)), true);
    assert.equal(address(), null);
    assert.equal(editorLinkSelection(editor).attrs?.href, "");
    editor.view.someProp("transformCopied", (transform) => {
      const copied = transform(editor.state.doc.slice(1, 5), editor.view);
      assert.equal(copied.content.firstChild?.marks.find((mark) => mark.type.name === "link")?.attrs.href, null);
    });
    const pending = createDocument('<p><a data-cms-ref="docs">Docs</a></p>', editor.schema);
    assert.equal(applyCmsReferencePresentation(editor, pending), false);
    assert.equal(address(), null);
    assert.equal(applyCmsReferencePresentation(editor, createDocument(markup("/new"), editor.schema)), true);
    assert.equal(address(), "/new");
    assert.equal(editor.state.doc, original);
    assert.equal(editor.state.selection, selection);
    assert.equal(editor.can().undo(), false);
  });
  withHtmlEditor(markup(""), extensions, (editor) => {
    assert.equal(editor.view.dom.querySelector("a")?.hasAttribute("href"), false);
    assert.doesNotMatch(htmlFromEditor(editor), /href=/);
  });
});

test("resolving an image and a CMS link together preserves editing positions and undo", () => {
  const content = '<p><a data-cms-ref="docs">Docs</a> body</p><img data-cms-ref="cover"><p></p>';
  withHtmlEditor(content, [StarterKit.configure({ link: false }), CmsLink, CmsImage], (editor) => {
    editor.commands.insertContentAt(10, "!");
    editor.commands.setTextSelection({ from: 6, to: 10 });
    const original = editor.state.doc;
    const selection = editor.state.selection;
    const resolved = content.replace('data-cms-ref="docs"', 'data-cms-ref="docs" href="/docs"')
      .replace(" body", " body!")
      .replace('data-cms-ref="cover"', 'data-cms-ref="cover" src="/cover.jpg" alt="Cover"');
    let updates = 0;
    editor.on("update", () => { updates++; });
    assert.equal(applyCmsReferencePresentation(editor, createDocument(resolved, editor.schema)), true);
    assert.equal(sameEditorContent(editor.state.doc, original), true);
    assert.equal(editor.state.selection.eq(selection), true);
    assert.equal(updates, 0);
    assert.equal(editor.view.dom.querySelector("a")?.getAttribute("href"), "/docs");
    assert.equal(editor.view.dom.querySelector("img")?.getAttribute("src"), "/cover.jpg");
    assert.equal(editor.commands.undo(), true);
    assert.equal(editor.view.dom.querySelector("p")?.textContent, "Docs body");
    assert.equal(editor.view.dom.querySelector("img")?.getAttribute("src"), "/cover.jpg");
    assert.equal(sameEditorContent(editor.state.doc, original), false);
  });
});

test("CMS media-only resolution leaves the authored document shape intact", () => {
  const content = '<img data-cms-ref="cover">';
  withHtmlEditor(content, [StarterKit.configure({ link: false }), CmsLink, CmsImage], (editor) => {
    const original = editor.state.doc;
    const selection = editor.state.selection;
    const resolved = createDocument('<img data-cms-ref="cover" src="/cover.jpg">', editor.schema);
    assert.equal(applyCmsReferencePresentation(editor, resolved), true);
    assert.equal(editor.state.doc.childCount, 1);
    assert.equal(sameEditorContent(editor.state.doc, original), true);
    assert.equal(editor.state.selection.eq(selection), true);
    assert.equal(editor.can().undo(), false);
  });
});

test("CMS player resolution keeps a selected placeholder at its original position", () => {
  const content = '<p>Docs</p><video data-cms-ref="film"></video><p></p>';
  const extensions = [StarterKit.configure({ link: false }), CmsLink, CmsVideo, CmsYoutube];
  withHtmlEditor(content, extensions, (editor) => {
    editor.commands.insertContentAt(5, "!");
    const videoPos = editor.state.doc.firstChild!.nodeSize;
    editor.commands.setNodeSelection(videoPos);
    const original = editor.state.doc;
    const next = editor.getJSON();
    next.content![1] = {
      type: "youtube",
      attrs: { src: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", "data-cms-ref": "film" },
    };
    assert.equal(applyCmsReferencePresentation(editor, createDocument(next, editor.schema)), true);
    assert.equal(sameEditorContent(editor.state.doc, original), true);
    assert.equal(editor.state.selection.from, videoPos);
    assert.equal(editor.state.selection.to, videoPos + 1);
    assert.equal(editor.state.doc.nodeAt(videoPos)?.type.name, "youtube");
    assert.equal(editor.commands.undo(), true);
    assert.equal(editor.view.dom.querySelector("p")?.textContent, "Docs");
    assert.match(editor.view.dom.querySelector("iframe")?.getAttribute("src") ?? "", /dQw4w9WgXcQ/);
  });
});
