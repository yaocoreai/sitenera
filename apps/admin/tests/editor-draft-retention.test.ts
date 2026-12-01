import assert from "node:assert/strict";
import test from "node:test";
import { draftLocaleMatches, localeSwitchWouldDropEdits, retainedDraftDocuments, savedPageRevisionApplies, selectedEditorDraftIdentity } from "../src/features/cms/theme/editor/lifecycle.ts";

const savedLayout = "{\"slots\":{\"header\":[]}}";
const editedLayout = "{\"slots\":{\"header\":[{\"id\":\"header-1\"}]}}";
const savedTemplate = "{\"slots\":{\"main\":[]}}";
const editedTemplate = "{\"slots\":{\"main\":[{\"id\":\"main-1\"}]}}";
const savedPage = "{\"slots\":{\"content\":[]}}";
const editedPage = "{\"slots\":{\"content\":[{\"id\":\"content-1\"}]}}";
const nextPage = "{\"slots\":{\"content\":[{\"id\":\"other\"}]}}";

test("switching pages keeps unsaved layout and template content", () => {
  const retained = retainedDraftDocuments({
    status: "ready",
    identity: "theme:page-template:page-a",
    layoutJson: editedLayout,
    templateJson: editedTemplate,
    pageJson: editedPage,
    pageId: "page-a",
    baseline: { layout: savedLayout, template: savedTemplate, page: savedPage },
  }, {
    identity: "theme:page-template:page-b",
    layoutJson: savedLayout,
    templateJson: savedTemplate,
    pageJson: nextPage,
    pageId: "page-b",
  });
  assert.equal(retained.layoutJson, editedLayout);
  assert.equal(retained.templateJson, editedTemplate);
  assert.equal(retained.pageJson, nextPage);
  assert.equal(retained.baseline.layout, savedLayout);
  assert.equal(retained.baseline.template, savedTemplate);
  assert.equal(retained.baseline.page, nextPage);
});

test("switching templates keeps unsaved layout content only", () => {
  const retained = retainedDraftDocuments({
    status: "ready",
    identity: "theme:page-template:page-a",
    layoutJson: editedLayout,
    templateJson: editedTemplate,
    pageJson: editedPage,
    pageId: "page-a",
    baseline: { layout: savedLayout, template: savedTemplate, page: savedPage },
  }, {
    identity: "theme:article-template:page-a",
    layoutJson: savedLayout,
    templateJson: "{\"slots\":{}}",
    pageJson: savedPage,
    pageId: "page-a",
  });
  assert.equal(retained.layoutJson, editedLayout);
  assert.equal(retained.templateJson, "{\"slots\":{}}");
  assert.equal(retained.pageJson, editedPage);
  assert.equal(retained.baseline.page, savedPage);
});

test("switching themes reloads the page even when the CMS page ID is shared", () => {
  const retained = retainedDraftDocuments({
    status: "ready",
    identity: "theme:page-template:page-a",
    layoutJson: editedLayout,
    templateJson: editedTemplate,
    pageJson: editedPage,
    pageId: "page-a",
    baseline: { layout: savedLayout, template: savedTemplate, page: savedPage },
  }, {
    identity: "other-theme:page-template:page-a",
    layoutJson: "{\"slots\":{}}",
    templateJson: "{\"slots\":{}}",
    pageJson: savedPage,
    pageId: "page-a",
  });
  assert.equal(retained.layoutJson, "{\"slots\":{}}");
  assert.equal(retained.templateJson, "{\"slots\":{}}");
  assert.equal(retained.pageJson, savedPage);
  assert.equal(retained.baseline.page, savedPage);
});

test("selecting another entry under the same template changes the expected draft identity", () => {
  const session = {
    phase: "ready" as const,
    theme: { id: "theme" },
    templates: [{ id: "template", key: "product.default" }],
    selectedTemplateId: "template",
    pages: [{ id: "entry-one", pageId: "page-one" }, { id: "entry-two", pageId: "page-two" }],
    selectedPageId: "entry-one",
  };
  assert.equal(selectedEditorDraftIdentity(session), "theme:template:page-one");
  assert.equal(selectedEditorDraftIdentity({ ...session, selectedPageId: "entry-two" }), "theme:template:page-two");
});

test("saving waits until the open draft belongs to the selected language", () => {
  assert.equal(draftLocaleMatches(undefined, undefined), true);
  assert.equal(draftLocaleMatches("", undefined), true);
  assert.equal(draftLocaleMatches("zh-cn", "zh-cn"), true);
  assert.equal(draftLocaleMatches("", "zh-cn"), false);
  assert.equal(draftLocaleMatches("zh-cn", undefined), false);
  assert.equal(localeSwitchWouldDropEdits("", "zh-cn", editedPage, savedPage, "ready"), true);
  assert.equal(localeSwitchWouldDropEdits("zh-cn", "zh-cn", editedPage, savedPage, "ready"), false);
  assert.equal(localeSwitchWouldDropEdits("", "zh-cn", savedPage, savedPage, "ready"), false);
  assert.equal(localeSwitchWouldDropEdits(undefined, "", editedPage, savedPage, "loading"), false);
  const draft = { identity: "theme:page-template:page-a", pageId: "page-a", pageLocale: "zh-cn" };
  assert.equal(savedPageRevisionApplies(draft, draft.identity, "page-a", "zh-cn"), true);
  assert.equal(savedPageRevisionApplies(draft, draft.identity, "page-b", "zh-cn"), false);
  assert.equal(savedPageRevisionApplies(draft, draft.identity, "page-a", ""), false);
  assert.equal(savedPageRevisionApplies({ ...draft, pageLocale: "" }, draft.identity, "page-a", ""), true);
  assert.equal(savedPageRevisionApplies({ ...draft, pageLocale: undefined }, draft.identity, "page-a", ""), true);
  assert.equal(savedPageRevisionApplies(draft, "other", "page-a", "zh-cn"), false);
});

test("a document reload that does not name a language keeps the current language draft", () => {
  const retained = retainedDraftDocuments({
    status: "ready",
    identity: "theme:page-template:page-a",
    layoutJson: editedLayout,
    templateJson: savedTemplate,
    pageJson: editedPage,
    pageId: "page-a",
    pageLocale: "zh-cn",
    baseline: { layout: savedLayout, template: savedTemplate, page: savedPage },
  }, {
    identity: "theme:page-template:page-a",
    layoutJson: savedLayout,
    templateJson: savedTemplate,
    pageJson: nextPage,
    pageId: "page-a",
  });
  assert.equal(retained.layoutJson, editedLayout);
  assert.equal(retained.templateJson, savedTemplate);
  assert.equal(retained.pageJson, editedPage);
  assert.equal(retained.baseline.page, savedPage);
});

test("switching language on the same page replaces the page draft and keeps layout and template edits", () => {
  const retained = retainedDraftDocuments({
    status: "ready",
    identity: "theme:page-template:page-a",
    layoutJson: editedLayout,
    templateJson: editedTemplate,
    pageJson: editedPage,
    pageId: "page-a",
    pageLocale: "",
    baseline: { layout: savedLayout, template: savedTemplate, page: savedPage },
  }, {
    identity: "theme:page-template:page-a",
    layoutJson: savedLayout,
    templateJson: savedTemplate,
    pageJson: nextPage,
    pageId: "page-a",
    pageLocale: "zh-cn",
  });
  assert.equal(retained.layoutJson, editedLayout);
  assert.equal(retained.templateJson, editedTemplate);
  assert.equal(retained.pageJson, nextPage);
  assert.equal(retained.baseline.layout, savedLayout);
  assert.equal(retained.baseline.template, savedTemplate);
  assert.equal(retained.baseline.page, nextPage);
});

test("reloading the same dirty document keeps the open draft", () => {
  const retained = retainedDraftDocuments({
    status: "ready",
    identity: "theme:page-template:page-a",
    layoutJson: editedLayout,
    templateJson: savedTemplate,
    pageJson: editedPage,
    pageId: "page-a",
    baseline: { layout: savedLayout, template: savedTemplate, page: savedPage },
  }, {
    identity: "theme:page-template:page-a",
    layoutJson: savedLayout,
    templateJson: savedTemplate,
    pageJson: savedPage,
    pageId: "page-a",
  });
  assert.equal(retained.layoutJson, editedLayout);
  assert.equal(retained.pageJson, editedPage);
  assert.equal(retained.baseline.layout, savedLayout);
});

test("reopening a page keeps its draft and refreshes the unedited layout and template", () => {
  const retained = retainedDraftDocuments({
    status: "ready",
    identity: "theme:page-template:page-a",
    layoutJson: savedLayout,
    templateJson: savedTemplate,
    pageJson: editedPage,
    pageId: "page-a",
    baseline: { layout: savedLayout, template: savedTemplate, page: savedPage },
  }, {
    identity: "theme:page-template:page-a",
    layoutJson: editedLayout,
    templateJson: editedTemplate,
    pageJson: savedPage,
    pageId: "page-a",
    pageLocale: "",
  });
  assert.deepEqual(retained, {
    layoutJson: editedLayout,
    templateJson: editedTemplate,
    pageJson: editedPage,
    baseline: { layout: editedLayout, template: editedTemplate, page: savedPage },
  });
});
