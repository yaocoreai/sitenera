import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { toolbarMark, toolbarReading, toolbarSignature } from "../src/common/editor/tiptap/editor-toolbar-signature.ts";
import { editorLinkSelection } from "../src/common/editor/tiptap/link-selection.ts";

function expectedSignature(editor: Editor, presentation = false) {
  const marks = [
    editor.can().undo(),
    editor.can().redo(),
    editor.isActive("paragraph"),
    editor.isActive("heading", { level: 1 }),
    editor.isActive("heading", { level: 2 }),
    editor.isActive("heading", { level: 3 }),
    editor.isActive("heading", { level: 4 }),
    editor.isActive("heading", { level: 5 }),
    editor.isActive("heading", { level: 6 }),
    editor.isActive("blockquote"),
    editor.isActive("bold"),
    editor.isActive("italic"),
    editor.isActive("underline"),
    editor.isActive("strike"),
    editor.isActive("code"),
    editor.isActive("codeBlock"),
    editor.isActive("highlight"),
    editor.isActive("bulletList"),
    editor.isActive("orderedList"),
    editor.isActive("taskList"),
    editor.isActive({ textAlign: "left" }),
    editor.isActive({ textAlign: "center" }),
    editor.isActive({ textAlign: "right" }),
    editor.isActive({ textAlign: "justify" }),
    editor.isActive("link"),
    editor.isActive("table"),
  ];
  const { doc, schema, selection } = editor.state;
  const canRemoveLink = selection.empty
    ? editor.isActive("link") || editorLinkSelection(editor).attrs !== undefined
    : selection.ranges.some(({ $from, $to }) => doc.rangeHasMark($from.pos, $to.pos, schema.marks.link));
  const actions = [false, false, canRemoveLink];
  if (!presentation) return [...marks, ...actions].join("\0");
  const style = editor.getAttributes("textStyle");
  const highlight = editor.getAttributes("highlight");
  const language = editor.getAttributes("codeBlock").language;
  return [...marks, style.color ?? "", style.fontFamily ?? "", style.fontSize ?? "", highlight.color ?? "", typeof language === "string" ? language : "", ...actions].join("\0");
}

test("link editing distinguishes an explicit selection from the link under the cursor", () => {
  const first = { type: "link", attrs: { href: "/first" } };
  const second = { type: "link", attrs: { href: "/second" } };
  const editor = new Editor({
    element: null,
    extensions: [StarterKit],
    content: { type: "doc", content: [{ type: "paragraph", content: [
      { type: "text", text: "ab", marks: [first, { type: "bold" }] },
      { type: "text", text: "cd", marks: [first] },
      { type: "text", text: "ef", marks: [second] },
      { type: "text", text: "gh" },
    ] }] },
  });
  try {
    editor.commands.setTextSelection(2);
    const fullLink = editorLinkSelection(editor);
    assert.deepEqual([fullLink.from, fullLink.to, fullLink.attrs?.href], [1, 5, "/first"]);
    editor.commands.setTextSelection({ from: 2, to: 4 });
    const partial = editorLinkSelection(editor);
    assert.deepEqual([partial.from, partial.to, partial.attrs?.href], [2, 4, "/first"]);
    editor.commands.setTextSelection({ from: 5, to: 6 });
    assert.equal(editorLinkSelection(editor).attrs?.href, "/second");
    editor.commands.setTextSelection({ from: 3, to: 7 });
    assert.deepEqual(editorLinkSelection(editor), { from: 3, to: 7, attrs: undefined });
    editor.commands.setTextSelection({ from: 3, to: 9 });
    const mixed = toolbarReading(editor, false);
    assert.equal(mixed.on[toolbarMark.link], false);
    assert.equal(mixed.canRemoveLink, true);
    editor.commands.setTextSelection({ from: 7, to: 9 });
    const plain = toolbarReading(editor, false);
    assert.equal(plain.canRemoveLink, false);
    assert.notEqual(mixed.text, plain.text);
  } finally {
    editor.destroy();
  }
});

test("a text selection reads each toolbar state from one pass", () => {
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
    extensions: [StarterKit, TextAlign.configure({ types: ["heading", "paragraph"] })],
    content: "<h1 style=\"text-align: center\">Title</h1><p>hello <strong>bold</strong> world</p>",
  });
  try {
    assert.equal(toolbarSignature(editor, true), expectedSignature(editor, true));
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText || !node.marks.some((mark) => mark.type.name === "bold")) return;
      editor.commands.setTextSelection({ from: pos, to: pos + node.nodeSize });
    });
    assert.equal(editor.isActive("bold"), true);
    assert.equal(toolbarSignature(editor, false), expectedSignature(editor));
    const reading = toolbarReading(editor, false);
    assert.equal(reading.on[toolbarMark.bold], true);
    let walks = 0;
    const nodesBetween = editor.state.doc.nodesBetween;
    editor.state.doc.nodesBetween = ((...args: Parameters<typeof nodesBetween>) => {
      walks += 1;
      return nodesBetween.apply(editor.state.doc, args);
    }) as typeof nodesBetween;
    assert.equal(toolbarReading(editor, false), reading);
    assert.equal(walks, 0);
    editor.state.doc.nodesBetween = nodesBetween;
    editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
    walks = 0;
    editor.state.doc.nodesBetween = ((...args: Parameters<typeof nodesBetween>) => {
      walks += 1;
      return nodesBetween.apply(editor.state.doc, args);
    }) as typeof nodesBetween;
    const actual = toolbarSignature(editor, true);
    editor.state.doc.nodesBetween = nodesBetween;
    assert.equal(walks, 1);
    assert.equal(actual, expectedSignature(editor, true));
    editor.commands.insertContent("x");
    assert.equal(toolbarSignature(editor, false), expectedSignature(editor));
    editor.commands.undo();
    assert.equal(editor.can().redo(), true);
    assert.equal(toolbarSignature(editor, false), expectedSignature(editor));
  } finally {
    editor.destroy();
    dom.window.close();
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.HTMLElement = previousHtmlElement;
    globalThis.Element = previousElement;
    globalThis.Node = previousNode;
  }
});
