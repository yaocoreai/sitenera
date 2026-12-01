import type { ThemeDocumentScope } from "../../contract/theme-scope.ts";
import { cmsModuleKindEntryPage, cmsModuleKindHasPages, type CmsModuleKind } from "../../contract/module-kind.ts";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { omitParagraphContentJson } from "../../contract/setting-content.ts";
import { templateGroupKeyForInstance } from "@admin/features/cms/modules/lib/template-options.ts";
import type { EditorModule, EditorPage, TemplateInstance } from "../data/template-instances";
import { msg } from "@admin/common/i18n";

export type EditorPhase = "init" | "ready" | "failed";

export function moduleButtonLabel(module: Pick<EditorModule, "key" | "name"> | undefined) {
  return module?.name || module?.key;
}

export function resolveCurrentModule(modules: readonly EditorModule[], moduleKey: string | null) {
  return modules.find((item) => item.key === moduleKey)
    ?? modules.find((item) => cmsModuleKindHasPages(item.type) && item.key === "page")
    ?? modules.find((item) => cmsModuleKindHasPages(item.type) && item.routePrefix === "")
    ?? modules.find((item) => cmsModuleKindHasPages(item.type))
    ?? modules[0];
}

export function templateDirectoryKey(instanceKey: string, directories: readonly string[]) {
  return templateGroupKeyForInstance(instanceKey, directories);
}

export function installedSeedTemplateKey(input: {
  currentDirectory: string;
  nextDirectory: string;
  seedInstanceKey?: string;
  installedKeys: readonly string[];
}) {
  if (input.nextDirectory === input.currentDirectory) return undefined;
  if (!input.nextDirectory) throw new Error(msg("Choose a template directory"));
  if (!input.seedInstanceKey) throw new Error(msg("Template seed is missing"));
  if (!input.installedKeys.includes(input.seedInstanceKey)) throw new Error(msg("Template seed is not installed"));
  return input.seedInstanceKey;
}

export function templateForSelection(
  templates: readonly TemplateInstance[],
  module: EditorModule | undefined,
  page: Pick<EditorPage, "templateKey"> | undefined,
) {
  if (page) return templates.find((item) => item.key === page.templateKey);
  return templates.find((item) => item.key === module?.defaultTemplateKey);
}

export function selectedTemplateIdForPage(template: { id: string } | undefined) {
  return template?.id ?? null;
}

export function modulePageListChanging(pagesLoading: boolean, pagesOwnerId: string | null, selectedModuleId: string | null) {
  return pagesLoading && pagesOwnerId !== selectedModuleId;
}

export function moduleSwitchStartsLoad(currentModuleId: string | null, nextModuleId: string) {
  return currentModuleId !== nextModuleId;
}

export function moduleReselectLeavesError(currentModuleId: string | null, nextModuleId: string, errorTemplateSelected: boolean) {
  return errorTemplateSelected && currentModuleId === nextModuleId;
}

export function draftEditorPaused(pageListChanging: boolean, sidebar: string | null, sectionSelected: boolean) {
  if (!pageListChanging) return false;
  return sidebar === "layout" || sidebar === "template" || sidebar === "publish" || sidebar === "add-component" || (sidebar === null && sectionSelected);
}

export function editorDocumentChange<Sidebar extends string>(sidebar: Sidebar | null, templateChanged: boolean) {
  const close = sidebar === "add-component" || (sidebar === "template-slots" && templateChanged);
  return { close, sidebar: close ? null : sidebar };
}

export function editorDocumentPanel<Sidebar extends string>(input: {
  sidebar: Sidebar | null;
  templateChanged: boolean;
  sectionSelected: boolean;
  clearSection: boolean;
}) {
  const panel = editorDocumentChange(input.sidebar, input.templateChanged);
  const close = panel.close ? !input.sectionSelected || input.clearSection : input.clearSection && input.sidebar === null;
  return { sidebar: panel.sidebar, close };
}

export function editorClearsPageSection(previousKey: string, nextKey: string, scope: ThemeDocumentScope | undefined) {
  if (scope !== "page") return false;
  return identityPage(previousKey) !== identityPage(nextKey);
}

const sectionClears = {
  page: (previousKey: string, nextKey: string) => editorClearsPageSection(previousKey, nextKey, "page"),
  template: (previousKey: string, nextKey: string) => editorTemplateChanged(previousKey, nextKey),
  layout: (previousKey: string, nextKey: string) => {
    const previous = identityParts(previousKey);
    const next = identityParts(nextKey);
    return previous.themeId !== "" && next.themeId !== "" && previous.themeId !== next.themeId;
  },
} satisfies Record<ThemeDocumentScope, (previousKey: string, nextKey: string) => boolean>;

export function editorClearsSection(previousKey: string, nextKey: string, scope: ThemeDocumentScope | undefined) {
  if (scope !== "layout" && scope !== "template" && scope !== "page") return false;
  return sectionClears[scope](previousKey, nextKey);
}

export function editorTemplateChanged(previousKey: string, nextKey: string) {
  const previous = identityParts(previousKey);
  const next = identityParts(nextKey);
  return previous.themeId !== next.themeId || previous.templateId !== next.templateId;
}

function identityParts(identity: string) {
  const [themeId = "", templateId = ""] = identity.split(":");
  return { themeId, templateId };
}

function identityHead(identity: string | undefined) {
  return identityParts(identity ?? "");
}

function identityPage(identity: string) {
  return identity.split(":").slice(2).join(":");
}

export function failedPageLoadKeepsSelection(ownerModuleId: string | null, requestedModuleId: string) {
  return ownerModuleId === requestedModuleId;
}

export function templateIdAfterPageLoad(input: {
  templateAtStart: string | null;
  templateNow: string | null;
  nextTemplateId: string | null;
  samePage: boolean;
}) {
  if (input.templateNow !== input.templateAtStart) return input.templateNow;
  if (input.samePage && input.templateNow) return input.templateNow;
  return input.nextTemplateId;
}

export function selectedTemplateIdAfterModuleReplace(input: {
  selectedPageId: string | null;
  selectedTemplateKey?: string;
  nextDefaultTemplateKey: string | null;
  templates: readonly { id: string; key: string }[];
}) {
  if (input.selectedPageId || input.selectedTemplateKey === errorTemplateKey || !input.nextDefaultTemplateKey) return undefined;
  return input.templates.find((item) => item.key === input.nextDefaultTemplateKey)?.id;
}

export function navigationTemplateError(input: { template: boolean; previewError: boolean; page: boolean }) {
  if (input.template) return msg("Theme is required");
  if (input.previewError) return msg("Error template is missing.");
  if (input.page) return msg("This page's template is not installed.");
  return msg("The module template is not installed.");
}

export function draftLocaleMatches(draftLocale: string | undefined, sessionLocale: string | undefined) {
  return (draftLocale ?? "") === (sessionLocale ?? "");
}

export function draftPageMatches(draft: { pageId?: string; pageLocale?: string }, pageId: string | undefined, locale: string | undefined) {
  return draft.pageId === pageId && draftLocaleMatches(draft.pageLocale, locale);
}

export function savedPageRevisionApplies(state: { identity?: string; pageId?: string; pageLocale?: string }, identity: string, pageId: string, locale: string) {
  return state.identity === identity && draftPageMatches(state, pageId, locale);
}

export function localeSwitchWouldDropEdits(draftLocale: string | undefined, requestedLocale: string, pageJson: string | undefined, baselinePage: string | undefined, status: string) {
  return status === "ready" && pageJson !== undefined && pageJson !== baselinePage && (draftLocale ?? "") !== requestedLocale;
}

export function editorDraftIdentity(themeId: string, templateId: string, templateKey: string, pageId?: string) {
  return `${themeId}:${templateId}:${templateKey === errorTemplateKey ? "" : pageId ?? ""}`;
}

export function selectedEditorDraftIdentity(state: {
  phase: EditorPhase;
  theme?: { id: string };
  templates: readonly Pick<TemplateInstance, "id" | "key">[];
  selectedTemplateId: string | null;
  pages: readonly Pick<EditorPage, "id" | "pageId">[];
  selectedPageId: string | null;
}) {
  if (state.phase !== "ready" || !state.theme) return "";
  const template = state.templates.find((item) => item.id === state.selectedTemplateId);
  if (!template) return "";
  const page = state.pages.find((item) => item.id === state.selectedPageId);
  return editorDraftIdentity(state.theme.id, template.id, template.key, page?.pageId);
}

export function sectionEditorTarget(sessionTarget: string, draftTarget: string, previewOnly: boolean) {
  return sessionTarget && (previewOnly || draftTarget === sessionTarget) ? sessionTarget : "";
}

type DraftScope = ThemeDocumentScope;

export function retainedDraftDocuments(state: {
  status: "idle" | "ready";
  identity?: string;
  layoutJson: string;
  templateJson: string;
  pageJson?: string;
  pageId?: string;
  pageLocale?: string;
  baseline: Partial<Record<DraftScope, string>>;
}, input: {
  identity: string;
  layoutJson: string;
  templateJson: string;
  pageJson?: string;
  pageId?: string;
  pageLocale?: string;
}) {
  const ready = state.status === "ready";
  const pendingLayout = ready && state.layoutJson !== state.baseline.layout;
  const pendingTemplate = ready && state.templateJson !== state.baseline.template;
  const pendingPage = ready && state.pageJson !== undefined && state.pageJson !== state.baseline.page;
  const sameLocale = input.pageLocale === undefined || draftLocaleMatches(state.pageLocale, input.pageLocale);
  const current = identityHead(state.identity);
  const next = identityHead(input.identity);
  const sameTheme = ready && current.themeId !== "" && current.themeId === next.themeId;
  const sameTemplate = sameTheme && current.templateId !== "" && current.templateId === next.templateId;
  const samePage = sameTheme && state.pageId !== undefined && state.pageId === input.pageId;
  const keepLayout = sameTheme && pendingLayout;
  const keepTemplate = sameTemplate && pendingTemplate;
  const keepPage = input.pageJson !== undefined && samePage && pendingPage && sameLocale;
  const layoutJson = keepLayout ? state.layoutJson : input.layoutJson;
  const templateJson = keepTemplate ? state.templateJson : input.templateJson;
  const pageJson = input.pageJson === undefined ? undefined : keepPage ? state.pageJson : input.pageJson;
  return {
    layoutJson,
    templateJson,
    pageJson,
    baseline: {
      layout: keepLayout ? state.baseline.layout : layoutJson,
      template: keepTemplate ? state.baseline.template : templateJson,
      ...(pageJson === undefined ? {} : { page: keepPage ? state.baseline.page : pageJson }),
    },
  };
}

export function templateContentForCopy(input: {
  themeId: string;
  template: { id: string; key: string; contentJson: string };
  pageId?: string;
  draft: { status: string; identity?: string; templateJson: string };
}) {
  const identity = editorDraftIdentity(input.themeId, input.template.id, input.template.key, input.pageId);
  if (input.draft.status === "ready" && input.draft.identity === identity && input.draft.templateJson) return omitParagraphContentJson(input.draft.templateJson);
  return input.template.contentJson;
}

export function templateSwitchKeepsDraft(input: {
  selectedTemplateId: string | null;
  nextTemplateId?: string;
  draft: {
    status: string;
    pending: () => Partial<Record<ThemeDocumentScope, string>>;
  };
}) {
  if (!input.nextTemplateId || input.nextTemplateId === input.selectedTemplateId) return false;
  if (input.draft.status !== "ready") return false;
  const pending = input.draft.pending();
  return pending.layout !== undefined || pending.template !== undefined || pending.page !== undefined;
}

export function templateIdAfterPageTemplateChange(input: {
  previousKey?: string;
  nextKey: string;
  templates: readonly { id: string; key: string }[];
}) {
  if (input.previousKey === undefined || input.previousKey === input.nextKey) return undefined;
  return input.templates.find((item) => item.key === input.nextKey)?.id;
}

export function templateAfterPageLoad(
  templates: readonly TemplateInstance[],
  module: EditorModule | undefined,
  page: Pick<EditorPage, "templateKey"> | undefined,
  preview: string | null,
) {
  if (preview === "error") return templates.find((item) => item.key === errorTemplateKey);
  return templateForSelection(templates, module, page);
}

export function writeModuleLocation(module: Pick<EditorModule, "key"> | undefined, preview?: "error") {
  const url = new URL(window.location.href);
  if (module) url.searchParams.set("moduleKey", module.key);
  else url.searchParams.delete("moduleKey");
  url.searchParams.delete("templateKey");
  url.searchParams.delete("templateInstanceId");
  if (preview === "error") url.searchParams.set("preview", "error");
  else url.searchParams.delete("preview");
  window.history.replaceState(window.history.state, "", url);
}

export function resolveCurrentPage(pages: readonly EditorPage[], pageId: string | null) {
  return pages.find((item) => item.id === pageId)
    ?? pages.find((item) => item.path === "/")
    ?? pages[0];
}

export function publicPreviewUnavailable(input: {
  moduleType?: CmsModuleKind;
  templateKey?: string;
  pagePath?: string;
  siteId?: string;
  themeId?: string;
}) {
  if (input.templateKey === errorTemplateKey) return msg("The error template is previewed in the editor.");
  if (!input.siteId || !input.themeId) return msg("Site and theme are required.");
  if (input.moduleType && cmsModuleKindEntryPage(input.moduleType) === "forbidden") return msg("Model modules do not use a page preview.");
  if (!input.pagePath) return msg("Select a page before creating a preview.");
  return undefined;
}

export function writePageLocation(page: Pick<EditorPage, "id"> | undefined) {
  const url = new URL(window.location.href);
  if (page) url.searchParams.set("pageId", page.id);
  else url.searchParams.delete("pageId");
  url.searchParams.delete("pagePath");
  window.history.replaceState(window.history.state, "", url);
}
