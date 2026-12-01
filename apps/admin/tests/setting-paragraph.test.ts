import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { layoutMessageFields, layoutMessagesContentJson, layoutMessageValues, type LayoutDocument } from "@admin/features/cms/theme/data/layout-document.ts";
import { fromFormValues, messageRecord, toFormValues, type SettingField } from "@admin/features/cms/theme/data/settings.ts";
import { defineLayout, defineSection, messageDefaults } from "@platform/theme/define.ts";
import { sectionPreviewSetting } from "@platform/theme/section-preview.ts";
import { omitStoredParagraphValues as omitAdminParagraphValues } from "../src/features/cms/contract/setting-content.ts";
import { omitParagraphContentJson, omitStoredParagraphValues, parseSettingContent } from "@platform/theme/setting-content.ts";

const paragraph: SettingField = {
  type: "paragraph",
  id: "__paragraph_0",
  label: "",
  content: "See the [guide](https://example.com/guide).",
  default: null,
};

describe("paragraph setting content", () => {
  it("renders markdown links and leaves surrounding text intact", () => {
    assert.deepEqual(parseSettingContent("Before [guide](https://example.com/docs) after."), [
      { type: "text", text: "Before " },
      { type: "link", text: "guide", href: "https://example.com/docs" },
      { type: "text", text: " after." },
    ]);
  });

  it("keeps mailto links and drops other protocols", () => {
    const parts = parseSettingContent("[mail](mailto:ada@example.com) [bad](javascript:alert(1))");
    assert.deepEqual(parts.filter((part) => part.type === "link"), [
      { type: "link", text: "mail", href: "mailto:ada@example.com" },
    ]);
  });

  it("drops credentials and relative urls", () => {
    const parts = parseSettingContent("[user](https://ada:secret@example.com) [home](/docs)");
    assert.deepEqual(parts.map((part) => part.type), ["text", "text", "text"]);
  });

  it("is editor-only and does not round-trip into stored settings", () => {
    const color: SettingField = { type: "color", id: "colors.background", label: "Page background", default: "#ffffff" };
    const fields = [paragraph, color];
    assert.deepEqual(toFormValues(fields, { "colors.background": "#111111" }), { colors: { background: "#111111" } });
    assert.deepEqual(fromFormValues(fields, { __paragraph_0: "See the guide.", colors: { background: "#111111" } }, {}), {
      "colors.background": "#111111",
    });
  });

  it("accepts a paragraph without an id and keeps it out of preview settings", () => {
    const section = defineSection({
      label: "Hero",
      groups: ["page"],
      settings: [
        { type: "paragraph", content: "Intro copy. [Docs](https://example.com)." },
        { type: "text", id: "title", label: "Title", default: "Hello" },
      ],
    });
    assert.equal(section.settings[0]?.type, "paragraph");
    assert.deepEqual(sectionPreviewSetting(section.settings), { title: "Hello" });
  });

  it("strips paragraph keys from stored content, including nested sections", () => {
    const stored = {
      settings: { __paragraph_0: "See the guide.", "colors.background": "#ffffff" },
      slots: {
        header: [{ id: "header-1", settings: { __paragraph_2: "Note", brandName: "Chen Studio" } }],
      },
    };
    assert.deepEqual(omitStoredParagraphValues(stored), {
      settings: { "colors.background": "#ffffff" },
      slots: { header: [{ id: "header-1", settings: { brandName: "Chen Studio" } }] },
    });
    const json = JSON.stringify(stored);
    const cleaned = JSON.parse(omitParagraphContentJson(json)) as { settings: Record<string, unknown> };
    assert.equal(Object.hasOwn(cleaned.settings, "__paragraph_0"), false);
    const unchanged = JSON.stringify({ settings: { brandName: "Chen Studio" } });
    assert.equal(omitParagraphContentJson(unchanged), unchanged);
  });

  it("does not walk rich text nodes while stripping a paragraph key", () => {
    let walked = false;
    const content = new Proxy([{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }], {
      get(target, prop, receiver) {
        if (prop === "length" || prop === "0") walked = true;
        return Reflect.get(target, prop, receiver);
      },
    });
    const body = { content, references: [] };
    const cleaned = omitAdminParagraphValues({ body, __paragraph_0: "Hint" }) as { body: typeof body };
    assert.equal(walked, false);
    assert.equal(cleaned.body, body);
    assert.equal(Object.hasOwn(cleaned, "__paragraph_0"), false);
  });

  it("keeps a message paragraph in the editor and out of stored messages", () => {
    const layout = defineLayout({
      label: "Studio",
      settings: [],
      messages: [
        { type: "paragraph", content: "Editor note. [Docs](https://example.com)." },
        { type: "message", id: "notice.preview", label: "Preview notice", description: "Shown in preview.", default: "Preview" },
      ],
      slots: [{ key: "header", label: "Header", scope: "layout", groups: ["header"] }],
    });
    assert.equal(layout.messages?.[0]?.type, "paragraph");
    assert.equal("id" in (layout.messages?.[0] ?? {}), false);
    assert.deepEqual(messageDefaults(layout.messages), { "notice.preview": "Preview" });
    assert.equal(JSON.stringify(messageDefaults(layout.messages)).includes("Editor note"), false);
    const fields: SettingField[] = [
      { type: "paragraph", id: "__paragraph_0", label: "", content: "Editor note.", default: null },
      { type: "textarea", id: "notice.preview", label: "Preview notice", description: "Shown in preview.", default: "Preview" },
    ];
    assert.deepEqual(messageRecord(fields), { "notice.preview": "Preview" });
    const statusMessages: SettingField[] = [
      { type: "paragraph", id: "__paragraph_0", label: "", content: "Editor note.", default: null },
      { type: "textarea", id: "code.400", label: "400", description: "Status title.", default: "Bad request" },
    ];
    const emptyDocument: LayoutDocument = { raw: { slots: {} }, settings: {}, messages: {} };
    assert.equal(layoutMessageFields(statusMessages)[1]?.id, "message_1");
    assert.equal(layoutMessageFields(statusMessages)[1]?.label, "400");
    assert.equal(layoutMessageFields(statusMessages)[1]?.description, "Status title.");
    assert.deepEqual(layoutMessageValues(statusMessages, emptyDocument), { message_1: "Bad request" });
    const saved = JSON.parse(layoutMessagesContentJson({ settings: [], messages: statusMessages }, { message_1: "Stored" }, emptyDocument)) as { messages: Record<string, unknown> };
    assert.deepEqual(saved.messages, { "code.400": "Stored" });
    assert.equal(JSON.stringify(saved).includes("Editor note"), false);
    assert.equal(JSON.stringify(saved).includes("paragraph"), false);
  });

  it("rejects an empty message paragraph and a paragraph id", () => {
    assert.throws(() => defineLayout({
      label: "Studio",
      settings: [],
      messages: [{ type: "paragraph", content: "   " }],
      slots: [{ key: "header", label: "Header", scope: "layout", groups: ["header"] }],
    }), /paragraph message requires content/);
    assert.throws(() => defineLayout({
      label: "Studio",
      settings: [],
      messages: [{ type: "paragraph", id: "note", content: "Hello" } as never],
      slots: [{ key: "header", label: "Header", scope: "layout", groups: ["header"] }],
    }), /paragraph message cannot have an id/);
  });

  it("rejects an empty paragraph and a paragraph id", () => {
    assert.throws(() => defineSection({
      label: "Hero",
      groups: ["page"],
      settings: [{ type: "paragraph", content: "   " }],
    }), /Paragraph setting requires content/);
    assert.throws(() => defineSection({
      label: "Hero",
      groups: ["page"],
      settings: [{ type: "paragraph", id: "note", content: "Hello" } as never],
    }), /Paragraph setting cannot have an id/);
  });
});

it("does not walk a clean slot tree again", () => {
  const clean = { settings: { title: "A" }, slots: [{ id: "1" }] };
  assert.equal(omitAdminParagraphValues(clean), clean);
  assert.equal((omitAdminParagraphValues(clean) as typeof clean).slots, clean.slots);
  const dirty = omitAdminParagraphValues({ settings: { __paragraph_0: "note", title: "A" } }) as { settings: { title?: string } };
  assert.equal(dirty.settings.title, "A");
  assert.equal("__paragraph_0" in dirty.settings, false);
  let visits = 0;
  const section: Record<string, unknown> = {};
  Object.defineProperty(section, "id", {
    enumerable: true,
    get() {
      visits += 1;
      return "1";
    },
  });
  const slots = { header: [section] };
  omitAdminParagraphValues(slots);
  const walked = visits;
  assert.ok(walked > 0);
  omitAdminParagraphValues(slots);
  assert.equal(visits, walked);
});

it("an unrelated edit keeps the stored rich text object", () => {
  let visits = 0;
  const body: Record<string, unknown> = { references: [] };
  Object.defineProperty(body, "content", {
    enumerable: true,
    get() {
      visits += 1;
      return [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }];
    },
  });
  const fields: SettingField[] = [
    { type: "text", id: "title", label: "Title", default: "" },
    { type: "rich", id: "body", label: "Body", default: null },
  ];
  const previous = { title: "Old", body };
  const kept = fromFormValues(fields, { title: "New", body }, previous, "title");
  assert.equal(kept.title, "New");
  assert.equal(kept.body, body);
  assert.equal(visits, 0);
  const again = fromFormValues(fields, { title: "Newer", body }, kept, "title");
  assert.equal(again.body, body);
  assert.notEqual(again, kept);
  const same = fromFormValues(fields, { title: "Newer", body }, again, "title");
  assert.equal(same, again);
  fromFormValues(fields, { title: "New", body }, previous, "body");
  assert.ok(visits > 0);
});

it("an edit in one array item leaves the other item's rich text untouched", () => {
  let visits = 0;
  const body: Record<string, unknown> = { references: [] };
  Object.defineProperty(body, "content", {
    enumerable: true,
    get() {
      visits += 1;
      return [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }];
    },
  });
  const fields: SettingField[] = [{
    type: "array",
    id: "slides",
    label: "Slides",
    default: [],
    items: {
      type: "object",
      fields: [
        { type: "text", id: "title", label: "Title", default: "" },
        { type: "rich", id: "body", label: "Body", default: null },
      ],
    },
  }];
  const first = { id: "1", title: "First", body: { references: [], content: [] } };
  const second = { id: "2", title: "Second", body };
  const previous = { slides: [first, second] };
  const kept = fromFormValues(fields, {
    slides: [
      { id: "1", title: "Renamed", body: first.body },
      { id: "2", title: "Second", body },
    ],
  }, previous, "slides") as { slides: unknown[] };
  assert.equal(kept.slides[1], second);
  assert.equal(visits, 0);
  let editedVisits = 0;
  const editedBody: Record<string, unknown> = { references: [] };
  Object.defineProperty(editedBody, "content", {
    enumerable: true,
    get() {
      editedVisits += 1;
      return [{ type: "paragraph", content: [{ type: "text", text: "Next" }] }];
    },
  });
  const edited = fromFormValues(fields, {
    slides: [
      first,
      { id: "2", title: "Second", body: editedBody },
    ],
  }, previous, "slides") as { slides: { body: unknown }[] };
  assert.equal(edited.slides[0], first);
  assert.notEqual(edited.slides[1]?.body, editedBody);
  assert.ok(editedVisits > 0);
  assert.equal(visits, 0);
});

it("an edit in one tree node leaves the other node's rich text untouched", () => {
  let visits = 0;
  const body: Record<string, unknown> = { references: [] };
  Object.defineProperty(body, "content", {
    enumerable: true,
    get() {
      visits += 1;
      return [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }];
    },
  });
  const fields: SettingField[] = [{
    type: "tree",
    id: "menu",
    label: "Menu",
    default: [],
    fields: [
      { type: "text", id: "label", label: "Label", default: "" },
      { type: "rich", id: "body", label: "Body", default: null },
    ],
  }];
  const first = { id: "1", label: "Home", body: { references: [], content: [] }, children: [] };
  const second = { id: "2", label: "About", body, children: [] };
  const previous = { menu: [first, second] };
  const kept = fromFormValues(fields, {
    menu: [
      { id: "1", label: "Start", body: first.body, children: [] },
      { id: "2", label: "About", body, children: [] },
    ],
  }, previous, "menu") as { menu: unknown[] };
  assert.equal(kept.menu[1], second);
  assert.equal(visits, 0);
});

it("committing the same rich text document again does not reread it", () => {
  let visits = 0;
  const body: Record<string, unknown> = { references: [] };
  Object.defineProperty(body, "content", {
    enumerable: true,
    get() {
      visits += 1;
      return [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }];
    },
  });
  const fields: SettingField[] = [{
    type: "array",
    id: "slides",
    label: "Slides",
    default: [],
    items: {
      type: "object",
      fields: [
        { type: "text", id: "title", label: "Title", default: "" },
        { type: "rich", id: "body", label: "Body", default: null },
      ],
    },
  }];
  const item = { id: "1", title: "First", body };
  const first = fromFormValues(fields, { slides: [item] }, { slides: [] }, "slides.0.title") as {
    slides: { body: unknown }[];
  };
  const walked = visits;
  assert.ok(walked > 0);
  const again = fromFormValues(fields, {
    slides: [{ ...item, title: "Second" }],
  }, { slides: [{ id: "1", title: "First", body: { stale: true } }] }, "slides.0.title") as {
    slides: { body: unknown }[];
  };
  assert.equal(visits, walked);
  assert.equal(again.slides[0]?.body, first.slides[0]?.body);
});

it("an edit in one table row leaves the other row untouched", () => {
  const fields: SettingField[] = [{
    type: "table",
    id: "grid",
    label: "Grid",
    default: [],
    columns: ["A", "B"],
  }];
  const keptRow = ["one", "two"];
  const previous = { grid: [keptRow, ["old", "old"]] };
  const next = fromFormValues(fields, {
    grid: [["one", "two"], ["old", "new"]],
  }, previous, "grid.1.1") as { grid: string[][] };
  assert.equal(next.grid[0], keptRow);
  assert.deepEqual(next.grid[1], ["old", "new"]);
  assert.notEqual(next.grid[1], previous.grid[1]);

  const live = [["one", "two"], ["old", "old"]];
  live[1]![1] = "new";
  const copied = fromFormValues(fields, { grid: live }, { grid: live }, "grid.1.1") as { grid: string[][] };
  assert.notEqual(copied.grid, live);
  assert.notEqual(copied.grid[1], live[1]);
  assert.deepEqual(copied.grid[1], ["old", "new"]);
});
