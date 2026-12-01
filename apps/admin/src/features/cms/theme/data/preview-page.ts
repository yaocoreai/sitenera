import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { editorDraftIdentity } from "../editor/lifecycle.ts";
import { readDocumentJson } from "./document-json.ts";
import { msg } from "@admin/common/i18n";

export function readPagePreview(input: {
  pageContent?: string;
  pageId?: string;
  templateContent?: string;
  templateKey?: string;
  themeContent?: string;
}) {
  const errorPreview = input.templateKey === errorTemplateKey;
  if (!input.themeContent || !input.templateContent || !input.templateKey || (!errorPreview && input.pageId && !input.pageContent)) return undefined;
  try {
    const layout = readDocumentJson(input.themeContent);
    const template = readDocumentJson(input.templateContent);
    const page = input.pageContent ? readDocumentJson(input.pageContent) : undefined;
    const sectionCount = storedSectionCount(layout) + storedSectionCount(template) + storedSectionCount(page);
    return {
      empty: sectionCount === 0,
      layout,
      page,
      sectionCount,
      template,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : msg("Invalid preview content"), sectionCount: 0 };
  }
}

export function previewDraftSuppliesPage(input: {
  contentLocale?: string;
  draftPage?: string;
  draftPageId?: string;
  draftPageLocale?: string;
  draftStatus: string;
  pageId?: string;
}) {
  return input.draftStatus === "ready"
    && input.draftPage !== undefined
    && input.draftPageId !== undefined
    && input.draftPageId === input.pageId
    && (input.draftPageLocale ?? "") === (input.contentLocale ?? "");
}

export function previewDraftSources(input: {
  draftIdentity?: string;
  draftLayout?: string;
  contentLocale?: string;
  draftPage?: string;
  draftPageId?: string;
  draftPageLocale?: string;
  draftStatus: string;
  draftTemplate?: string;
  pageContent?: string;
  pageId?: string;
  templateContent?: string;
  templateId?: string | null;
  templateKey?: string;
  themeContent?: string;
  themeId?: string | null;
}) {
  const samePageLocale = (input.draftPageLocale ?? "") === (input.contentLocale ?? "");
  const aligned = input.draftStatus === "ready"
    && Boolean(input.themeId && input.templateId && input.templateKey)
    && input.draftIdentity === editorDraftIdentity(input.themeId ?? "", input.templateId ?? "", input.templateKey ?? "", input.pageId);
  if (aligned) {
    return {
      layout: input.draftLayout,
      template: input.draftTemplate,
      page: samePageLocale && input.draftPageId === input.pageId && input.draftPage !== undefined ? input.draftPage : input.pageContent,
    };
  }
  const [draftTheme = "", draftTemplateId = ""] = input.draftIdentity?.split(":") ?? [];
  const sameTheme = input.draftStatus === "ready" && Boolean(input.themeId) && draftTheme === input.themeId;
  const sameTemplate = sameTheme && Boolean(input.templateId) && draftTemplateId === input.templateId;
  const samePage = previewDraftSuppliesPage(input);
  return {
    layout: sameTheme ? input.draftLayout : input.themeContent,
    template: sameTemplate ? input.draftTemplate : input.templateContent,
    page: samePage ? input.draftPage : input.pageContent,
  };
}

export function previewStatus(input: {
  empty?: boolean;
  pageError?: string;
  pageId?: string;
  pageLoading: boolean;
  pagesError?: string;
  modulePageLoading?: boolean;
  pageRequired?: boolean;
  phase: string;
  previewError?: string;
  templateContent?: string;
  templateKey?: string;
  themeContent?: string;
  viewportError?: string;
  viewportOption?: unknown;
}) {
  const errorPreview = input.templateKey === errorTemplateKey;
  if (input.phase !== "ready") return { title: "Preview", description: msg("Loading the theme editor.") };
  if (input.modulePageLoading) return { title: "Preview", description: msg("Loading pages.") };
  if (!input.viewportOption) return { title: "Preview", description: input.viewportError || msg("Loading the preview viewport.") };
  if (!input.templateKey || !input.templateContent) {
    if (input.pageRequired === false && !input.templateKey) return { title: msg("No preview"), description: "Model modules do not use a page template." };
    return { title: msg("No preview"), description: msg("Select a template to preview the page.") };
  }
  if (!input.themeContent) return { title: msg("No preview"), description: msg("Theme content is missing.") };
  if (input.previewError) return { title: msg("No preview"), description: input.previewError };
  if (errorPreview) return undefined;
  if (input.pageRequired !== false && !input.pageId) {
    if (input.pagesError) return { title: "Pages unavailable", description: input.pagesError };
    return { title: msg("No preview"), description: msg("Select a page to preview.") };
  }
  if (input.pageError) return { title: msg("No preview"), description: input.pageError };
  if (input.pageLoading) return { title: "Preview", description: "Loading preview…" };
  if (input.empty) return { title: msg("No preview"), description: msg("Add a component to a slot to preview the page.") };
  return undefined;
}

const sectionCounts = new WeakMap<object, number>();

function storedSectionCount(document: unknown) {
  if (!document || typeof document !== "object" || Array.isArray(document)) return 0;
  const slots = (document as { slots?: unknown }).slots;
  if (!slots || typeof slots !== "object" || Array.isArray(slots)) return 0;
  const cached = sectionCounts.get(slots);
  if (cached !== undefined) return cached;
  let total = 0;
  for (const key in slots) {
    if (!Object.hasOwn(slots, key)) continue;
    const items = (slots as Record<string, unknown>)[key];
    if (Array.isArray(items)) total += items.length;
  }
  sectionCounts.set(slots, total);
  return total;
}
