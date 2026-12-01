import assert from "node:assert/strict";
import test from "node:test";
import { readDocumentJson, stringifyDocument } from "../src/features/cms/theme/data/document-json.ts";
import { documentWithConverted, layoutDraftContent, readLayoutDocument, type LayoutDocument } from "../src/features/cms/theme/data/layout-document.ts";
import type { SettingField } from "../src/features/cms/theme/data/settings.ts";

test("document text matches JSON.stringify and stays parsed", () => {
  const value = {
    settings: { title: "A \"quote\"", count: 1, ready: true, empty: null, skip: undefined, line: "a\nb\u2028" },
    slots: { header: [{ id: "1", settings: { label: "\u4f60\u597d" } }, null] },
    messages: {},
    extra: [1, undefined, "x"],
  };
  const text = stringifyDocument(value);
  assert.equal(text, JSON.stringify(value));
  assert.notEqual(readDocumentJson(text), value);
  assert.deepEqual(readDocumentJson(text), JSON.parse(text));
  const holes = { items: [1, , 3] as unknown[] };
  assert.equal(stringifyDocument(holes), JSON.stringify(holes));
  assert.notEqual(readDocumentJson(stringifyDocument(holes)), holes);
});

test("unchanged slots are not written again", () => {
  let visits = 0;
  const section: Record<string, unknown> = { id: "1" };
  Object.defineProperty(section, "title", {
    enumerable: true,
    get() {
      visits += 1;
      return "Hello";
    },
  });
  const slots = { header: [section] };
  const firstDocument = { settings: { color: "red" }, slots };
  const first = stringifyDocument(firstDocument);
  const walked = visits;
  assert.ok(walked > 0);
  const secondDocument = { settings: { color: "blue" }, slots };
  const second = stringifyDocument(secondDocument);
  assert.equal(visits, walked);
  assert.equal(readDocumentJson(first), firstDocument);
  assert.equal(readDocumentJson(second), secondDocument);
  assert.equal(first, JSON.stringify({ settings: { color: "red" }, slots }));
  assert.equal(second, JSON.stringify({ settings: { color: "blue" }, slots }));
});

test("a settings edit keeps the stored messages object", () => {
  const title: SettingField = { type: "text", id: "title", label: "Title", default: "" };
  const notice: SettingField = { type: "textarea", id: "notice.preview", label: "Preview", default: "Hello" };
  const messages = { "notice.preview": "Hello" };
  const document: LayoutDocument = {
    raw: { slots: {}, settings: { title: "Old" }, messages },
    settings: { title: "Old" },
    messages: { "notice.preview": "Hello" },
  };
  const definition = { settings: [title], messages: [notice] };
  const first = layoutDraftContent(definition, { title: "A" }, document, "title");
  assert.equal(readDocumentJson(first.contentJson).messages, messages);
  const second = layoutDraftContent(definition, { title: "B" }, document, "title");
  assert.equal(readDocumentJson(second.contentJson).messages, messages);
  assert.equal(JSON.parse(second.contentJson).settings.title, "B");
});

test("an all-string message record is reused while settings change", () => {
  const contentJson = JSON.stringify({ settings: { title: "Old" }, messages: { notice: "Hello" }, slots: {} });
  const read = readLayoutDocument(contentJson);
  assert.equal(read.messages, read.raw.messages);
  const same = documentWithConverted(read, { ...read, messages: { notice: "Hello" } });
  assert.equal(same.messages, read.messages);
  const changed = documentWithConverted(read, { ...read, messages: { notice: "Next" } });
  assert.equal(changed.messages.notice, "Next");
  assert.notEqual(changed.messages, read.messages);
  const title: SettingField = { type: "text", id: "title", label: "Title", default: "" };
  const notice: SettingField = { type: "textarea", id: "notice", label: "Notice", default: "Hello" };
  const definition = { settings: [title], messages: [notice] };
  const first = layoutDraftContent(definition, { title: "A" }, read, "title");
  const second = layoutDraftContent(definition, { title: "B" }, read, "title");
  assert.equal(readDocumentJson(first.contentJson).messages, read.messages);
  assert.equal(readDocumentJson(second.contentJson).messages, read.messages);
});

test("a later field keeps the earlier edit when the sidebar baseline is stale", () => {
  const title: SettingField = { type: "text", id: "title", label: "Title", default: "" };
  const note: SettingField = { type: "text", id: "note", label: "Note", default: "" };
  const definition = { settings: [title, note], messages: [] as SettingField[] };
  const stored = readLayoutDocument(JSON.stringify({ settings: { title: "Old", note: "One" }, messages: {}, slots: {} }));
  const baseline: LayoutDocument = {
    raw: stored.raw,
    settings: { title: "Old", note: "One" },
    messages: stored.messages,
  };
  const first = layoutDraftContent(definition, { title: "New", note: "One" }, documentWithConverted(stored, baseline), "title");
  const live = readLayoutDocument(first.contentJson);
  const second = layoutDraftContent(definition, { title: "New", note: "Two" }, documentWithConverted(live, baseline), "note");
  const settings = readDocumentJson(second.contentJson).settings as { title: string; note: string };
  assert.equal(settings.title, "New");
  assert.equal(settings.note, "Two");
});

test("a repeated long string matches JSON.stringify", () => {
  const body = `${"Hello ".repeat(20)}He said "hi"\n`;
  const first = { settings: { body, title: "A" } };
  const second = { settings: { body, title: "B" } };
  assert.equal(stringifyDocument(first), JSON.stringify(first));
  assert.equal(stringifyDocument(second), JSON.stringify(second));
});

test("a shared object is written twice and a cycle still throws", () => {
  const shared = { id: "1" };
  const value = { left: shared, right: shared };
  assert.equal(stringifyDocument(value), JSON.stringify(value));
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.throws(() => stringifyDocument(cycle), /circular structure/);
  assert.equal(stringifyDocument({ title: "after" }), JSON.stringify({ title: "after" }));
});
