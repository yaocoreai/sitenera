import assert from "node:assert/strict";
import test from "node:test";
import { readLayoutDocument } from "../src/features/cms/theme/data/layout-document.ts";
import { previewDraftSources, previewDraftSuppliesPage, previewStatus, readPagePreview } from "../src/features/cms/theme/data/preview-page.ts";
import { readStoredSlotSections } from "../src/features/cms/theme/data/slot-navigation.ts";

import { normalizeThemeViewport, resolveEditorViewportPresets, resolveThemeViewportWidth } from "../src/features/cms/theme/data/viewport.ts";

test("an optional viewport definition still provides editor previews", () => {
  assert.deepEqual(resolveEditorViewportPresets(undefined).map(({ key, category }) => [key, category]), [
    ["large", "desktop"], ["desktop", "desktop"], ["tablet", "tablet"], ["mobile", "mobile"],
  ]);
  for (const [viewport, expectedWidth] of [
    [{ strategy: "bounded", supported: { minWidth: 800, maxWidth: 900 } }, 900],
    [{ strategy: "fixed", width: 850, height: 720 }, 850],
  ] as const) {
    const definition = normalizeThemeViewport(viewport);
    const previews = resolveEditorViewportPresets(definition);
    assert.equal(previews.length, 1);
    assert.equal(previews[0]?.category, "tablet");
    assert.equal(previews[0]?.width, expectedWidth);
    assert.equal(resolveThemeViewportWidth(definition, expectedWidth), expectedWidth);
  }
});

test("impossible viewport bounds fail during settings normalization", () => {
  for (const input of [
    { strategy: "bounded", maxWidth: 360 },
    { supported: { maxWidth: 360 } },
    { minWidth: 768, supported: { maxWidth: 700 } },
  ]) {
    assert.throws(() => normalizeThemeViewport(input), /Invalid viewport/);
  }
});

test("explicit viewport categories survive manifest normalization", () => {
  const viewport = normalizeThemeViewport({ previews: [
    { key: "compact", label: "Compact", width: 800, height: 900, category: "mobile" },
    { key: "wide", label: "Wide", width: 1024, height: 900 },
  ] });
  assert.deepEqual(resolveEditorViewportPresets(viewport).map(({ category }) => category), ["mobile", "desktop"]);
});

const emptyDocument = JSON.stringify({ slots: { header: [], "page.main": [] } });
const sectionDocument = JSON.stringify({ slots: { header: [{ id: "header-1", key: "header" }] } });

function ready(input: { empty?: boolean; modulePageLoading?: boolean; pageId?: string; pageLoading?: boolean; pageRequired?: boolean; previewError?: string; templateKey?: string } = {}) {
  return previewStatus({
    empty: input.empty,
    modulePageLoading: input.modulePageLoading,
    pageId: input.pageId,
    pageLoading: input.pageLoading ?? false,
    pageRequired: input.pageRequired,
    phase: "ready",
    previewError: input.previewError,
    templateContent: emptyDocument,
    templateKey: input.templateKey ?? "page",
    themeContent: emptyDocument,
    viewportOption: { key: "desktop" },
  });
}

test("a page with no slot sections shows the preview empty state", () => {
  const read = readPagePreview({
    pageContent: emptyDocument,
    pageId: "page-1",
    templateContent: emptyDocument,
    templateKey: "page",
    themeContent: emptyDocument,
  });
  assert.equal(read && "empty" in read ? read.empty : false, true);
  assert.deepEqual(ready({ empty: true, pageId: "page-1" }), {
    title: "No preview",
    description: "Add a component to a slot to preview the page.",
  });
});

test("one section in any document keeps the page preview", () => {
  for (const content of [
    { themeContent: sectionDocument, templateContent: emptyDocument, pageContent: emptyDocument },
    { themeContent: emptyDocument, templateContent: sectionDocument, pageContent: emptyDocument },
    { themeContent: emptyDocument, templateContent: emptyDocument, pageContent: sectionDocument },
  ]) {
    const read = readPagePreview({
      pageId: "page-1",
      templateKey: "page",
      ...content,
    });
    assert.equal(read && "empty" in read ? read.empty : true, false);
  }
  assert.equal(ready({ empty: false, pageId: "page-1" }), undefined);
});

test("a hidden section stays in the preview document", () => {
  const themeContent = JSON.stringify({ slots: { header: [{ id: "header-1", key: "header" }] }, hiddens: ["header:header-1"] });
  const read = readPagePreview({
    pageContent: emptyDocument,
    pageId: "page-1",
    templateContent: emptyDocument,
    templateKey: "page",
    themeContent,
  });
  assert.ok(read && "empty" in read);
  if (!read || !("empty" in read)) return;
  assert.equal(read.empty, false);
  assert.equal(read.sectionCount, 1);
  const layout = read.layout as { hiddens: string[]; slots: { header: unknown[] } };
  assert.deepEqual(layout.hiddens, ["header:header-1"]);
  assert.equal(layout.slots.header.length, 1);
});

test("a failed page list is not described as a missing selection", () => {
  assert.deepEqual(previewStatus({
    pageLoading: false,
    pagesError: "Unable to load pages",
    pageRequired: true,
    phase: "ready",
    templateContent: emptyDocument,
    templateKey: "page",
    themeContent: emptyDocument,
    viewportOption: { key: "desktop" },
  }), { title: "Pages unavailable", description: "Unable to load pages" });
  assert.equal(previewStatus({
    empty: true,
    pageId: "page-1",
    pageLoading: false,
    pagesError: "Unable to load pages",
    phase: "ready",
    templateContent: emptyDocument,
    templateKey: "page",
    themeContent: emptyDocument,
    viewportOption: { key: "desktop" },
  })?.description, "Add a component to a slot to preview the page.");
});

test("loading, selection, and invalid content stay ahead of the empty slots message", () => {
  assert.equal(ready({ empty: true })?.description, "Select a page to preview.");
  assert.equal(ready({ empty: true, pageId: "page-1", modulePageLoading: true })?.description, "Loading pages.");
  assert.equal(ready({ empty: true, pageId: "page-1", pageLoading: true })?.description, "Loading preview…");
  assert.equal(ready({ empty: true, pageId: "page-1", previewError: "Invalid content" })?.description, "Invalid content");
  const invalid = readPagePreview({
    pageContent: emptyDocument,
    pageId: "page-1",
    templateContent: "{",
    templateKey: "page",
    themeContent: emptyDocument,
  });
  assert.equal(invalid && "error" in invalid ? invalid.error : "", "Invalid content");
});

test("the same preview document is parsed once and reused", () => {
  const input = {
    pageContent: emptyDocument,
    pageId: "page-1",
    templateContent: emptyDocument,
    templateKey: "page",
    themeContent: sectionDocument,
  };
  const first = readPagePreview(input);
  const second = readPagePreview(input);
  const firstLayout = first && "layout" in first ? first.layout : undefined;
  const secondLayout = second && "layout" in second ? second.layout : undefined;
  assert.equal(firstLayout, secondLayout);
  assert.notEqual(firstLayout, undefined);
  const layout = readLayoutDocument(sectionDocument);
  assert.equal(firstLayout, layout.raw);
  const sections = readStoredSlotSections({
    labels: new Map([["header", "Header"]]),
    slots: [{ key: "header", label: "Header", scope: "layout", groups: ["site-header"] }],
    templateContentJson: emptyDocument,
    themeContentJson: sectionDocument,
  });
  assert.equal(sections[0]?.id, "header-1");
  const afterOutline = readPagePreview(input);
  assert.equal(afterOutline && "layout" in afterOutline ? afterOutline.layout : undefined, layout.raw);
});

test("a model module previews its template without a page", () => {
  assert.equal(ready({ empty: false, pageRequired: false }), undefined);
  assert.equal(ready({ empty: true, pageRequired: false })?.description, "Add a component to a slot to preview the page.");
  assert.equal(ready({ pageRequired: false, templateKey: "" })?.description, "Model modules do not use a page template.");
});

test("an error template still previews when its slots are empty", () => {
  const read = readPagePreview({
    templateContent: emptyDocument,
    templateKey: "error",
    themeContent: emptyDocument,
  });
  assert.equal(read && "empty" in read ? read.empty : false, true);
  assert.equal(ready({ empty: true, templateKey: "error" }), undefined);
});

test("the current page draft supplies preview content", () => {
  assert.equal(previewDraftSuppliesPage({
    draftPage: "{\"slots\":{}}",
    draftPageId: "page-a",
    draftStatus: "ready",
    pageId: "page-a",
  }), true);
  assert.equal(previewDraftSuppliesPage({
    draftPage: "{\"slots\":{}}",
    draftPageId: "page-a",
    draftStatus: "ready",
    pageId: "page-b",
  }), false);
  assert.equal(previewDraftSuppliesPage({
    contentLocale: "zh-cn",
    draftPage: "{\"slots\":{}}",
    draftPageId: "page-a",
    draftPageLocale: "",
    draftStatus: "ready",
    pageId: "page-a",
  }), false);
  assert.equal(previewDraftSuppliesPage({
    draftPage: "{\"slots\":{}}",
    draftPageId: "page-a",
    draftStatus: "hidden",
    pageId: "page-a",
  }), false);
});

test("a page switch keeps the open layout draft in the preview", () => {
  const sources = previewDraftSources({
    draftIdentity: "theme:page-template:page-a",
    draftLayout: "{\"slots\":{\"header\":[{\"id\":\"draft\"}]}}",
    draftPage: "{\"slots\":{\"content\":[{\"id\":\"old\"}]}}",
    draftPageId: "page-a",
    draftStatus: "ready",
    draftTemplate: "{\"slots\":{\"main\":[{\"id\":\"draft-template\"}]}}",
    pageContent: "{\"slots\":{\"content\":[{\"id\":\"next\"}]}}",
    pageId: "page-b",
    templateContent: "{\"slots\":{\"main\":[]}}",
    templateId: "page-template",
    templateKey: "page",
    themeContent: "{\"slots\":{\"header\":[]}}",
    themeId: "theme",
  });
  assert.equal(sources.layout, "{\"slots\":{\"header\":[{\"id\":\"draft\"}]}}");
  assert.equal(sources.template, "{\"slots\":{\"main\":[{\"id\":\"draft-template\"}]}}");
  assert.equal(sources.page, "{\"slots\":{\"content\":[{\"id\":\"next\"}]}}");
});

test("a template switch does not preview the previous template draft", () => {
  const sources = previewDraftSources({
    draftIdentity: "theme:page-template:page-a",
    draftLayout: "{\"slots\":{\"header\":[{\"id\":\"draft\"}]}}",
    draftPage: "{\"slots\":{\"content\":[{\"id\":\"draft-page\"}]}}",
    draftPageId: "page-a",
    draftStatus: "ready",
    draftTemplate: "{\"slots\":{\"main\":[{\"id\":\"draft-template\"}]}}",
    pageContent: "{\"slots\":{\"content\":[]}}",
    pageId: "page-a",
    templateContent: "{\"slots\":{\"article\":[]}}",
    templateId: "article-template",
    templateKey: "article",
    themeContent: "{\"slots\":{\"header\":[]}}",
    themeId: "theme",
  });
  assert.equal(sources.layout, "{\"slots\":{\"header\":[{\"id\":\"draft\"}]}}");
  assert.equal(sources.template, "{\"slots\":{\"article\":[]}}");
  assert.equal(sources.page, "{\"slots\":{\"content\":[{\"id\":\"draft-page\"}]}}");
});

test("a language switch keeps layout and template drafts and uses the requested page", () => {
  const sources = previewDraftSources({
    contentLocale: "zh-cn",
    draftIdentity: "theme:page-template:page-a",
    draftLayout: "{\"slots\":{\"header\":[{\"id\":\"draft\"}]}}",
    draftPage: "{\"slots\":{\"content\":[{\"id\":\"english\"}]}}",
    draftPageId: "page-a",
    draftPageLocale: "",
    draftStatus: "ready",
    draftTemplate: "{\"slots\":{\"main\":[{\"id\":\"draft-template\"}]}}",
    pageContent: "{\"slots\":{\"content\":[{\"id\":\"chinese\"}]}}",
    pageId: "page-a",
    templateContent: "{\"slots\":{\"main\":[]}}",
    templateId: "page-template",
    templateKey: "page",
    themeContent: "{\"slots\":{\"header\":[]}}",
    themeId: "theme",
  });
  assert.equal(sources.layout, "{\"slots\":{\"header\":[{\"id\":\"draft\"}]}}");
  assert.equal(sources.template, "{\"slots\":{\"main\":[{\"id\":\"draft-template\"}]}}");
  assert.equal(sources.page, "{\"slots\":{\"content\":[{\"id\":\"chinese\"}]}}");
});
