import assert from "node:assert/strict";
import test from "node:test";
import { layoutDraftContent } from "../src/features/cms/theme/data/layout-document.ts";
import { readSectionClipboard, sectionClipboardText } from "../src/features/cms/theme/data/section-clipboard.ts";
import { sectionsAcceptedBySlot, type SettingField } from "../src/features/cms/theme/data/settings.ts";
import { effectivePageHiddens, normalizeNewPageSectionIds, projectStoredSection, readStoredSlotSections, sameJsonValue, storedHiddenSignature } from "../src/features/cms/theme/data/slot-navigation.ts";
import { contentSectionOutline, useEditorContentDraft } from "../src/features/cms/theme/store/editor-content-draft.ts";
import type { DiySection } from "../src/features/cms/theme/components/types.ts";

const definitions = [
  { key: "hero", groups: ["site-header"] },
  { key: "text", groups: ["page"] },
  { key: "note", groups: ["page"] },
];

test("saving a snapshot preserves later edits and reversions in the draft", () => {
  const original = '{"settings":{"title":"Original"}}';
  const submitted = '{"settings":{"title":"Submitted"}}';
  const edited = '{"settings":{"title":"Edited during save"}}';
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [],
    identity: "theme:template:save-snapshot",
    labels: new Map(),
    layoutJson: original,
    templateJson: original,
    slots: [],
  });
  const draft = useEditorContentDraft.getState();
  draft.applyDocument("layout", submitted);
  draft.applyDocument("template", submitted);
  draft.applyDocument("layout", edited);
  draft.applyDocument("template", original);
  draft.markSaved({ layout: submitted, template: submitted });

  assert.deepEqual(useEditorContentDraft.getState().baseline, { layout: submitted, template: submitted });
  assert.deepEqual(draft.pending(), { layout: edited, template: original });
  draft.markSaved({ layout: edited, template: original });
  assert.equal(draft.dirty(), false);
});

test("canvas preview edits are discarded when the draft identity changes", () => {
  const draft = useEditorContentDraft.getState();
  draft.replaceDocuments({ catalog: [], identity: "theme-a:template-a:product", labels: new Map(), layoutJson: "{}", templateJson: "{}", slots: [] });
  draft.setCanvasPreviewSection({ id: "preview-hero", key: "hero", setting: { title: "Temporary" }, messages: {} });
  useEditorContentDraft.getState().replaceDocuments({ catalog: [], identity: "theme-b:template-b:product", labels: new Map(), layoutJson: "{}", templateJson: "{}", slots: [] });

  assert.deepEqual(useEditorContentDraft.getState().canvasPreviewSections, {});
});

test("canvas preview edits stay separate from page sections with the same component key", () => {
  const definition = { type: "section" as const, key: "hero", label: "Hero", groups: ["page"], settings: [], messages: [] };
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [definition],
    identity: "theme:template:canvas-isolation",
    labels: new Map([["hero", "Hero"]]),
    layoutJson: "{}",
    templateJson: "{}",
    pageJson: '{"slots":{"page.main":[{"id":"abc","key":"hero","settings":{"title":"Page title"}}]}}',
    pageId: "canvas-isolation",
    slots: [{ key: "page.main", label: "Main", scope: "page", groups: ["page"] }],
  });
  const before = useEditorContentDraft.getState().pageJson;
  useEditorContentDraft.getState().setCanvasPreviewSection({
    id: "preview-hero",
    key: "hero",
    setting: { title: "Canvas title" },
    messages: {},
  });

  assert.equal(useEditorContentDraft.getState().pageJson, before);
  assert.deepEqual(useEditorContentDraft.getState().canvasPreviewSections.hero?.setting, { title: "Canvas title" });
});

test("paste keeps sections the slot supports and skips the rest in order", () => {
  const slot = { groups: ["page"], max: 2 };
  const copied = [{ key: "hero" }, { key: "text" }, { key: "missing" }, { key: "note" }, { key: "text" }];
  assert.deepEqual(
    sectionsAcceptedBySlot(copied, slot, 0, definitions).map((section) => section.key),
    ["text", "note"],
  );
  assert.deepEqual(
    sectionsAcceptedBySlot(copied, slot, 1, definitions).map((section) => section.key),
    ["text"],
  );
  assert.deepEqual(sectionsAcceptedBySlot(copied, { groups: ["site-header"] }, 0, definitions).map((section) => section.key), ["hero"]);
});

test("pasting a mixed batch writes to the requested scope and reports the inserted count", () => {
  const draft = useEditorContentDraft.getState();
  draft.replaceDocuments({
    catalog: [
      { type: "section", key: "hero", label: "Hero", groups: ["site-header"], settings: [], messages: [] },
      { type: "section", key: "text", label: "Text", groups: ["page"], settings: [], messages: [] },
      { type: "section", key: "note", label: "Note", groups: ["page"], settings: [], messages: [] },
    ],
    identity: "theme:template:page",
    labels: new Map([["hero", "Hero"], ["text", "Text"]]),
    layoutJson: "{\"slots\":{}}",
    templateJson: "{\"slots\":{}}",
    pageJson: "{\"slots\":{\"page.main\":[]}}",
    pageId: "page",
    pageEntryId: "entry",
    pageRevision: 1,
    slots: [
      { key: "page.main", label: "Layout main", scope: "layout", groups: ["page"] },
      { key: "page.main", label: "Page main", scope: "page", groups: ["page"], max: 2 },
    ],
  });
  const copied = ["hero", "text", "note", "text"].map(copiedSection);
  const result = draft.pasteSections(copied, "page.main", "page");
  const current = useEditorContentDraft.getState();
  const page = JSON.parse(current.pageJson ?? "{}") as { slots: { "page.main": Array<{ id: string; key: string }> } };
  assert.deepEqual(current.pending(), { page: current.pageJson });
  assert.deepEqual(page.slots["page.main"].map((section) => section.key), ["text", "note"]);
  const id = page.slots["page.main"][1]?.id;
  assert.match(id ?? "", /^[a-z]{3}$/);
  assert.deepEqual(result, { selectedId: `page:page.main:${id}`, inserted: 2 });
  assert.equal(current.pasteSections(copied, "page.main", "page"), null);
  assert.equal(useEditorContentDraft.getState().pageJson, current.pageJson);
});

test("adding to a page slot preserves its inherited sections and visibility", () => {
  const slot = { key: "page.main", label: "Main", scope: "page" as const, groups: ["page"], max: 3 };
  const definition = { type: "section" as const, key: "text", label: "Text", groups: ["page"], settings: [], messages: [] };
  const inherited = [
    { id: "abc", key: "text", settings: { blockId: "original-anchor" } },
    { id: "def", key: "text", messages: { title: "Hidden copy" } },
  ];
  const templateJson = JSON.stringify({ slots: { "page.main": inherited, untouched: inherited }, hiddens: ["page.main:def"] });
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [definition],
    identity: "theme:template:inherited-page",
    labels: new Map([["text", "Text"]]),
    layoutJson: "{}",
    templateJson,
    pageJson: JSON.stringify({ hiddens: ["another-slot"] }),
    pageId: "inherited-page",
    slots: [slot],
  });
  const draft = useEditorContentDraft.getState();
  assert.equal(draft.sectionCount(slot), 2);
  assert.throws(() => draft.addSection({ definition, selectedSectionId: null, slot: { ...slot, max: 2 } }), /cannot take another component/);
  assert.equal(draft.dirty(), false);
  draft.addSection({ definition, selectedSectionId: null, slot });
  const next = useEditorContentDraft.getState();
  const page = JSON.parse(next.pageJson!);
  assert.deepEqual(page.slots["page.main"].slice(0, 2), inherited);
  assert.equal(page.slots["page.main"].length, 3);
  assert.equal(page.slots.untouched, undefined);
  assert.deepEqual(page.hiddens, ["another-slot", "page.main:def"]);
  assert.equal(next.templateJson, templateJson);
  assert.throws(() => next.addSection({ definition, selectedSectionId: null, slot }), /cannot take another component/);
});

test("pasting preserves inherited sections and respects an explicit empty override", () => {
  const definition = { type: "section" as const, key: "text", label: "Text", groups: ["page"], settings: [], messages: [] };
  const scenarios = [
    { pageId: "explicit-empty-page", pageJson: '{"slots":{"page.main":[]}}', inheritedCount: 0 },
    { pageId: "inherits-before-paste", pageJson: "{}", inheritedCount: 1 },
  ];
  for (const { pageId, pageJson, inheritedCount } of scenarios) {
    const slot = { key: "page.main", label: "Main", scope: "page" as const, groups: ["page"], max: inheritedCount + 1 };
    useEditorContentDraft.getState().replaceDocuments({
      catalog: [definition],
      identity: `theme:template:${pageId}`,
      labels: new Map([["text", "Text"]]),
      layoutJson: "{}",
      templateJson: '{"slots":{"page.main":[{"id":"abc","key":"text"}]}}',
      pageJson,
      pageId,
      slots: [slot],
    });
    const draft = useEditorContentDraft.getState();
    assert.equal(draft.sectionCount(slot), inheritedCount);
    const result = draft.pasteSections([copiedSection("text"), copiedSection("text")], slot.key);
    const sections = useEditorContentDraft.getState().sections;
    assert.equal(sections.length, inheritedCount + 1);
    assert.equal(sections.some(({ id }) => id === "abc"), inheritedCount > 0);
    assert.deepEqual(result, { selectedId: `page:page.main:${sections.at(-1)?.id}`, inserted: 1 });
  }
});

test("pasting clipboard text on another page preserves settings, bindings, and messages", () => {
  const settings = {
    desc: { re: "description", custom: { content: [{ type: "paragraph", content: [{ type: "text", text: "Manual" }] }], references: [] } },
    blockId: "old-anchor",
    __paragraph_1: "Editor only",
  };
  const settingBinds = { "desc.re": "{{ site.fields.descriptionSource | default: setting.value }}" };
  const messages = { title: "Copied title" };
  const catalog = [{ type: "section" as const, key: "product5", label: "Product detail 5", groups: ["page"], settings: [{ id: "desc", label: "Description", type: "rich" }], messages: [{ id: "title", label: "Title", type: "text" }] }];
  const shared = {
    catalog,
    labels: new Map(),
    layoutJson: '{"slots":{}}',
    templateJson: '{"slots":{}}',
    slots: [{ key: "page.main", label: "Main", scope: "page" as const, groups: ["page"] }],
  };
  const draft = useEditorContentDraft.getState();
  draft.replaceDocuments({
    ...shared,
    identity: "product5-source",
    pageId: "product5-source",
    pageJson: JSON.stringify({ slots: { "page.main": [{ id: "abc", key: "product5", settings, settingBinds, messages }] } }),
  });
  const source = useEditorContentDraft.getState().sections[0]!;
  assert.equal(source.key, "product5");
  const clipboard = sectionClipboardText([source]);
  assert.equal(draft.dirty(), false);

  draft.replaceDocuments({
    ...shared,
    identity: "product5-target",
    pageId: "product5-target",
    pageJson: '{"slots":{"page.main":[]}}',
  });
  const restored = readSectionClipboard(clipboard);
  assert.ok(restored);
  assert.ok(draft.pasteSections(restored, "page.main"));
  const pasted = useEditorContentDraft.getState().sections[0]!;
  assert.deepEqual(pasted.values, { desc: settings.desc });
  assert.deepEqual(pasted.settingBinds, settingBinds);
  assert.deepEqual(pasted.messages, messages);
  assert.notEqual(pasted.id, source.id);
  assert.equal(draft.dirty(), true);
  assert.ok(draft.pasteSections(restored, "page.main"));
  assert.notEqual(useEditorContentDraft.getState().sections[1]?.id, pasted.id);
});

test("clipboard rejects plain text, unknown versions, and malformed component data", () => {
  const valid = JSON.parse(sectionClipboardText([copiedSection("text")]));
  assert.equal(readSectionClipboard("ordinary text"), undefined);
  assert.equal(readSectionClipboard(JSON.stringify({ ...valid, type: "other" })), undefined);
  assert.equal(readSectionClipboard(JSON.stringify({ ...valid, version: 2 })), undefined);
  assert.equal(readSectionClipboard(JSON.stringify({ ...valid, sections: [{ ...valid.sections[0], messages: { title: 1 } }] })), undefined);
});

test("hiding a slot drops the hidden marks of its sections", () => {
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [],
    identity: "theme:template:hide-slot",
    labels: new Map(),
    layoutJson: "{\"slots\":{}}",
    templateJson: "{\"slots\":{}}",
    pageJson: JSON.stringify({
      hiddens: ["page.main:1", "page.top:1"],
      slots: { "page.main": [{ id: "1", key: "text", settings: {}, messages: {} }] },
    }),
    pageId: "hide-slot",
    slots: [{ key: "page.main", label: "Main", scope: "page", groups: ["page"] }],
  });
  useEditorContentDraft.getState().toggleHidden("page", "page.main");
  const hidden = JSON.parse(useEditorContentDraft.getState().pageJson ?? "{}") as { hiddens: string[] };
  assert.deepEqual(hidden.hiddens, ["page.top:1", "page.main"]);
  useEditorContentDraft.getState().toggleHidden("page", "page.main:1");
  const still = JSON.parse(useEditorContentDraft.getState().pageJson ?? "{}") as { hiddens: string[] };
  assert.deepEqual(still.hiddens, ["page.top:1", "page.main"]);
});

test("hiding a page slot waits until that page document exists", () => {
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [],
    identity: "theme:template:no-page",
    labels: new Map(),
    layoutJson: "{\"slots\":{}}",
    templateJson: "{\"slots\":{}}",
    slots: [{ key: "page.main", label: "Main", scope: "page", groups: ["page"] }],
  });
  useEditorContentDraft.getState().toggleHidden("page", "page.main");
  assert.equal(useEditorContentDraft.getState().pageJson, undefined);
  assert.equal(useEditorContentDraft.getState().templateJson, "{\"slots\":{}}");
});

test("inherited sections are selectable and editing or hiding one creates a page override", () => {
  const slot = { key: "page.main", label: "Main", scope: "page" as const, groups: ["page"] };
  const component = { id: "ijk", key: "text", settings: { title: "Template text" } };
  const templateJson = JSON.stringify({ slots: { [slot.key]: [component] }, hiddens: [slot.key] });
  const input = {
    catalog: [],
    identity: "theme:template:show-inherited-page",
    labels: new Map([["text", "Text"]]),
    layoutJson: "{}",
    templateJson,
    pageJson: "{}",
    pageId: "show-inherited-page",
    slots: [slot],
  };
  useEditorContentDraft.getState().replaceDocuments(input);
  const draft = useEditorContentDraft.getState();
  assert.deepEqual(draft.sections.map(({ id }) => id), ["ijk"]);
  assert.deepEqual(draft.storedSection("page", slot.key, "ijk"), component);
  assert.deepEqual([...effectivePageHiddens(draft.pageJson, draft.templateJson, draft.slots)], [slot.key]);
  assert.equal(draft.dirty(), false);
  draft.toggleHidden("page", slot.key);
  const visible = useEditorContentDraft.getState();
  assert.deepEqual(JSON.parse(visible.pageJson!), { slots: { [slot.key]: [component] } });
  visible.updateSection("page:page.main:ijk", { ...component, settings: { title: "Page text" } });
  assert.equal(useEditorContentDraft.getState().sections[0]?.values.title, "Page text");
  assert.equal(useEditorContentDraft.getState().templateJson, templateJson);
});

test("reordering or clearing inherited sections affects only the touched page slot", () => {
  const slot = { key: "page.main", label: "Main", scope: "page" as const, groups: ["page"] };
  const templateJson = '{"slots":{"page.main":[{"id":"ijk","key":"text"},{"id":"lmn","key":"text"}]}}';
  const input = {
    catalog: [],
    identity: "theme:template:reorder-inherited",
    labels: new Map([["text", "Text"]]),
    layoutJson: "{}",
    templateJson,
    pageJson: "{}",
    pageId: "reorder-inherited",
    slots: [slot],
  };
  useEditorContentDraft.getState().replaceDocuments(input);
  useEditorContentDraft.getState().reorderSections("page", slot.key, ["lmn", "ijk"], null);
  assert.deepEqual(useEditorContentDraft.getState().sections.map(({ id }) => id), ["lmn", "ijk"]);
  useEditorContentDraft.getState().discardPageEdits();
  assert.deepEqual(useEditorContentDraft.getState().sections.map(({ id }) => id), ["ijk", "lmn"]);
  assert.equal(useEditorContentDraft.getState().removeSlotSections(slot.key, "page:page.main:ijk"), null);
  assert.deepEqual(useEditorContentDraft.getState().sections, []);
  assert.deepEqual(JSON.parse(useEditorContentDraft.getState().pageJson!), { slots: { [slot.key]: [] } });
  assert.equal(useEditorContentDraft.getState().templateJson, templateJson);
});

test("an inherited section without an ID does not hide its neighbors or move when they are reordered", () => {
  const slot = { key: "page.main", label: "Main", scope: "page" as const, groups: ["page"] };
  const templateJson = '{"slots":{"page.main":[{"id":"ijk","key":"text"},{"key":"note"},{"id":"lmn","key":"text"}]}}';
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [],
    identity: "theme:template:mixed-inheritance",
    labels: new Map(),
    layoutJson: "{}",
    templateJson,
    pageJson: "{}",
    pageId: "mixed-inheritance",
    slots: [slot],
  });
  const draft = useEditorContentDraft.getState();
  assert.deepEqual(draft.sections.map(({ id }) => id), ["ijk", "lmn"]);
  assert.equal(draft.sectionCount(slot), 3);
  assert.equal(draft.dirty(), false);
  assert.throws(() => draft.reorderSections("page", slot.key, ["lmn"], null), /Component order is invalid/);
  assert.equal(draft.dirty(), false);
  draft.reorderSections("page", slot.key, ["lmn", "ijk"], null);
  const updated = useEditorContentDraft.getState();
  assert.deepEqual(updated.sections.map(({ key }) => key), ["text", "note", "text"]);
  assert.equal(updated.sections[0]?.id, "lmn");
  assert.match(updated.sections[1]?.id ?? "", /^[r-z][a-z]{2}$/);
  assert.equal(updated.sections[2]?.id, "ijk");
  assert.equal(updated.templateJson, templateJson);
});

test("saving a page remaps only new legacy or colliding IDs and updates their hidden marks", () => {
  const archive = [{ id: "ijk", key: "text" }, { id: "saved-legacy", key: "text" }];
  const baseline = JSON.stringify({ slots: { archive } });
  const page = JSON.stringify({
    slots: {
      main: [
        { id: "legacy-8", key: "text", settings: { blockId: "manual-anchor" } },
        { id: "ijk", key: "text" },
        { id: "ikl", key: "text" },
      ],
      archive,
    },
    hiddens: ["main:legacy-8", "main:ijk", "archive:ijk", "archive:saved-legacy"],
  });
  const allocated = ["raa", "rab"];
  const normalized = normalizeNewPageSectionIds(page, baseline, () => allocated.shift()!);
  assert.deepEqual(JSON.parse(normalized), {
    slots: {
      main: [
        { id: "raa", key: "text", settings: { blockId: "manual-anchor" } },
        { id: "rab", key: "text" },
        { id: "ikl", key: "text" },
      ],
      archive,
    },
    hiddens: ["main:raa", "main:rab", "archive:ijk", "archive:saved-legacy"],
  });
  assert.equal(normalizeNewPageSectionIds(normalized, baseline, () => assert.fail("IDs were already normalized")), normalized);
});

test("removing one section preserves the ID and hidden mark of the section after it", () => {
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [{ type: "section", key: "text", label: "Text", groups: ["page"], settings: [], messages: [] }],
    identity: "theme:template:renumber-page",
    labels: new Map([["text", "Text"]]),
    layoutJson: "{\"slots\":{}}",
    templateJson: "{\"slots\":{}}",
    pageJson: JSON.stringify({
      hiddens: ["page.main:2"],
      slots: {
        "page.main": [
          { id: "1", key: "text", settings: {}, messages: {} },
          { id: "2", key: "text", settings: { title: "Kept" }, messages: {} },
        ],
      },
    }),
    pageId: "renumber-page",
    pageEntryId: "entry",
    pageRevision: 1,
    slots: [{ key: "page.main", label: "Main", scope: "page", groups: ["page"] }],
  });
  useEditorContentDraft.getState().removeSection("page:page.main:1", null);
  const page = JSON.parse(useEditorContentDraft.getState().pageJson ?? "{}") as { hiddens: string[]; slots: { "page.main": Array<{ id: string; settings: { title?: string } }> } };
  assert.deepEqual(page.hiddens, ["page.main:2"]);
  assert.equal(page.slots["page.main"][0]?.id, "2");
  assert.equal(page.slots["page.main"][0]?.settings.title, "Kept");
});

test("removing a slot clears only that slot and drops its hidden sections", () => {
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [{ type: "section", key: "text", label: "Text", groups: ["page"], settings: [], messages: [] }],
    identity: "theme:template:remove-page",
    labels: new Map([["text", "Text"]]),
    layoutJson: "{\"slots\":{}}",
    templateJson: "{\"slots\":{}}",
    pageJson: JSON.stringify({
      hiddens: ["page.main:1", "page.top:1"],
      slots: {
        "page.main": [
          { id: "1", key: "text", settings: { title: "A" }, messages: { label: "Main" } },
          { id: "2", key: "text", settings: { title: "B" }, messages: {} },
        ],
        "page.top": [
          { id: "1", key: "text", settings: { title: "Top" }, messages: {} },
        ],
      },
    }),
    pageId: "remove-page",
    pageEntryId: "entry",
    pageRevision: 1,
    slots: [
      { key: "page.main", label: "Main", scope: "page", groups: ["page"] },
      { key: "page.top", label: "Top", scope: "page", groups: ["page"] },
    ],
  });
  const selected = useEditorContentDraft.getState().removeSlotSections("page.main", "page:page.main:2");
  const page = JSON.parse(useEditorContentDraft.getState().pageJson ?? "{}") as {
    hiddens?: string[];
    slots: { "page.main": unknown[]; "page.top": Array<{ settings: { title: string } }> };
  };
  assert.equal(selected, null);
  assert.deepEqual(page.slots["page.main"], []);
  assert.equal(page.slots["page.top"][0]?.settings.title, "Top");
  assert.equal(useEditorContentDraft.getState().sections.some((section) => section.slot === "page.main"), false);
  assert.deepEqual(page.hiddens, ["page.top:1"]);
  assert.equal(useEditorContentDraft.getState().removeSlotSections("page.main", "page:page.top:1"), "page:page.top:1");
  useEditorContentDraft.getState().toggleHidden("page", "page.top:1");
  const shown = JSON.parse(useEditorContentDraft.getState().pageJson ?? "{}") as { hiddens?: string[] };
  assert.equal(shown.hiddens, undefined);
});

test("theme settings report unchanged slots without rebuilding them", () => {
  const slots = { header: [{ id: "1", key: "text", settings: { title: "Header" }, messages: {} }] };
  const brand: SettingField = { type: "text", id: "brand", label: "Brand", default: "" };
  const document = {
    raw: { settings: { brand: "Old" }, slots },
    settings: { brand: "Old" },
    messages: {},
  };
  const draft = layoutDraftContent({ settings: [brand], messages: [] }, { brand: "New" }, document);
  assert.equal(draft.slotsUnchanged, true);
  const saved = JSON.parse(draft.contentJson) as { settings: { brand: string }; slots: typeof slots };
  assert.equal(saved.settings.brand, "New");
  assert.deepEqual(saved.slots, slots);
  const withParagraph = {
    ...document,
    raw: { ...document.raw, slots: { header: [{ id: "1", key: "text", settings: { __paragraph_0: "note" }, messages: {} }] } },
  };
  assert.equal(layoutDraftContent({ settings: [brand], messages: [] }, { brand: "New" }, withParagraph).slotsUnchanged, false);
});

test("a caller that already checked the slots does not rebuild sections", () => {
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [{ type: "section", key: "text", label: "Text", groups: ["page"], settings: [], messages: [] }],
    identity: "known-theme:template:known-slots",
    labels: new Map([["text", "Text"]]),
    layoutJson: JSON.stringify({
      settings: { brand: "Old" },
      slots: { header: [{ id: "1", key: "text", settings: { title: "Header" }, messages: {} }] },
    }),
    templateJson: "{\"slots\":{}}",
    pageJson: JSON.stringify({ slots: { "page.main": [{ id: "1", key: "text", settings: { title: "A" }, messages: {} }] } }),
    pageId: "known-slots",
    pageEntryId: "entry",
    pageRevision: 1,
    slots: [
      { key: "header", label: "Header", scope: "layout", groups: ["site-header"] },
      { key: "page.main", label: "Main", scope: "page", groups: ["page"] },
    ],
  });
  const before = useEditorContentDraft.getState().sections;
  useEditorContentDraft.getState().applyDocument("layout", JSON.stringify({
    settings: { brand: "New" },
    slots: { header: [{ id: "1", key: "text", settings: { title: "Different" }, messages: {} }] },
  }), true);
  assert.equal(useEditorContentDraft.getState().sections, before);
  assert.equal(useEditorContentDraft.getState().layoutJson.includes("Different"), true);
});

test("theme settings keep the existing sections when slots stay the same", () => {
  const slots = [
    { key: "header", label: "Header", scope: "layout" as const, groups: ["site-header"] },
    { key: "page.main", label: "Main", scope: "page" as const, groups: ["page"] },
  ];
  const pageJson = JSON.stringify({
    slots: { "page.main": [{ id: "1", key: "text", settings: { title: "A" }, messages: {} }] },
  });
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [{ type: "section", key: "text", label: "Text", groups: ["page"], settings: [], messages: [] }],
    identity: "theme:template:settings",
    labels: new Map([["text", "Text"]]),
    layoutJson: JSON.stringify({
      settings: { brand: "Old" },
      slots: { header: [{ id: "1", key: "text", settings: { title: "Header" }, messages: {} }] },
    }),
    templateJson: "{\"slots\":{}}",
    pageJson,
    pageId: "settings",
    pageEntryId: "entry",
    pageRevision: 1,
    slots,
  });
  const before = useEditorContentDraft.getState().sections;
  const nextLayout = JSON.stringify({
    settings: { brand: "New" },
    slots: { header: [{ id: "1", key: "text", settings: { title: "Header" }, messages: {} }] },
  });
  useEditorContentDraft.getState().applyDocument("layout", nextLayout);
  assert.equal(useEditorContentDraft.getState().sections, before);
  assert.equal(useEditorContentDraft.getState().layoutJson, nextLayout);
  useEditorContentDraft.getState().applyDocument("layout", JSON.stringify({
    settings: { brand: "New" },
    slots: { header: [{ id: "1", key: "text", settings: { title: "Moved" }, messages: {} }] },
  }));
  assert.notEqual(useEditorContentDraft.getState().sections, before);
  assert.equal(useEditorContentDraft.getState().sections.find((section) => section.scope === "layout")?.values.title, "Moved");
  assert.equal(useEditorContentDraft.getState().sections.find((section) => section.slot === "page.main")?.values.title, "A");
});

test("editing one component leaves the other component in place", () => {
  const slots = [
    { key: "page.main", label: "Main", scope: "page" as const, groups: ["page"] },
  ];
  useEditorContentDraft.getState().replaceDocuments({
    catalog: [{ type: "section", key: "text", label: "Text", groups: ["page"], settings: [], messages: [] }],
    identity: "theme:template:edit-one",
    labels: new Map([["text", "Text"]]),
    layoutJson: "{\"slots\":{}}",
    templateJson: "{\"slots\":{}}",
    pageJson: JSON.stringify({
      slots: {
        "page.main": [
          { id: "1", key: "text", settings: { title: "A" }, settingBinds: { title: "{{ site.name }}" }, messages: { label: "Main" } },
          { id: "2", key: "text", settings: { title: "B" }, messages: {} },
        ],
      },
    }),
    pageId: "edit-one",
    pageEntryId: "entry",
    pageRevision: 1,
    slots,
  });
  const before = useEditorContentDraft.getState().sections;
  const other = before.find((section) => section.id === "2");
  const outline = contentSectionOutline(before);
  useEditorContentDraft.getState().updateSection("page:page.main:1", {
    id: "1",
    key: "text",
    settings: { title: "Changed" },
    messages: { label: "Renamed" },
  });
  const after = useEditorContentDraft.getState().sections;
  const edited = after.find((section) => section.id === "1");
  const reread = readStoredSlotSections({
    labels: new Map([["text", "Text"]]),
    slots,
    templateContentJson: "{\"slots\":{}}",
    themeContentJson: "{\"slots\":{}}",
    pageContentJson: useEditorContentDraft.getState().pageJson,
  }).find((section) => section.id === "1");
  assert.equal(after, before);
  assert.equal(after.find((section) => section.id === "1"), before.find((section) => section.id === "1"));
  assert.equal(contentSectionOutline(after), outline);
  assert.equal(after.find((section) => section.id === "2"), other);
  assert.equal(edited?.values.title, "Changed");
  assert.equal(edited?.messages.label, "Renamed");
  assert.equal(edited?.settingBinds, undefined);
  assert.deepEqual(edited, reread);
});

test("a setting change keeps the navigation outline", () => {
  const base = { id: "1", key: "hero", label: "Hero", scope: "page" as const, slot: "main", messages: {} };
  const first = contentSectionOutline([{ ...base, values: { title: "A" } }]);
  const edited = contentSectionOutline([{ ...base, values: { title: "B" }, messages: { title: "Hello" } }]);
  assert.equal(first, edited);
  assert.notEqual(first, contentSectionOutline([{ ...base, label: "Banner", values: { title: "A" } }]));
  const hidden = JSON.stringify({ hiddens: ["main:1"], slots: { main: [{ id: "1", settings: { title: "A" } }] } });
  const retitled = JSON.stringify({ hiddens: ["main:1"], slots: { main: [{ id: "1", settings: { title: "B" } }] } });
  assert.equal(storedHiddenSignature(hidden, "{}", undefined), storedHiddenSignature(retitled, "{}", undefined));
  assert.notEqual(storedHiddenSignature(hidden, "{}", undefined), storedHiddenSignature(JSON.stringify({ slots: { main: [{ id: "1" }] } }), "{}", undefined));
  assert.notEqual(storedHiddenSignature(hidden, "{}", undefined), storedHiddenSignature(hidden, "{}", "{}"));
});

test("projecting the same section again reuses its messages", () => {
  const messages = { label: "Main" };
  const section = { id: "1", key: "text", settings: { title: "A" }, messages };
  const place = { scope: "page" as const, slot: "main", label: "Text" };
  const first = projectStoredSection(section, place);
  const second = projectStoredSection({ ...section, settings: { title: "B" } }, place);
  assert.equal(first.messages, second.messages);
  assert.equal(first.messages, messages);
  assert.equal(second.settingBinds, undefined);
  assert.equal(second.label, "Text");
});

test("a changed field is not treated as the same stored section", () => {
  const stored = { id: "1", settings: { title: "Old", note: "Keep" } };
  assert.equal(sameJsonValue(stored, { id: "1", settings: { title: "New", note: "Keep" } }), false);
  assert.equal(sameJsonValue(stored, { id: "1", settings: { title: "Old", note: "Keep" } }), true);
  assert.equal(sameJsonValue(stored, { id: "1", settings: { title: "Old", note: "Keep", extra: true } }), false);
});

function copiedSection(key: string): DiySection {
  return { id: "1", key, label: key, scope: "page", slot: "source", values: { title: key }, messages: {} };
}

test("undo and redo restore page components and compare them with the saved baseline", () => {
  const definition = { type: "section" as const, key: "text", label: "Text", groups: ["page"], settings: [], messages: [] };
  const slot = { key: "page.main", label: "Main", scope: "page" as const, groups: ["page"] };
  const input = {
    identity: "history-theme:history-template:history",
    catalog: [definition],
    labels: new Map([["text", "Text"]]),
    layoutJson: "{}",
    templateJson: "{}",
    pageJson: '{"slots":{"page.main":[]}}',
    pageId: "history",
    slots: [slot],
  };
  const draft = useEditorContentDraft.getState();
  draft.replaceDocuments(input);
  const id = draft.addSection({ definition, slot, selectedSectionId: null });
  const saved = draft.document("page");
  draft.markSaved({ page: saved });
  draft.replaceDocuments({ ...input, pageJson: saved });

  assert.equal(draft.restoreEdit("undo"), true);
  assert.deepEqual(useEditorContentDraft.getState().sections, []);
  assert.equal(draft.dirty(), true);
  assert.equal(draft.restoreEdit("redo"), true);
  assert.equal(draft.dirty(), false);
  assert.equal(draft.removeSection(id, id), null);
  assert.equal(draft.restoreEdit("undo"), true);
  draft.toggleHidden("page", slot.key);
  assert.equal(draft.restoreEdit("redo"), false);

  draft.replaceDocuments({ ...input, identity: "history-theme:history-template:other", pageId: "other" });
  assert.equal(draft.restoreEdit("undo"), false);
});
