import assert from "node:assert/strict";
import test from "node:test";
import { fromEditorDocument, fromTiptapDocument, toTiptapDocument, acceptRichTextChanges, isNativeRichText, sameEditingRichText, takeEditorRichText } from "../src/common/editor/rich-text/codec.ts";
import type { RichTextNode, RichTextTableCell } from "../src/common/editor/rich-text/types.ts";
import { sanitizeRichTextDocument, sanitizeHtmlDocument, prepareRichTextDocument, isSettledEditorDocument, isReferenceFreeEditorDocument, preparedHtmlReferenceKeys, preparedRichTextHasContent, preparedRichTextReferenceKeys, usedRichTextReferenceKeys } from "../src/features/cms/form/editor-document.ts";
import type { CmsEditorLink, CmsEditorReference } from "../src/features/cms/form/editor-document.ts";
import { selectEditorLinkReference } from "../src/features/cms/form/editor-reference-draft.ts";
import { validateCmsSettingValues } from "../src/features/cms/form/validation.ts";

function keptByFormClone(value: object) {
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype && value.constructor !== Object) return value;
  return undefined;
}

const migrated: RichTextNode[] = [
  { type: "paragraph", content: [{ type: "text", text: "Lead" }] },
  {
    type: "paragraph",
    content: [
      { type: "text", text: "See " },
      { type: "link", href: "https://example.com/out", content: [{ type: "text", text: "specs" }] },
    ],
  },
  { type: "paragraph", content: [{ type: "text", text: "Bold", styles: { bold: true } }] },
];

test("editor loads migrated text that omits styles", () => {
  const tiptap = toTiptapDocument(migrated);
  const serialized = JSON.stringify(tiptap);
  assert.match(serialized, /Lead/);
  assert.match(serialized, /specs/);
  assert.match(serialized, /"type":"link"/);
  assert.match(serialized, /"type":"bold"/);
  const restored = fromTiptapDocument(tiptap).flatMap((block) => Array.isArray(block.content) ? block.content : []);
  assert.equal(restored.some((node) => node.type === "text" && node.text === "Lead"), true);
  assert.equal(restored.some((node) => node.type === "link" && node.href === "https://example.com/out"), true);
  assert.equal(restored.some((node) => node.type === "text" && node.styles?.bold === true), true);
  const plain = fromTiptapDocument({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "A" }, { type: "text", text: "B" }] },
      { type: "paragraph", content: [{ type: "text", text: "C" }] },
    ],
  });
  const content = plain[0]?.content;
  assert.ok(Array.isArray(content));
  const first = content?.[0];
  const second = content?.[1];
  assert.equal(first?.type, "text");
  assert.equal(second?.type, "text");
  if (first?.type === "text" && second?.type === "text") {
    assert.equal(first.styles, second.styles);
    assert.deepEqual(first.styles, {});
  }
  assert.equal(plain[0]?.props, plain[1]?.props);
  assert.deepEqual(plain[0]?.props, {});
  assert.equal(plain[0]?.children, plain[1]?.children);
  const aligned = fromTiptapDocument({
    type: "doc",
    content: [{ type: "paragraph", attrs: { textAlign: "center" }, content: [{ type: "text", text: "D" }] }],
  });
  assert.equal(aligned[0]?.props?.textAlign, "center");
  assert.notEqual(aligned[0]?.props, plain[0]?.props);
  const bold = restored.find((node) => node.type === "text" && node.styles?.bold === true);
  if (first?.type === "text" && bold?.type === "text") assert.notEqual(bold.styles, first.styles);
});

test("a hard break joins the following text only when the styles match", () => {
  const joined = fromTiptapDocument({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "A" }, { type: "hardBreak" }, { type: "text", text: "B" }] }],
  });
  const joinedContent = joined[0]?.content;
  assert.ok(Array.isArray(joinedContent) && joinedContent.length === 1 && joinedContent[0]?.type === "text" && joinedContent[0].text === "A\nB");
  const split = fromTiptapDocument({
    type: "doc",
    content: [{
      type: "paragraph",
      content: [
        { type: "text", text: "A", marks: [{ type: "bold" }] },
        { type: "hardBreak" },
        { type: "text", text: "B" },
      ],
    }],
  });
  const splitContent = split[0]?.content;
  assert.ok(Array.isArray(splitContent) && splitContent.length === 2);
  assert.equal(splitContent?.[0]?.type === "text" ? splitContent[0].text : "", "A\n");
  assert.equal(splitContent?.[1]?.type === "text" ? splitContent[1].text : "", "B");
});

test("an unchanged editor block keeps the previously converted node", () => {
  const text = (value: string) => editorNode("text", {}, [], value);
  const paragraph = (value: string) => editorNode("paragraph", {}, [text(value)]);
  const kept = paragraph("Keep");
  const first = fromEditorDocument(editorNode("doc", {}, [kept, paragraph("Old")]));
  const second = fromEditorDocument(editorNode("doc", {}, [kept, paragraph("New")]));
  assert.deepEqual(first, fromTiptapDocument({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Keep" }] },
      { type: "paragraph", content: [{ type: "text", text: "Old" }] },
    ],
  }));
  assert.equal(second[0], first[0]);
  assert.notEqual(second[1], first[1]);
  const item = (value: string) => editorNode("listItem", {}, [paragraph(value)]);
  const keptItem = item("Keep");
  const listed = fromEditorDocument(editorNode("doc", {}, [editorNode("bulletList", {}, [keptItem, item("Old")])]));
  const relisted = fromEditorDocument(editorNode("doc", {}, [editorNode("bulletList", {}, [keptItem, item("New")])]));
  assert.deepEqual(listed, fromTiptapDocument({
    type: "doc",
    content: [{
      type: "bulletList",
      content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep" }] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Old" }] }] },
      ],
    }],
  }));
  assert.equal(relisted[0], listed[0]);
  assert.notEqual(relisted[1], listed[1]);
  assert.equal(listed[0]?.children, listed[1]?.children);
  assert.equal(listed[0]?.children?.length, 0);
  const keptChild = paragraph("Child");
  const quoted = fromEditorDocument(editorNode("doc", {}, [editorNode("blockquote", {}, [paragraph("One"), keptChild])]));
  const requoted = fromEditorDocument(editorNode("doc", {}, [editorNode("blockquote", {}, [paragraph("Two"), keptChild])]));
  assert.deepEqual(quoted, fromTiptapDocument({
    type: "doc",
    content: [{
      type: "blockquote",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "One" }] },
        { type: "paragraph", content: [{ type: "text", text: "Child" }] },
      ],
    }],
  }));
  assert.equal(requoted[0]?.children?.[0], quoted[0]?.children?.[0]);
  const keptCell = editorNode("tableCell", {}, [paragraph("Kept")]);
  const table = (value: string) => editorNode("table", {}, [editorNode("tableRow", {}, [editorNode("tableCell", {}, [paragraph(value)]), keptCell])]);
  const tabulated = fromEditorDocument(editorNode("doc", {}, [table("Old")]));
  const retabulated = fromEditorDocument(editorNode("doc", {}, [table("New")]));
  const rows = tabulated[0] && !Array.isArray(tabulated[0].content) ? tabulated[0].content.rows : [];
  const nextRows = retabulated[0] && !Array.isArray(retabulated[0].content) ? retabulated[0].content.rows : [];
  assert.equal(nextRows[0]?.cells[1], rows[0]?.cells[1]);
  assert.notEqual(nextRows[0]?.cells[0], rows[0]?.cells[0]);
  assert.deepEqual(tabulated, fromTiptapDocument({
    type: "doc",
    content: [{
      type: "table",
      content: [{
        type: "tableRow",
        content: [
          { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Old" }] }] },
          { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Kept" }] }] },
        ],
      }],
    }],
  }));
  const task = fromEditorDocument(editorNode("doc", {}, [editorNode("taskList", {}, [editorNode("taskItem", { checked: true }, [paragraph("Done")])])]));
  assert.deepEqual(task, fromTiptapDocument({
    type: "doc",
    content: [{
      type: "taskList",
      content: [{ type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [{ type: "text", text: "Done" }] }] }],
    }],
  }));
  const toggle = fromEditorDocument(editorNode("doc", {}, [editorNode("cmsToggle", {}, [paragraph("Show"), paragraph("Inside")])]));
  assert.deepEqual(toggle, fromTiptapDocument({
    type: "doc",
    content: [{
      type: "cmsToggle",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Show" }] },
        { type: "paragraph", content: [{ type: "text", text: "Inside" }] },
      ],
    }],
  }));
});

function editorNode(type: string, attrs: Record<string, unknown>, children: ReturnType<typeof editorNode>[], text?: string, marks?: { type: string | { name: string }; attrs?: Record<string, unknown> }[]): ReturnType<typeof editorNode> & { children: ReturnType<typeof editorNode>[] } {
  const node = {
    type: { name: type },
    attrs,
    children,
    text,
    marks,
    toJSON(): { type: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: unknown[] } {
      const json: { type: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: unknown[] } = { type };
      if (Object.keys(attrs).length > 0) json.attrs = attrs;
      if (text !== undefined) json.text = text;
      if (marks?.length) json.marks = marks.map((mark) => ({ type: typeof mark.type === "string" ? mark.type : mark.type.name, ...(mark.attrs ? { attrs: mark.attrs } : {}) }));
      if (children.length > 0) json.content = children.map((child) => child.toJSON());
      return json;
    },
  };
  return node;
}

test("a paragraph keystroke reads the editor children", () => {
  let calls = 0;
  const text = editorNode("text", {}, [], "Hello", [{ type: { name: "bold" } }]);
  const paragraph = editorNode("paragraph", {}, [text]);
  for (const node of [text, paragraph]) {
    const original = node.toJSON;
    node.toJSON = () => {
      calls += 1;
      return original();
    };
  }
  const blocks = fromEditorDocument(editorNode("doc", {}, [paragraph]));
  assert.equal(calls, 0);
  assert.deepEqual(blocks, [{
    type: "paragraph",
    props: {},
    content: [{ type: "text", text: "Hello", styles: { bold: true } }],
    children: [],
  }]);
});

test("an ordinary edit keeps the editor's own rich text array", () => {
  const previous = [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] satisfies RichTextNode[];
  const next = [{ type: "paragraph", content: [{ type: "text", text: "Hello!" }] }] satisfies RichTextNode[];
  assert.equal(acceptRichTextChanges(previous, next), next);
  assert.equal(isNativeRichText(next), true);
  const taken = takeEditorRichText(true, previous, next);
  assert.equal(taken.native, true);
  assert.equal(taken.content, next);
});

test("a CMS link without a resolved href retains its reference", () => {
  const nodes = fromTiptapDocument({ type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "Docs", marks: [{ type: "link", attrs: { href: null, "data-cms-ref": "doc" } }] },
  ] }] });
  assert.deepEqual(nodes[0]?.content, [{ type: "link", referenceKey: "doc", content: [{ type: "text", text: "Docs", styles: {} }] }]);
});

test("an unsupported style stays outside the native editor path", () => {
  const marked = [{ type: "paragraph", content: [{ type: "text", text: "Marked", styles: { tracking: "wide" } }] }] satisfies RichTextNode[];
  assert.equal(isNativeRichText(marked), false);
  const taken = takeEditorRichText(false, marked, marked);
  assert.equal(taken.native, false);
  assert.notEqual(taken.content, marked);
});

test("sanitizing an ordinary paragraph keeps the editor's nodes", () => {
  const content = [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] satisfies RichTextNode[];
  const input = { content, references: [] };
  const document = sanitizeRichTextDocument(input);
  assert.equal(document.content, content);
  assert.equal(document.references, input.references);
  assert.equal(keptByFormClone(document), document);
  assert.equal(sanitizeRichTextDocument(document), document);
});

test("sanitizing ordinary html keeps the editor string", () => {
  const content = "<p>Hello</p>";
  const references: [] = [];
  const document = sanitizeHtmlDocument({ content, references });
  assert.equal(document.content, content);
  assert.equal(document.references, references);
  assert.equal(sanitizeHtmlDocument(document), document);
});

test("ordinary html is scanned once for reference markers", () => {
  let scans = 0;
  const content = new Proxy(new String("<p>Hello</p>"), {
    get(target, prop, receiver) {
      if (prop === "includes") {
        return (needle: string) => {
          if (needle === "data-cms-ref") scans += 1;
          return String.prototype.includes.call(target, needle);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const document = sanitizeHtmlDocument({ content: content as unknown as string, references: [] });
  assert.equal(scans, 1);
  assert.equal(document.references.length, 0);
  assert.equal(preparedHtmlReferenceKeys(document)?.size, 0);
});

test("ordinary html validation does not invent a reference error", () => {
  const field = { id: "body", type: "html" as const, label: "Body" };
  assert.deepEqual(validateCmsSettingValues([field], { body: { content: "<p>Hello</p>", references: [] } }), []);
  assert.equal(validateCmsSettingValues([field], { body: { content: '<img data-cms-ref="img">', references: [] } }).some((issue) => issue.type === "references"), true);
});

test("required editor documents still report an empty value", () => {
  const html = { id: "body", type: "html" as const, label: "Body", required: true };
  assert.equal(validateCmsSettingValues([html], { body: { content: "<p></p>", references: [] } }).some((issue) => issue.type === "required"), true);
  assert.equal(validateCmsSettingValues([html], { body: { content: "<p>Hello</p>", references: [] } }).some((issue) => issue.type === "required"), false);
  const markdown = { id: "body", type: "markdown" as const, label: "Body", required: true };
  assert.equal(validateCmsSettingValues([markdown], { body: { kind: "markdown", content: "   ", references: [] } }).some((issue) => issue.type === "required"), true);
  const rich = { id: "body", type: "rich" as const, label: "Body", required: true };
  assert.equal(validateCmsSettingValues([rich], { body: { content: [{ type: "paragraph", content: [{ type: "text", text: "  " }] }], references: [] } }).some((issue) => issue.type === "required"), true);
  assert.equal(validateCmsSettingValues([rich], { body: { content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }], references: [] } }).some((issue) => issue.type === "required"), false);
});

test("preparing ordinary rich text keeps the editor document", () => {
  const content = [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] satisfies RichTextNode[];
  const input = { content, references: [] };
  const document = prepareRichTextDocument(input, (url) => url);
  assert.equal(document.content, content);
  assert.equal(document.references, input.references);
  assert.equal(keptByFormClone(document), document);
  assert.equal(isSettledEditorDocument(document), true);
  assert.equal(isReferenceFreeEditorDocument(document), true);
  assert.equal(preparedRichTextHasContent(document), true);
  assert.equal(sanitizeRichTextDocument(document), document);
  const field = { id: "body", type: "rich" as const, label: "Body" };
  const required = { ...field, required: true };
  assert.deepEqual(validateCmsSettingValues([field], { body: document }), []);
  assert.equal(validateCmsSettingValues([required], { body: document }).some((issue) => issue.type === "required"), false);
  const blank = prepareRichTextDocument({
    content: [{ type: "paragraph", content: [{ type: "text", text: "  " }] }],
    references: [],
  }, (url) => url);
  assert.equal(preparedRichTextHasContent(blank), false);
  assert.equal(validateCmsSettingValues([required], { body: blank }).some((issue) => issue.type === "required"), true);
  const rule = prepareRichTextDocument({
    content: [{ type: "horizontalRule" }],
    references: [],
  }, (url) => url);
  assert.equal(preparedRichTextHasContent(rule), true);
  const dangling = prepareRichTextDocument({
    content: [{ type: "image", props: { referenceKey: "img" }, content: [], children: [] }],
    references: [],
  }, (url) => url);
  assert.equal(isReferenceFreeEditorDocument(dangling), false);
  assert.equal(validateCmsSettingValues([field], { body: dangling }).some((issue) => issue.type === "references"), true);
});

test("validating a prepared rich text document does not walk its nodes again", () => {
  let walked = false;
  const nodes = [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] satisfies RichTextNode[];
  const content = new Proxy(nodes, {
    get(target, prop, receiver) {
      if (prop === "length" || prop === "0") walked = true;
      return Reflect.get(target, prop, receiver);
    },
  });
  const document = prepareRichTextDocument({ content, references: [] }, (url) => url);
  walked = false;
  const field = { id: "body", type: "rich" as const, label: "Body", required: true };
  assert.equal(validateCmsSettingValues([field], { body: document }).some((issue) => issue.type === "required"), false);
  assert.equal(walked, false);
});

test("preparing the same address twice asks the converter once", () => {
  let calls = 0;
  const storeUrl = (url: string) => {
    calls += 1;
    return url.replace("http://localhost:3000/_/", "/_/");
  };
  const image = () => ({
    content: [{
      type: "image",
      props: { url: "http://localhost:3000/_/assets/a.jpg" },
      content: [],
      children: [],
    }],
    references: [],
  });
  const first = prepareRichTextDocument(image(), storeUrl);
  const second = prepareRichTextDocument(image(), storeUrl);
  assert.equal(calls, 1);
  assert.equal(first.content[0]?.props?.url, "/_/assets/a.jpg");
  assert.equal(second.content[0]?.props?.url, "/_/assets/a.jpg");
});

test("preparing an unchanged block reuses the prepared node and its reference", () => {
  const paragraph = { type: "paragraph", content: [{ type: "text", text: "Keep" }], children: [] };
  const image = {
    type: "image",
    props: { referenceKey: "img", url: "http://localhost:3000/_/assets/a.jpg", name: "\u56fe" },
    content: [],
    children: [],
  };
  const plain = {
    type: "image",
    props: { url: "http://localhost:3000/_/assets/b.jpg" },
    content: [],
    children: [],
  };
  let calls = 0;
  const storeUrl = (url: string) => {
    calls += 1;
    return url.replace("http://localhost:3000/_/", "/_/");
  };
  const references = [{ key: "img", reference: "asset.image", id: "asset-1" }];
  const first = prepareRichTextDocument({ content: [paragraph, image, plain], references }, storeUrl);
  const second = prepareRichTextDocument({ content: [paragraph, image, plain], references }, storeUrl);
  assert.equal(second.content[0], first.content[0]);
  assert.equal(second.content[1], first.content[1]);
  assert.equal(second.content[2], first.content[2]);
  assert.equal(second.content[2]?.props?.url, "/_/assets/b.jpg");
  assert.equal(calls, 1);
  assert.equal(preparedRichTextHasContent(second), true);
  assert.deepEqual([...(preparedRichTextReferenceKeys(second) ?? [])], ["img"]);
  assert.deepEqual(second.references.map((item) => item.key), ["img"]);
});

test("preparing a plain link keeps the node when the address is already stored", () => {
  const paragraph = {
    type: "paragraph",
    content: [{ type: "link", href: "/docs", content: [{ type: "text", text: "Docs" }] }],
    children: [],
  } satisfies RichTextNode;
  const input = { content: [paragraph], references: [] };
  const document = prepareRichTextDocument(input, (url) => url);
  assert.equal(document.content[0], paragraph);
  assert.equal(keptByFormClone(document), document);
});

test("preparing a referenced image drops the resolved address and stores a plain image address", () => {
  const storeUrl = (url: string) => url.replace("http://localhost:3000/_/", "/_/");
  const referenced = prepareRichTextDocument({
    content: [{
      type: "image",
      props: { referenceKey: "img", url: "http://localhost:3000/_/assets/a.jpg", name: "\u56fe" },
      content: [],
      children: [],
    }],
    references: [
      { key: "img", reference: "asset.image", id: "asset-1" },
      { key: "unused", reference: "asset.image", id: "asset-2" },
    ],
  }, storeUrl);
  assert.deepEqual(referenced.content[0]?.props, { referenceKey: "img" });
  assert.deepEqual(referenced.references.map((item) => item.key), ["img"]);
  assert.deepEqual([...(preparedRichTextReferenceKeys(referenced) ?? [])], ["img"]);
  assert.deepEqual(validateCmsSettingValues([{ id: "body", type: "rich" as const, label: "Body" }], { body: referenced }), []);
  const again = prepareRichTextDocument(referenced, storeUrl);
  assert.equal(again, referenced);
  assert.equal(again.content[0], referenced.content[0]);
  const link = {
    type: "paragraph",
    content: [{ type: "link", referenceKey: "doc", content: [{ type: "text", text: "Docs" }] }],
    children: [],
  } satisfies RichTextNode;
  const linked = { content: [link], references: [{ key: "doc", reference: "asset.file", id: "asset-1" }] };
  const kept = prepareRichTextDocument(linked, storeUrl);
  assert.equal(kept.content[0], link);
  assert.equal(keptByFormClone(kept), kept);
  const plain = prepareRichTextDocument({
    content: [{
      type: "image",
      props: { url: "http://localhost:3000/_/assets/a.jpg", name: "\u56fe" },
      content: [],
      children: [],
    }],
    references: [],
  }, storeUrl);
  assert.equal(plain.content[0]?.props?.url, "/_/assets/a.jpg");
  assert.equal(plain.content[0]?.props?.name, "\u56fe");
});

test("sanitizing html drops a resolved asset address and keeps the reference", () => {
  const document = sanitizeHtmlDocument({
    content: '<img data-cms-ref="img" src="https://cdn.example/a.jpg" alt="\u56fe">',
    references: [
      { key: "img", reference: "asset.image", id: "asset-1" },
      { key: "unused", reference: "asset.image", id: "asset-2" },
    ],
  });
  assert.equal(document.content.includes("src="), false);
  assert.equal(document.content.includes("alt="), false);
  assert.equal(document.content.includes('data-cms-ref="img"'), true);
  assert.deepEqual(document.references.map((item) => item.key), ["img"]);
  assert.deepEqual([...(preparedHtmlReferenceKeys(document) ?? [])], ["img"]);
  assert.deepEqual(validateCmsSettingValues([{ id: "body", type: "html" as const, label: "Body" }], { body: document }), []);
  const plain = sanitizeHtmlDocument({ content: "<p>Hello</p>", references: [] });
  assert.equal(preparedHtmlReferenceKeys(plain)?.size, 0);
  const bare = sanitizeHtmlDocument({
    content: 'see data-cms-ref="img"',
    references: [{ key: "img", reference: "asset.image", id: "asset-1" }],
  });
  assert.deepEqual(bare.references.map((item) => item.key), ["img"]);
  assert.deepEqual([...(preparedHtmlReferenceKeys(bare) ?? [])], ["img"]);
});

test("a resolved asset address does not count as an edit", () => {
  const stored = [{
    type: "image",
    props: { referenceKey: "img", url: "/_/assets/a.jpg", name: "\u56fe" },
    children: [],
  }] satisfies RichTextNode[];
  const hydrated = [{
    type: "image",
    props: { referenceKey: "img", url: "https://cdn.example/a.jpg", name: "\u56fe", assetAlt: "\u56fe" },
    children: [],
  }] satisfies RichTextNode[];
  assert.equal(sameEditingRichText(stored, hydrated), true);
  assert.equal(sameEditingRichText(
    [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
    [{ type: "paragraph", content: [{ type: "text", text: "Hi!" }] }],
  ), false);
});

test("a resolved CMS link address updates the editor without being stored in the text", () => {
  const content = [{ type: "text", text: "Docs", styles: {} }] as const;
  const href = "https://example.com/docs";
  const stored = [{
    type: "paragraph",
    props: {},
    content: [{ type: "link", referenceKey: "docs", content: [...content] }],
    children: [],
  }] satisfies RichTextNode[];
  const hydrated = [{
    ...stored[0],
    content: [{ ...stored[0].content[0], href }],
  }] satisfies RichTextNode[];
  assert.equal(sameEditingRichText(stored, hydrated), false);
  assert.equal(sameEditingRichText(hydrated, stored), true);
  assert.deepEqual(fromTiptapDocument(toTiptapDocument(hydrated)), hydrated);
  const prepared = prepareRichTextDocument({
    content: hydrated,
    references: [{ key: "docs", type: "link", value: { reference: "module.docs", id: "entry-1", target: "_self" } }],
  }, (url) => url);
  assert.deepEqual(prepared.content, stored);
});

test("editing only a CMS link target retains both reference versions for undo", () => {
  const original: CmsEditorLink = { reference: "module.docs", id: "entry-1", target: "_self" };
  const changed: CmsEditorLink = { ...original, target: "_blank" };
  const draft: { references: CmsEditorReference[] } = { references: [{ key: "docs", type: "link", value: original }] };
  assert.equal(selectEditorLinkReference(draft, original, "docs"), "docs");
  const changedKey = selectEditorLinkReference(draft, changed, "docs");
  assert.notEqual(changedKey, "docs");
  const store = (key: string) => sanitizeHtmlDocument({
    content: `<p><a href="/docs" data-cms-ref="${key}">Docs</a></p>`,
    references: draft.references,
  });
  assert.deepEqual(store(changedKey).references, [{ key: changedKey, type: "link", value: changed }]);
  assert.deepEqual(store("docs").references, [{ key: "docs", type: "link", value: original }]);
  assert.equal(store(changedKey).content, `<p><a data-cms-ref="${changedKey}">Docs</a></p>`);
});

test("editor plays a YouTube embed query as a nocookie iframe", () => {
  const tiptap = toTiptapDocument([{
    type: "video",
    props: { url: "https://www.youtube.com/embed/SnVQrTcw4ko?si=WBc5fRasOXdkkxHk" },
  }]);
  assert.equal(tiptap.content[0]?.type, "youtube");
  assert.equal(tiptap.content[0]?.attrs?.src, "https://www.youtube-nocookie.com/embed/SnVQrTcw4ko");
  const restored = fromTiptapDocument(tiptap);
  assert.equal(restored[0]?.type, "video");
  assert.equal(restored[0]?.props?.provider, "youtube");
  assert.equal(restored[0]?.props?.url, "https://www.youtube-nocookie.com/embed/SnVQrTcw4ko");
});

test("table cells keep image, video, audio, and file", () => {
  const table: RichTextNode = {
    type: "table",
    props: {},
    content: {
      rows: [{
        cells: [{
          content: [
            { type: "text", text: "\u524d", styles: {} },
            { type: "image", props: { url: "https://cdn.example/a.jpg", name: "\u56fe" }, content: [], children: [] },
            { type: "video", props: { url: "https://www.youtube.com/embed/SnVQrTcw4ko?si=abc" }, content: [], children: [] },
            { type: "audio", props: { url: "https://cdn.example/a.mp3" }, content: [], children: [] },
            { type: "file", props: { url: "https://cdn.example/a.pdf", name: "a.pdf" }, content: [], children: [] },
            { type: "text", text: "\u540e", styles: {} },
          ],
          props: {},
        }],
      }],
    },
    children: [],
  };
  const tiptap = toTiptapDocument([table]);
  const cell = tiptap.content[0]?.content?.[0]?.content?.[0];
  assert.deepEqual(cell?.content?.map((node) => node.type), ["paragraph", "image", "youtube", "cmsAudio", "cmsFile", "paragraph"]);
  const restored = fromTiptapDocument(tiptap);
  const restoredCell = (restored[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  assert.deepEqual(restoredCell?.content, [
    { type: "text", text: "\u524d", styles: {} },
    { type: "image", props: { url: "https://cdn.example/a.jpg", name: "\u56fe" }, content: [], children: [] },
    { type: "video", props: { provider: "youtube", url: "https://www.youtube-nocookie.com/embed/SnVQrTcw4ko" }, content: [], children: [] },
    { type: "audio", props: { url: "https://cdn.example/a.mp3" }, content: [], children: [] },
    { type: "file", props: { url: "https://cdn.example/a.pdf", name: "a.pdf" }, content: [], children: [] },
    { type: "text", text: "\u540e", styles: {} },
  ]);
});

test("table cell media keeps its asset reference", () => {
  const document = sanitizeRichTextDocument({
    content: [{
      type: "table",
      props: {},
      content: {
        rows: [{
          cells: [{
            content: [
              { type: "image", props: { referenceKey: "img", url: "https://cdn.example/a.jpg", name: "\u56fe" }, content: [], children: [] },
              { type: "video", props: { referenceKey: "vid", url: "https://cdn.example/a.mp4" }, content: [], children: [] },
              { type: "audio", props: { referenceKey: "aud", url: "https://cdn.example/a.mp3" }, content: [], children: [] },
              { type: "file", props: { referenceKey: "doc", url: "https://cdn.example/a.pdf", name: "a.pdf" }, content: [], children: [] },
            ],
          }],
        }],
      },
      children: [],
    }],
    references: [
      { key: "img", reference: "asset.image", id: "asset-1" },
      { key: "vid", reference: "asset.video", id: "asset-2" },
      { key: "aud", reference: "asset.audio", id: "asset-3" },
      { key: "doc", reference: "asset.file", id: "asset-4" },
      { key: "unused", reference: "asset.image", id: "asset-5" },
    ],
  });
  assert.deepEqual([...usedRichTextReferenceKeys(document.content)], ["img", "vid", "aud", "doc"]);
  assert.deepEqual(document.references.map((item) => item.key), ["img", "vid", "aud", "doc"]);
  const cell = (document.content[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  assert.equal(cell?.content.every((item) => item.type !== "text" && item.props?.url === undefined && item.props?.name === undefined), true);
});

test("nested table keeps the image in its cell", () => {
  const image = { type: "image", props: { url: "https://cdn.example/a.jpg", name: "\u56fe" }, content: [], children: [] };
  const table: RichTextNode = {
    type: "table",
    props: {},
    content: {
      rows: [{
        cells: [{
          content: [{
            type: "table",
            props: {},
            content: { rows: [{ cells: [{ content: [image], props: {} }] }] },
            children: [],
          }],
          props: { header: true },
        }],
      }],
    },
    children: [],
  };
  const restored = fromTiptapDocument(toTiptapDocument([table]));
  const outer = (restored[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  const inner = (outer?.content[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  assert.equal(outer?.content[0]?.type, "table");
  assert.deepEqual(inner?.content, [image]);
  const document = sanitizeRichTextDocument({
    content: [{
      ...table,
      content: {
        rows: [{
          cells: [{
            content: [{
              type: "table",
              props: {},
              content: {
                rows: [{
                  cells: [{
                    content: [{ type: "image", props: { referenceKey: "img", url: "https://cdn.example/a.jpg", name: "\u56fe" }, content: [], children: [] }],
                  }],
                }],
              },
              children: [],
            }],
          }],
        }],
      },
    }],
    references: [
      { key: "img", reference: "asset.image", id: "asset-1" },
      { key: "unused", reference: "asset.image", id: "asset-5" },
    ],
  });
  assert.deepEqual(document.references.map((item) => item.key), ["img"]);
  const storedOuter = (document.content[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  const storedInner = (storedOuter?.content[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  assert.equal(storedInner?.content[0]?.props?.referenceKey, "img");
  assert.equal(storedInner?.content[0]?.props?.url, undefined);
});

test("table cell quote and list keep their image", () => {
  const image = { type: "image", props: { url: "https://cdn.example/a.jpg", name: "\u56fe" }, content: [], children: [] };
  const table: RichTextNode = {
    type: "table",
    props: {},
    content: {
      rows: [{
        cells: [{
          content: [
            { type: "quote", props: {}, content: [], children: [image] },
            { type: "bulletListItem", props: {}, content: [], children: [image] },
          ],
          props: {},
        }],
      }],
    },
    children: [],
  };
  const restored = fromTiptapDocument(toTiptapDocument([table]));
  const cell = (restored[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  assert.equal(cell?.content[0]?.type, "quote");
  assert.deepEqual(cell?.content[0]?.children, [image]);
  assert.equal(cell?.content[1]?.type, "bulletListItem");
  assert.deepEqual(cell?.content[1]?.children, [image]);
  const referenced = { ...image, props: { referenceKey: "img", url: "https://cdn.example/a.jpg", name: "\u56fe" } };
  const document = sanitizeRichTextDocument({
    content: [{
      ...table,
      content: {
        rows: [{ cells: [{ content: [{ type: "quote", props: {}, content: [], children: [referenced] }] }] }],
      },
    }],
    references: [
      { key: "img", reference: "asset.image", id: "asset-1" },
      { key: "unused", reference: "asset.image", id: "asset-5" },
    ],
  });
  assert.deepEqual(document.references.map((item) => item.key), ["img"]);
  const stored = (document.content[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  assert.equal(stored?.content[0]?.children?.[0]?.props?.url, undefined);
  assert.equal(stored?.content[0]?.children?.[0]?.props?.referenceKey, "img");
});

test("a preserved quote in a cell keeps its image", () => {
  const image = { type: "image", props: { url: "https://cdn.example/a.jpg", name: "\u56fe" }, content: [], children: [] };
  const table: RichTextNode = {
    type: "table",
    props: {},
    content: {
      rows: [{
        cells: [{
          content: [{
            type: "quote",
            props: {},
            content: [{ type: "text", text: "\u6ce8", styles: { tracking: "wide" } }],
            children: [image],
          }],
          props: {},
        }],
      }],
    },
    children: [],
  };
  const restored = fromTiptapDocument(toTiptapDocument([table]));
  const cell = (restored[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  assert.equal(cell?.content[0]?.type, "quote");
  assert.deepEqual(cell?.content[0]?.children, [image]);
  const again = fromTiptapDocument(toTiptapDocument(restored));
  const againCell = (again[0]?.content as { rows?: { cells?: RichTextTableCell[] }[] })?.rows?.[0]?.cells?.[0];
  assert.deepEqual(againCell?.content[0]?.children, [image]);
});

test("editor keeps an unsupported style by preserving the block", () => {
  const tiptap = toTiptapDocument([{
    type: "paragraph",
    content: [{ type: "text", text: "Marked", styles: { tracking: "wide" } }],
  }]);
  assert.equal(tiptap.content[0]?.type, "siteneraPreservedBlock");
});
