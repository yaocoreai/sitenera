import assert from "node:assert/strict";
import test from "node:test";
import { buildTemplateCascaderOptions, buildTemplateFamilyOptions, resolveTemplateInstanceKey } from "../src/features/cms/modules/lib/template-options.ts";
import { editorClearsPageSection, editorClearsSection, editorDocumentChange, editorDocumentPanel, editorDraftIdentity, editorTemplateChanged, draftEditorPaused, failedPageLoadKeepsSelection, installedSeedTemplateKey, modulePageListChanging, moduleReselectLeavesError, moduleSwitchStartsLoad, navigationTemplateError, publicPreviewUnavailable, resolveCurrentModule, resolveCurrentPage, sectionEditorTarget, selectedTemplateIdAfterModuleReplace, selectedTemplateIdForPage, templateAfterPageLoad, templateContentForCopy, templateDirectoryKey, templateForSelection, templateIdAfterPageLoad, templateIdAfterPageTemplateChange, templateSwitchKeepsDraft } from "../src/features/cms/theme/editor/lifecycle.ts";
import type { TemplateInstance } from "../src/features/cms/theme/data/template-instances.ts";

function optionValues(options: ReturnType<typeof buildTemplateCascaderOptions>) {
  const values: string[] = [];
  for (const option of options) {
    values.push(option.value);
    for (const child of option.children ?? []) values.push(child.value);
  }
  return values;
}

test("canvas component editors do not require a loaded page draft", () => {
  const target = "theme:template:page";
  assert.equal(sectionEditorTarget(target, "", true), target);
  assert.equal(sectionEditorTarget(target, target, false), target);
  assert.equal(sectionEditorTarget(target, "", false), "");
  assert.equal(sectionEditorTarget(target, "other:template:page", false), "");
});

test("a seed instance does not reuse its directory value in the template cascader", () => {
  const options = buildTemplateCascaderOptions([
    { key: "page", groupKey: "page", label: "Page" },
    { key: "page.landing", groupKey: "page", label: "Landing" },
    { key: "article", groupKey: "article", label: "Article" },
  ]);
  const values = optionValues(options);
  assert.equal(new Set(values).size, values.length);
  const page = options.find((option) => option.label === "page");
  assert.equal(page?.value, "directory:page");
  assert.deepEqual(page?.children?.map((item) => [item.value, item.label]), [
    ["page", "Page"],
    ["page.landing", "Landing"],
  ]);
  assert.equal(page?.literal, undefined);
  assert.equal(page?.children?.every((item) => item.literal === true), true);
});

test("a missing seed key still appears beside other instances in its directory", () => {
  const options = buildTemplateCascaderOptions(
    [{ key: "page.landing", groupKey: "page", label: "Landing" }],
    ["page"],
  );
  const page = options.find((option) => option.label === "page");
  assert.deepEqual(page?.children?.map((item) => item.value), ["page", "page.landing"]);
  assert.equal(page?.children?.find((item) => item.value === "page")?.literal, undefined);
  assert.equal(page?.children?.find((item) => item.value === "page.landing")?.literal, true);
});

test("template fallback prefers the directory seed over a derived instance", () => {
  const templates = [
    { key: "page.aaa", groupKey: "page" },
    { key: "page.default", groupKey: "page" },
    { key: "page", groupKey: "page" },
  ];
  assert.equal(resolveTemplateInstanceKey("page", templates), "page");
  assert.equal(resolveTemplateInstanceKey("", templates, "page"), "page");
  assert.equal(resolveTemplateInstanceKey("page", [
    { key: "page.default", groupKey: "page" },
    { key: "page.aaa", groupKey: "page" },
  ]), "page.aaa");
});

test("extra instance keys group by the longest catalog directory", () => {
  const options = buildTemplateCascaderOptions(
    [],
    ["article.list", "article.list.landing"],
    ["article", "article.list"],
  );
  const group = options.find((option) => option.value === "directory:article.list");
  assert.deepEqual(group?.children?.map((item) => item.value), ["article.list", "article.list.landing"]);
});

test("changing a module directory requires the seed instance to be installed", () => {
  assert.equal(installedSeedTemplateKey({
    currentDirectory: "page",
    nextDirectory: "page",
    seedInstanceKey: "page",
    installedKeys: ["page.default"],
  }), undefined);
  assert.equal(installedSeedTemplateKey({
    currentDirectory: "",
    nextDirectory: "page",
    seedInstanceKey: "page",
    installedKeys: ["page"],
  }), "page");
  assert.throws(() => installedSeedTemplateKey({
    currentDirectory: "",
    nextDirectory: "page",
    seedInstanceKey: "page",
    installedKeys: ["page.default"],
  }), /Template seed is not installed/);
  assert.throws(() => installedSeedTemplateKey({
    currentDirectory: "",
    nextDirectory: "page",
    installedKeys: ["page.default"],
  }), /Template seed is missing/);
  assert.throws(() => installedSeedTemplateKey({
    currentDirectory: "page",
    nextDirectory: "",
    seedInstanceKey: "page",
    installedKeys: ["page"],
  }), /Choose a template directory/);
});

test("a page module does not borrow another template", () => {
  const templates = [
    { id: "other", key: "page.default" },
    { id: "error", key: "error" },
  ] as TemplateInstance[];
  const module = { id: "ad", key: "advertisement", name: "Advertisement", type: "page" as const, defaultTemplateKey: "page" };
  assert.equal(templateForSelection(templates, module, undefined), undefined);
  assert.equal(templateForSelection(templates, { ...module, defaultTemplateKey: "page.default" }, undefined)?.id, "other");
  assert.equal(templateForSelection(templates, module, { templateKey: "page.default" })?.id, "other");
  const missing = templateForSelection(templates, { ...module, defaultTemplateKey: "page.default" }, { templateKey: "missing" });
  assert.equal(missing, undefined);
  assert.equal(selectedTemplateIdForPage(missing), null);
  assert.equal(selectedTemplateIdForPage(templateForSelection(templates, module, { templateKey: "page.default" })), "other");
});

test("a failed page reload keeps the current page only for the same module", () => {
  assert.equal(failedPageLoadKeepsSelection("page-module", "page-module"), true);
  assert.equal(failedPageLoadKeepsSelection("page-module", "article-module"), false);
  assert.equal(failedPageLoadKeepsSelection(null, "page-module"), false);
  assert.equal(modulePageListChanging(true, "page-module", "article-module"), true);
  assert.equal(modulePageListChanging(true, "page-module", "page-module"), false);
  assert.equal(draftEditorPaused(true, "layout", false), true);
  assert.equal(draftEditorPaused(true, "module-switch", false), false);
  assert.equal(draftEditorPaused(true, null, true), true);
  assert.equal(draftEditorPaused(false, "layout", false), false);
  assert.deepEqual(editorDocumentChange("add-component", false), { close: true, sidebar: null });
  assert.deepEqual(editorDocumentChange("template-slots", false), { close: false, sidebar: "template-slots" });
  assert.deepEqual(editorDocumentChange("template-slots", true), { close: true, sidebar: null });
  assert.deepEqual(editorDocumentChange(null, true), { close: false, sidebar: null });
  assert.deepEqual(editorDocumentChange("layout", true), { close: false, sidebar: "layout" });
  assert.deepEqual(editorDocumentPanel({ sidebar: "add-component", templateChanged: false, sectionSelected: true, clearSection: false }), { close: false, sidebar: null });
  assert.deepEqual(editorDocumentPanel({ sidebar: "add-component", templateChanged: false, sectionSelected: true, clearSection: true }), { close: true, sidebar: null });
  assert.deepEqual(editorDocumentPanel({ sidebar: null, templateChanged: false, sectionSelected: true, clearSection: true }), { close: true, sidebar: null });
  assert.deepEqual(editorDocumentPanel({ sidebar: "layout", templateChanged: true, sectionSelected: false, clearSection: false }), { close: false, sidebar: "layout" });
  assert.equal(editorTemplateChanged("theme:page-template:page-a", "theme:page-template:page-b"), false);
  assert.equal(editorTemplateChanged("theme:page-template:page-a", "theme:article-template:page-a"), true);
  assert.equal(editorClearsPageSection("theme:page-template:page-a", "theme:page-template:page-b", "page"), true);
  assert.equal(editorClearsPageSection("theme:page-template:page-a", "theme:page-template:page-b", "layout"), false);
  assert.equal(editorClearsSection("theme:page-template:page-a", "theme:article-template:page-a", "template"), true);
  assert.equal(editorClearsSection("theme:page-template:page-a", "theme:page-template:page-b", "template"), false);
  assert.equal(editorClearsSection("theme:page-template:page-a", "other-theme:page-template:page-a", "layout"), true);
  assert.equal(editorClearsSection("theme:page-template:page-a", "theme:page-template:page-b", "layout"), false);
  assert.equal(editorClearsSection("theme:page-template:page-a", "", "layout"), false);
  assert.equal(moduleSwitchStartsLoad("page-module", "article-module"), true);
  assert.equal(moduleSwitchStartsLoad("page-module", "page-module"), false);
  assert.equal(moduleSwitchStartsLoad(null, "page-module"), true);
  assert.equal(moduleReselectLeavesError("page-module", "page-module", true), true);
  assert.equal(moduleReselectLeavesError("page-module", "article-module", true), false);
  assert.equal(moduleReselectLeavesError("page-module", "page-module", false), false);
});

test("a template focused while pages load stays selected", () => {
  assert.equal(templateIdAfterPageLoad({
    templateAtStart: "page",
    templateNow: "page",
    nextTemplateId: "landing",
    samePage: false,
  }), "landing");
  assert.equal(templateIdAfterPageLoad({
    templateAtStart: "page",
    templateNow: "error",
    nextTemplateId: "landing",
    samePage: false,
  }), "error");
  assert.equal(templateIdAfterPageLoad({
    templateAtStart: "page",
    templateNow: null,
    nextTemplateId: "landing",
    samePage: false,
  }), null);
  assert.equal(templateIdAfterPageLoad({
    templateAtStart: "landing",
    templateNow: "landing",
    nextTemplateId: "page",
    samePage: true,
  }), "landing");
  assert.equal(templateIdAfterPageLoad({
    templateAtStart: null,
    templateNow: null,
    nextTemplateId: "page",
    samePage: true,
  }), "page");
});

test("template directories use the longest catalog prefix", () => {
  const directories = ["article", "article.list", "page", "error"];
  assert.equal(templateDirectoryKey("article.list", directories), "article.list");
  assert.equal(templateDirectoryKey("article.list.landing", directories), "article.list");
  assert.equal(templateDirectoryKey("page.default", directories), "page");
  assert.equal(templateDirectoryKey("advertisement.default", directories), "advertisement");
});

test("a module save follows the default template only when no page is open", () => {
  const templates = [{ id: "page-row", key: "page" }, { id: "article-row", key: "article" }];
  assert.equal(selectedTemplateIdAfterModuleReplace({
    selectedPageId: "home",
    selectedTemplateKey: "page.default",
    nextDefaultTemplateKey: "article",
    templates,
  }), undefined);
  assert.equal(selectedTemplateIdAfterModuleReplace({
    selectedPageId: null,
    selectedTemplateKey: "error",
    nextDefaultTemplateKey: "page",
    templates,
  }), undefined);
  assert.equal(selectedTemplateIdAfterModuleReplace({
    selectedPageId: null,
    selectedTemplateKey: "article",
    nextDefaultTemplateKey: "page",
    templates,
  }), "page-row");
  assert.equal(selectedTemplateIdAfterModuleReplace({
    selectedPageId: null,
    nextDefaultTemplateKey: "missing",
    templates,
  }), undefined);
});

test("a missing error template is not reported as the page template", () => {
  assert.equal(navigationTemplateError({ template: false, previewError: true, page: true }), "Error template is missing.");
  assert.equal(navigationTemplateError({ template: false, previewError: false, page: true }), "This page's template is not installed.");
  assert.equal(navigationTemplateError({ template: false, previewError: false, page: false }), "The module template is not installed.");
  assert.equal(navigationTemplateError({ template: true, previewError: false, page: false }), "Theme is required");
});

test("the error template does not create a public page preview", () => {
  assert.equal(publicPreviewUnavailable({ templateKey: "error", pagePath: "/", siteId: "site", themeId: "theme" }), "The error template is previewed in the editor.");
  assert.equal(publicPreviewUnavailable({ moduleType: "model", templateKey: "error", siteId: "site", themeId: "theme" }), "The error template is previewed in the editor.");
  assert.equal(publicPreviewUnavailable({ moduleType: "model", siteId: "site", themeId: "theme" }), "Model modules do not use a page preview.");
  assert.equal(publicPreviewUnavailable({ moduleType: "page", templateKey: "page", pagePath: "/", siteId: "site", themeId: "theme" }), undefined);
  assert.equal(publicPreviewUnavailable({ moduleType: "page", templateKey: "page", siteId: "site", themeId: "theme" }), "Select a page before creating a preview.");
});

test("a derived template copies the open template draft", () => {
  const template = { id: "page-template", key: "page", contentJson: "{\"slots\":{}}" };
  const saved = { status: "ready", identity: "theme:page-template:page-1", templateJson: "{\"slots\":{\"page.top\":[]}}" };
  assert.equal(templateContentForCopy({ themeId: "theme", template, pageId: "page-1", draft: saved }), saved.templateJson);
  assert.equal(templateContentForCopy({
    themeId: "theme",
    template,
    pageId: "page-2",
    draft: saved,
  }), template.contentJson);
  assert.equal(templateContentForCopy({
    themeId: "theme",
    template,
    pageId: "page-1",
    draft: { ...saved, status: "loading" },
  }), template.contentJson);
  const withParagraph = {
    status: "ready",
    identity: saved.identity,
    templateJson: JSON.stringify({ slots: {}, __paragraph_0: "draft" }),
  };
  assert.equal(JSON.parse(templateContentForCopy({
    themeId: "theme",
    template,
    pageId: "page-1",
    draft: withParagraph,
  })).__paragraph_0, undefined);
});

test("changing a page template focuses that template", () => {
  const templates = [
    { id: "page", key: "page.default" },
    { id: "landing", key: "landing.default" },
  ];
  assert.equal(templateIdAfterPageTemplateChange({
    nextKey: "page.default",
    templates,
  }), undefined);
  assert.equal(templateIdAfterPageTemplateChange({
    previousKey: "page.default",
    nextKey: "page.default",
    templates,
  }), undefined);
  assert.equal(templateIdAfterPageTemplateChange({
    previousKey: "page.default",
    nextKey: "landing.default",
    templates,
  }), "landing");
  assert.equal(templateIdAfterPageTemplateChange({
    previousKey: "page.default",
    nextKey: "missing",
    templates,
  }), undefined);
});

test("saving a page keeps the open template while its draft is dirty", () => {
  const pending = (scopes: Partial<Record<"layout" | "template" | "page", string>>) => () => scopes;
  assert.equal(templateSwitchKeepsDraft({
    selectedTemplateId: "page",
    nextTemplateId: "landing",
    draft: { status: "ready", pending: pending({ template: "{}" }) },
  }), true);
  assert.equal(templateSwitchKeepsDraft({
    selectedTemplateId: "page",
    nextTemplateId: "page",
    draft: { status: "ready", pending: pending({ template: "{}" }) },
  }), false);
  assert.equal(templateSwitchKeepsDraft({
    selectedTemplateId: "page",
    nextTemplateId: "landing",
    draft: { status: "ready", pending: pending({}) },
  }), false);
});

test("the error template draft is not tied to the selected page", () => {
  assert.equal(editorDraftIdentity("theme", "error-id", "error", "page-1"), "theme:error-id:");
  assert.equal(editorDraftIdentity("theme", "page-template", "page.default", "page-1"), "theme:page-template:page-1");
});

test("the template picker groups by manifest seed and puts Default first", () => {
  const options = buildTemplateFamilyOptions([
    { key: "plan-a.page.k12kjf", name: "\u6625\u5b63\u6d3b\u52a8" },
    { key: "plan-a.page2", name: "Legacy" },
    { key: "plan-a.page", name: "Page / \u9ed8\u8ba4\u6a21\u7248" },
    { key: "plan-a.advertisement", name: "Advertisement" },
    { key: "error", name: "HTTP Error" },
  ], [
    { instanceKey: "plan-a.page", label: "Page" },
    { instanceKey: "plan-a.advertisement", label: "Advertisement" },
    { instanceKey: "error", label: "HTTP Error" },
  ]);
  assert.deepEqual(options.map((group) => [group.label, group.children?.map((option) => [option.value, option.label])]), [
    ["Page", [["plan-a.page", "Default"], ["plan-a.page.k12kjf", "\u6625\u5b63\u6d3b\u52a8"]]],
    ["Advertisement", [["plan-a.advertisement", "Default"]]],
  ]);
  assert.equal(options.every((group) => group.literal === true), true);
  assert.equal(options.every((group) => group.children?.every((option) => option.literal === true)), true);
});

test("the editor opens the home page of the page module", () => {
  const modules = [
    { id: "advertisement", key: "advertisement", name: "Advertisement", type: "page" as const, routePrefix: "", defaultTemplateKey: "advertisement" },
    { id: "article", key: "article", name: "Article", type: "page" as const, routePrefix: "/news", defaultTemplateKey: "article" },
    { id: "page", key: "page", name: "Page", type: "page" as const, routePrefix: "", defaultTemplateKey: "page" },
    { id: "tag", key: "tag", name: "Tag", type: "model" as const, routePrefix: "", defaultTemplateKey: null },
  ];
  assert.equal(resolveCurrentModule(modules, null)?.key, "page");
  assert.equal(resolveCurrentModule(modules, "article")?.key, "article");
  assert.equal(resolveCurrentModule(modules, "missing")?.key, "page");
  assert.equal(resolveCurrentModule([modules[3], modules[1]], null)?.key, "article");
  assert.equal(resolveCurrentModule([modules[0], modules[1]], null)?.key, "advertisement");

  const pages = [
    { id: "about", pageId: "about-page", title: "About", path: "/about", remark: null, templateKey: "page" },
    { id: "home", pageId: "home-page", title: "Home", path: "/", remark: null, templateKey: "page" },
  ];
  assert.equal(resolveCurrentPage(pages, null)?.path, "/");
  assert.equal(resolveCurrentPage(pages, "about")?.path, "/about");
  assert.equal(resolveCurrentPage(pages, "missing")?.path, "/");
  assert.equal(resolveCurrentPage([pages[0]], null)?.path, "/about");
});

test("reloading pages keeps the error preview on the error template", () => {
  const templates = [
    { id: "page", key: "page" },
    { id: "error", key: "error" },
  ] as TemplateInstance[];
  const module = { id: "module", key: "page", name: "Page", type: "page" as const, defaultTemplateKey: "page" };
  const page = { templateKey: "page" };
  assert.equal(templateAfterPageLoad(templates, module, page, "error")?.id, "error");
  assert.equal(templateAfterPageLoad(templates, module, page, null)?.id, "page");
  assert.equal(templateAfterPageLoad(templates, { ...module, type: "model", defaultTemplateKey: null }, undefined, null), undefined);
});
