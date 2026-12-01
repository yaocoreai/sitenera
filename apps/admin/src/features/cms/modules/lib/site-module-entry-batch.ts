import type { CmsRecordStatus } from "../../contract/record-status.ts";
import { sameSeoContent, seoRecipeContent } from "../../seo/lib/seo-form.ts";
import { msg } from "@admin/common/i18n";

export type EntryBatchPatch = Readonly<{
  parentEntryId?: string | null;
  templateKey?: string;
  remark?: string | null;
  status?: CmsRecordStatus;
  properties?: Readonly<Record<string, unknown>>;
  seo?: EntryBatchSeoPatch;
}>;

export type EntryBatchSeoImage = Readonly<{ id: string; reference?: string }>;

export type EntryBatchSeoLocalePatch = Readonly<{
  title?: string | null;
  description?: string | null;
  keywords?: string | null;
  image?: EntryBatchSeoImage | null;
  noindex?: boolean;
}>;

export type EntryBatchSeoPatch = Readonly<{
  includeInSitemap?: boolean;
  noindex?: boolean;
  content?: Readonly<Record<string, unknown>> | null;
  locales?: Readonly<Record<string, EntryBatchSeoLocalePatch>>;
}>;

export type BatchSeoFormLocale = Readonly<{
  locale: string;
  title: string;
  description: string;
  keywords: string;
  image: EntryBatchSeoImage | null;
  noindex: boolean;
}>;

export type BatchSeoForm = Readonly<{
  includeInSitemap: boolean;
  noindex: boolean;
  recipeText: string;
  locales: readonly BatchSeoFormLocale[];
}>;

export type BatchSeoChange = Readonly<{
  patch?: EntryBatchSeoPatch;
  recipeIssue?: string;
  localeIssues: readonly BatchSeoLocaleIssue[];
}>;

export type BatchSeoLocaleIssue = Readonly<{
  index: number;
  field: "title" | "description" | "keywords";
  message: string;
}>;

export type EntryBatchEntry = Readonly<{
  id: string;
  parentEntryId: string | null;
  status: CmsRecordStatus;
  revision: number;
  remark: string | null;
  page: Readonly<{
    routeKey: string;
    fullPath: string;
    templateKey: string;
    remark: string | null;
  }> | null;
}>;

export type EntryBatchUpdate = Readonly<{
  entryId: string;
  expectedRevision: number;
  remark?: string | null;
  parentEntryId?: string | null;
  status?: CmsRecordStatus;
  page?: Readonly<{
    routeKey: string;
    templateKey: string;
    remark?: string | null;
  }>;
}>;

export function changedBatchValues(
  before: Readonly<{
    parentEntryId?: string | null;
    templateKey?: string;
    remark?: string | null;
    status?: CmsRecordStatus;
    properties?: Readonly<Record<string, unknown>>;
  }>,
  after: Readonly<{
    parentEntryId?: string | null;
    templateKey?: string;
    remark?: string | null;
    status?: CmsRecordStatus;
    properties?: Readonly<Record<string, unknown>>;
  }>,
): EntryBatchPatch {
  const patch: {
    parentEntryId?: string | null;
    templateKey?: string;
    remark?: string | null;
    status?: CmsRecordStatus;
    properties?: Record<string, unknown>;
  } = {};
  if (before.parentEntryId !== undefined && after.parentEntryId !== undefined && before.parentEntryId !== after.parentEntryId) {
    patch.parentEntryId = after.parentEntryId;
  }
  if (before.templateKey !== undefined && after.templateKey !== undefined && before.templateKey !== after.templateKey) {
    patch.templateKey = after.templateKey;
  }
  if (before.remark !== undefined && after.remark !== undefined && before.remark !== after.remark) {
    patch.remark = after.remark;
  }
  if (before.status !== undefined && after.status !== undefined && before.status !== after.status) {
    patch.status = after.status;
  }
  const properties: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before.properties ?? {}), ...Object.keys(after.properties ?? {})])) {
    if (!sameValue(before.properties?.[key], after.properties?.[key])) properties[key] = after.properties?.[key];
  }
  if (Object.keys(properties).length) patch.properties = properties;
  return patch;
}

function sameValue(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function changedEntryFields(
  entry: EntryBatchEntry,
  next: Readonly<{
    parentEntryId?: string | null;
    templateKey?: string;
    remark?: string | null;
    status?: CmsRecordStatus;
  }>,
): Omit<EntryBatchPatch, "properties"> {
  const patch: {
    parentEntryId?: string | null;
    templateKey?: string;
    remark?: string | null;
    status?: CmsRecordStatus;
  } = {};
  if (next.parentEntryId !== undefined && (entry.parentEntryId ?? null) !== next.parentEntryId) {
    patch.parentEntryId = next.parentEntryId;
  }
  if (next.templateKey !== undefined && (entry.page?.templateKey ?? "") !== next.templateKey) {
    patch.templateKey = next.templateKey;
  }
  if (next.remark !== undefined && (entry.remark ?? null) !== next.remark) {
    patch.remark = next.remark;
  }
  if (next.status !== undefined && entry.status !== next.status) patch.status = next.status;
  return patch;
}

export function entryBatchUpdate(entry: EntryBatchEntry, patch: EntryBatchPatch): EntryBatchUpdate | undefined {
  const body: {
    entryId: string;
    expectedRevision: number;
    remark?: string | null;
    parentEntryId?: string | null;
    status?: CmsRecordStatus;
    page?: { routeKey: string; templateKey: string; remark?: string | null };
  } = { entryId: entry.id, expectedRevision: entry.revision };
  if (patch.parentEntryId !== undefined && (entry.parentEntryId ?? null) !== patch.parentEntryId) {
    body.parentEntryId = patch.parentEntryId;
  }
  if (patch.status !== undefined && entry.status !== patch.status) body.status = patch.status;
  const templateChanged = patch.templateKey !== undefined && entry.page?.templateKey !== patch.templateKey;
  const remarkChanged = patch.remark !== undefined && (entry.remark ?? null) !== patch.remark;
  if (remarkChanged) body.remark = patch.remark;
  if (templateChanged) {
    if (!entry.page) throw new Error(msg("This entry has no page."));
    body.page = {
      routeKey: entry.page.fullPath === "/" ? entry.page.routeKey.trim() || "/" : entry.page.routeKey,
      templateKey: patch.templateKey ?? entry.page.templateKey,
    };
  }
  return body.remark !== undefined || body.parentEntryId !== undefined || body.status !== undefined || body.page !== undefined ? body : undefined;
}

const localeTextLimits = {
  title: [512, msg("Use at most 512 characters")],
  description: [2000, msg("Use at most 2000 characters")],
  keywords: [500, msg("Use at most 500 characters")],
} as const;

export function changedBatchSeo(before: BatchSeoForm, after: BatchSeoForm): BatchSeoChange {
  const patch: {
    includeInSitemap?: boolean;
    noindex?: boolean;
    content?: Readonly<Record<string, unknown>> | null;
    locales?: Record<string, EntryBatchSeoLocalePatch>;
  } = {};
  const localeIssues: BatchSeoLocaleIssue[] = [];
  if (before.includeInSitemap !== after.includeInSitemap) patch.includeInSitemap = after.includeInSitemap;
  if (before.noindex !== after.noindex) patch.noindex = after.noindex;
  let recipeIssue: string | undefined;
  if (before.recipeText.trim() !== after.recipeText.trim()) {
    const next = readRecipe(after.recipeText);
    if (next.issue) recipeIssue = next.issue;
    else if (!sameSeoContent(readRecipe(before.recipeText).content, next.content)) patch.content = next.content;
  }
  const previousLocales = new Map(before.locales.map((item) => [item.locale, item]));
  const locales: Record<string, EntryBatchSeoLocalePatch> = {};
  after.locales.forEach((item, index) => {
    if (!item.locale) return;
    const previous = previousLocales.get(item.locale);
    const localePatch: {
      title?: string | null;
      description?: string | null;
      keywords?: string | null;
      image?: EntryBatchSeoImage | null;
      noindex?: boolean;
    } = {};
    for (const field of ["title", "description", "keywords"] as const) {
      const next = textOrNull(item[field]);
      if (next === textOrNull(previous?.[field] ?? "")) continue;
      const [limit, message] = localeTextLimits[field];
      if (next && next.length > limit) localeIssues.push({ index, field, message });
      else localePatch[field] = next;
    }
    if (imageKey(previous?.image) !== imageKey(item.image)) localePatch.image = item.image;
    if ((previous?.noindex ?? false) !== item.noindex) localePatch.noindex = item.noindex;
    if (Object.keys(localePatch).length) locales[item.locale] = localePatch;
  });
  if (Object.keys(locales).length) patch.locales = locales;
  const hasPatch = patch.includeInSitemap !== undefined || patch.noindex !== undefined || patch.content !== undefined || patch.locales !== undefined;
  return {
    ...(hasPatch ? { patch } : {}),
    ...(recipeIssue ? { recipeIssue } : {}),
    localeIssues,
  };
}

export type EntryBatchStoredPageSeo = Readonly<{
  includeInSitemap: boolean;
  noindex: boolean;
  content: Readonly<Record<string, unknown>> | null;
}>;

export type EntryBatchStoredLocaleSeo = Readonly<{
  title: string | null;
  description: string | null;
  keywords: string | null;
  image: EntryBatchSeoImage | null;
  noindex: boolean;
}>;

export function entryBatchPageSeo(current: EntryBatchStoredPageSeo, patch: EntryBatchSeoPatch) {
  if (patch.includeInSitemap === undefined && patch.noindex === undefined && patch.content === undefined) return undefined;
  const next = {
    includeInSitemap: patch.includeInSitemap ?? current.includeInSitemap,
    noindex: patch.noindex ?? current.noindex,
    content: patch.content !== undefined ? patch.content : current.content,
  };
  if (
    next.includeInSitemap === current.includeInSitemap
    && next.noindex === current.noindex
    && sameSeoContent(next.content, current.content)
  ) return undefined;
  return next;
}

export function entryBatchLocaleSeo(current: EntryBatchStoredLocaleSeo | undefined, patch: EntryBatchSeoLocalePatch) {
  const next = {
    title: patch.title !== undefined ? patch.title : current?.title ?? null,
    description: patch.description !== undefined ? patch.description : current?.description ?? null,
    keywords: patch.keywords !== undefined ? patch.keywords : current?.keywords ?? null,
    image: patch.image !== undefined ? patch.image : current?.image ?? null,
    noindex: patch.noindex !== undefined ? patch.noindex : current?.noindex ?? false,
  };
  if (!current) {
    if (!next.title && !next.description && !next.keywords && !next.image && !next.noindex) return undefined;
    return next;
  }
  if (
    next.title === current.title
    && next.description === current.description
    && next.keywords === current.keywords
    && next.noindex === current.noindex
    && imageKey(next.image) === imageKey(current.image)
  ) return undefined;
  return next;
}

function readRecipe(text: string): { content: Readonly<Record<string, unknown>> | null; issue?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { content: null };
  try {
    return { content: seoRecipeContent(trimmed) };
  } catch (error) {
    return {
      content: null,
      issue: error instanceof Error ? error.message : msg("Enter valid recipe JSON"),
    };
  }
}

function textOrNull(value: string) {
  const trimmed = value.trim();
  return trimmed || null;
}

function imageKey(image: EntryBatchSeoImage | null | undefined) {
  const id = image?.id.trim() ?? "";
  if (!id) return "";
  return `${id}\n${image?.reference?.trim() ?? ""}`;
}
