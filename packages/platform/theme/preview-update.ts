import type { PublicRefs } from "./payload.ts";
import { asRecord, plainPublicRefNames, publicAssetBuckets } from "./refs.ts";

const maxPreviewBody = 1_000_000;

export function previewPagePath(path: string | undefined) {
  const raw = path?.trim() ?? "";
  if (!raw || raw.startsWith("//") || raw.includes("?") || raw.includes("#") || raw.includes("\\") || raw.includes("..")) return "/";
  const rooted = raw.startsWith("/") ? raw : `/${raw}`;
  return rooted.length > 1 && rooted.endsWith("/") ? rooted.slice(0, -1) : rooted;
}

export type PreviewUpdate = Readonly<{
  revision: number;
  path?: string;
  layout?: unknown;
  template?: unknown;
  page?: unknown;
  templateKey?: string;
  activeSection?: string;
  section?: unknown;
}>;

export function previewErrorSource<T extends { kind?: unknown }>(result: T, errorPreview: boolean) {
  if (!errorPreview || result.kind === "error") return result;
  const record = result as T & {
    analytics?: unknown;
    cache?: unknown;
    consent?: unknown;
    consentVersion?: unknown;
    locale?: unknown;
    localePrefixed?: unknown;
    siteId?: unknown;
    template?: unknown;
    templateKey?: unknown;
  };
  return {
    kind: "error" as const,
    status: 404,
    reason: "no-page",
    cache: record.cache,
    siteId: record.siteId,
    locale: record.locale,
    localePrefixed: record.localePrefixed,
    analytics: record.analytics,
    consent: record.consent,
    consentVersion: record.consentVersion,
    preview: true,
    ...(record.template !== undefined ? { template: record.template } : {}),
    ...(record.templateKey !== undefined ? { templateKey: record.templateKey } : {}),
  };
}

type PreviewRefList = readonly unknown[] | undefined;
type PreviewRefBag = PublicRefs;

const assetKinds = publicAssetBuckets;

export function mergePreviewRefs<T extends { refs?: PreviewRefBag }>(payload: T, extra: PreviewRefBag | undefined): T {
  if (!extra) return payload;
  return { ...payload, refs: combineRefBags(payload.refs, extra) };
}

export function previewRefBag(value: unknown): PreviewRefBag | undefined {
  const record = asRecord(value);
  return record ? record as PreviewRefBag : undefined;
}

function combineRefBags(current: PreviewRefBag | undefined, extra: PreviewRefBag): PreviewRefBag {
  const lists: Partial<Record<(typeof plainPublicRefNames)[number], readonly unknown[]>> = {};
  for (const key of plainPublicRefNames) {
    const list = combineList(current?.[key], extra[key]);
    if (list.length) lists[key] = list;
  }
  const asset = combineAssetRefs(current?.asset, extra.asset);
  const module = combineModuleRefs(current?.module, extra.module);
  return {
    ...lists,
    ...(asset ? { asset } : {}),
    ...(module ? { module } : {}),
  };
}

function combineAssetRefs(current: PreviewRefBag["asset"], extra: PreviewRefBag["asset"]) {
  const asset: Record<string, readonly unknown[]> = {};
  for (const kind of assetKinds) {
    const list = combineList(current?.[kind], extra?.[kind]);
    if (list.length) asset[kind] = list;
  }
  return Object.keys(asset).length ? asset : undefined;
}

function combineModuleRefs(current: PreviewRefBag["module"], extra: PreviewRefBag["module"]) {
  const keys = new Set([...Object.keys(current ?? {}), ...Object.keys(extra ?? {})]);
  const modules: Record<string, readonly unknown[]> = {};
  for (const key of keys) {
    const list = combineList(current?.[key], extra?.[key]);
    if (list.length) modules[key] = list;
  }
  return Object.keys(modules).length ? modules : undefined;
}

function combineList(current: PreviewRefList, extra: PreviewRefList) {
  const byId = new Map<string, unknown>();
  for (const item of current ?? []) rememberRef(byId, item);
  for (const item of extra ?? []) rememberRef(byId, item);
  return [...byId.values()];
}

function rememberRef(byId: Map<string, unknown>, item: unknown) {
  const record = asRecord(item);
  const id = typeof record?.id === "string" ? record.id : "";
  if (id) byId.set(id, item);
}

export function applyPreviewDocuments<const T extends { kind?: unknown; page?: unknown }>(result: T, posted: PreviewUpdate | undefined): T {
  if (!posted) return result;
  if (result.kind === "error") {
    if (posted.template === undefined && !posted.templateKey && posted.layout === undefined) return result;
    return {
      ...result,
      ...(posted.layout !== undefined ? { layout: posted.layout } : {}),
      ...(posted.template !== undefined ? { template: posted.template } : {}),
      ...(posted.templateKey ? { templateKey: posted.templateKey } : {}),
    };
  }
  if (result.kind !== "page") return result;
  return {
    ...result,
    ...(posted.layout !== undefined ? { layout: posted.layout, theme: posted.layout } : {}),
    ...(posted.template !== undefined ? { template: posted.template } : {}),
    ...(posted.page !== undefined ? { page: posted.page } : {}),
    ...(posted.templateKey ? {
      templateKey: posted.templateKey,
      page: {
        ...(result.page && typeof result.page === "object" ? result.page : {}),
        ...(posted.page && typeof posted.page === "object" ? posted.page : {}),
        templateKey: posted.templateKey,
      },
    } : {}),
  };
}

export async function readPreviewUpdate(request: Request): Promise<PreviewUpdate | undefined> {
  if (request.method !== "POST") return undefined;
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxPreviewBody) return undefined;
  const type = request.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/json")) {
      const text = await request.text();
      if (text.length > maxPreviewBody) return undefined;
      return normalizePreviewUpdate(JSON.parse(text));
    }
    if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
      const raw = (await request.formData()).get("preview");
      if (typeof raw !== "string" || raw.length > maxPreviewBody) return undefined;
      return normalizePreviewUpdate(JSON.parse(raw));
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function normalizePreviewUpdate(body: unknown): PreviewUpdate | undefined {
  const record = asRecord(body);
  if (!record) return undefined;
  if (record.type === "cms.preview.update") return normalizeEditorMessage(record);
  return directUpdate(record);
}

function normalizeEditorMessage(record: Readonly<Record<string, unknown>>): PreviewUpdate | undefined {
  if (record.version !== 1 || !Number.isInteger(record.revision) || Number(record.revision) < 1) return undefined;
  const value = asRecord(record.value);
  if (!value) return undefined;
  const presentation = asRecord(record.presentation);
  const template = asRecord(value.template);
  const layout = asRecord(value.layout);
  const page = asRecord(value.page);
  const route = asRecord(value.route);
  const activeSection = typeof presentation?.activeSection === "string" ? presentation.activeSection : undefined;
  return {
    revision: Number(record.revision),
    ...(typeof route?.path === "string" ? { path: previewPagePath(route.path) } : {}),
    ...(layout ? { layout: asRecord(layout.contentJson) ?? layout } : {}),
    ...(template ? { template: asRecord(template.contentJson) ?? template } : {}),
    ...(page ? { page: asRecord(page.contentJson) ?? page } : {}),
    ...(typeof template?.templateKey === "string" ? { templateKey: template.templateKey } : {}),
    ...(activeSection ? { activeSection } : {}),
    ...(record.section !== undefined ? { section: record.section } : {}),
  };
}

function directUpdate(record: Readonly<Record<string, unknown>>): PreviewUpdate {
  const activeSection = typeof record.activeSection === "string" ? record.activeSection : undefined;
  return {
    revision: Number.isInteger(record.revision) && Number(record.revision) > 0 ? Number(record.revision) : 0,
    ...(typeof record.path === "string" ? { path: previewPagePath(record.path) } : {}),
    ...(record.layout !== undefined ? { layout: record.layout } : {}),
    ...(record.template !== undefined ? { template: record.template } : {}),
    ...(record.page !== undefined ? { page: record.page } : {}),
    ...(typeof record.templateKey === "string" ? { templateKey: record.templateKey } : {}),
    ...(activeSection ? { activeSection } : {}),
    ...(record.section !== undefined ? { section: record.section } : {}),
  };
}
