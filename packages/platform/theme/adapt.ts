import { cmsPageCacheTag } from "../http/cache-control.ts";
import type {
  AnalyticsSettings,
  ConsentVisit,
  PublicCache,
  PublicCacheMode,
  PublicDocument,
  PublicEntry,
  PublicLocale,
  PublicModule,
  PublicModuleIndex,
  PublicPageDocument,
  PublicPayload,
  PublicRefs,
  PublicRoute,
  PublicSite,
  PublicTemplate,
} from "./payload.ts";
import { errorTemplateKey } from "./error-template.ts";
import { readHiddens } from "./hiddens.ts";
import { isPreviewTicket } from "./preview-ticket.ts";
import { asRecord, localeOg, plainPublicRefNames, readString } from "./refs.ts";

const localeRoutings = ["path", "host"] as const;
const cacheModes = ["public", "no-store", "skip"] as const;
const consentVisitModes = ["opt-in", "opt-out", "open"] as const;
const consentRequirements = ["required", "exempt"] as const;

type PublicPayloadKind = PublicPayload["kind"];
type PayloadOf<Kind extends PublicPayloadKind> = Extract<PublicPayload, { kind: Kind }>;

type SharedDocument = ServiceEnvelope & { kind: "robots" | "sitemap" | "merchant" };
export type PublicPayloadInput = PublicPayload | (ServicePage & { kind: "page" }) | SharedDocument
  | Parameters<typeof adaptError>[0] | Parameters<typeof adaptRedirect>[0]
  | Parameters<typeof adaptFile>[0] | Parameters<typeof adaptManifest>[0];

export function adaptPublicPayload(payload: PublicPayloadInput, requestUrl?: URL): PublicPayload {
  const request = observe(requestUrl);
  if (payload.kind === "page") return adaptPage(payload, request);
  if (isContract(payload)) return payload;
  switch (payload.kind) {
    case "error": return adaptError(payload, request);
    case "redirect": return adaptRedirect(payload, request);
    case "manifest": return adaptManifest(payload, request);
    case "file": return adaptFile(payload, request);
    default: return adaptShared(payload, request);
  }
}

function adaptPage(payload: Extract<PublicPayloadInput, { kind: "page" }>, request?: ObservedRequest): PublicPayload {
  const record = payload as ServicePage;
  if (isContractPage(record)) {
    return {
      ...record,
      ...(request ? { route: { ...record.route, requestUrl: request.href } } : {}),
      childList: record.childList ?? null,
      modules: moduleIndex(record.modules),
      refs: refsOf(record.refs),
      cache: pageCacheOf(record.cache, record, readString(record.page?.id)),
    };
  }
  const fields = asRecord(record.fields) ?? {};
  const locale = localeOf(record);
  const path = readString(record.path) || "/";
  const templateKey = readString(record.templateKey);
  const parent = asRecord(record.parent);
  const siteId = readString(record.siteId);
  const themeId = readString(record.themeId);
  const defaultLocale = readString(record.defaultLocale).toLowerCase();
  const supportedLocales = Array.isArray(record.supportedLocales)
    ? record.supportedLocales.flatMap((item) => typeof item === "string" && item.trim() ? [item.trim().toLowerCase()] : [])
    : [];
  const domainLocale = readString(record.domainLocale).toLowerCase();
  const localeRouting = routingOf(record.localeRouting);
  const localeHosts = localeHostsOf(record.localeHosts);
  return {
    kind: "page",
    status: 200,
    site: {
      id: siteId,
      ...(defaultLocale ? { defaultLocale } : {}),
      ...(supportedLocales.length ? { supportedLocales } : {}),
      ...(localeRouting ? { localeRouting } : {}),
      ...(localeHosts.length ? { localeHosts } : {}),
      ...(readString(record.defaultCurrency) ? { defaultCurrency: readString(record.defaultCurrency).toUpperCase() } : {}),
      ...(themeId ? { publishedThemeId: themeId } : {}),
      fields: asRecord(fields.site) ?? {},
    },
    domain: { id: "", host: request?.host ?? "", ...(domainLocale ? { defaultLocale: domainLocale } : {}) },
    locale,
    route: routeFrom(path, locale, request),
    module: moduleOf(readString(record.moduleId), readString(record.moduleKey), readString(record.moduleName), readString(record.moduleRoutePrefix), asRecord(fields.module) ?? {}),
    entry: { id: readString(record.entryId), ...(readString(record.entryCreatedAt) ? { createdAt: readString(record.entryCreatedAt) } : {}), fields: asRecord(fields.entry) ?? {} },
    modules: moduleIndex(record.modules),
    childList: record.childList ?? null,
    parentModule: parent ? moduleOf(readString(parent.moduleId), readString(parent.moduleKey), readString(parent.moduleName), readString(parent.moduleRoutePrefix), asRecord(fields.parentModule) ?? {}) : null,
    parentEntry: parent && readString(parent.entryId) ? { id: readString(parent.entryId), fields: asRecord(fields.parentEntry) ?? {} } : null,
    ancestors: record.ancestors ?? [],
    page: pageDocument(record.page, readString(record.pageId), path, templateKey),
    theme: themeDocument(record.layout, themeId),
    template: templateDocument(record.template, templateKey),
    refs: refsOf(record.refs),
    seo: record.seo ?? null,
    ...(record.seoFields ? { seoFields: record.seoFields } : {}),
    ...(record.seoNoindex ? { seoNoindex: true as const } : {}),
    ...(record.seoNoindexLocales?.length ? { seoNoindexLocales: record.seoNoindexLocales } : {}),
    consent: record.consent ?? null,
    ...consentVisitOf(record.consentVisit),
    analytics: analyticsOf(record.analytics),
    injections: Array.isArray(record.injections) ? record.injections : [],
    cache: pageCacheOf(record.cache, record, readString(record.pageId)),
    ...(record.preview === true ? { preview: true as const, ...acceptedPreviewTicket(record) } : {}),
  };
}

function adaptError(payload: ServiceEnvelope & { kind: "error"; status: number; reason: string }, request?: ObservedRequest): PublicPayload {
  const localeCode = readString(payload.locale);
  const siteId = readString(payload.siteId);
  if (!siteId && !localeCode) return { kind: "error", status: payload.status, reason: payload.reason, cache: cacheOf(payload.cache, payload), ...(payload.consent === false ? { consent: false as const } : {}) };
  const locale = localeOf(payload);
  const host = request?.host ?? "";
  const fields = asRecord(payload.fields);
  const siteFields = asRecord(fields?.site) ?? {};
  const defaultLocale = readString(payload.defaultLocale).toLowerCase();
  const supportedLocales = Array.isArray(payload.supportedLocales)
    ? payload.supportedLocales.flatMap((item) => typeof item === "string" && item.trim() ? [item.trim().toLowerCase()] : [])
    : [];
  const domainLocale = readString(payload.domainLocale).toLowerCase();
  const localeRouting = routingOf(payload.localeRouting);
  const localeHosts = localeHostsOf(payload.localeHosts);
  const route = routeFrom(contentPath(payload, request, locale), locale, request);
  const templateKey = readString(payload.templateKey) || errorTemplateKey;
  const absentEntry = { id: "", fields: {} };
  const absentModule = { id: "", key: "", name: "", routePrefix: "", fields: {} };
  return {
    kind: "error",
    status: payload.status,
    reason: payload.reason,
    site: {
      id: siteId,
      ...(defaultLocale ? { defaultLocale } : {}),
      ...(supportedLocales.length ? { supportedLocales } : {}),
      ...(localeRouting ? { localeRouting } : {}),
      ...(localeHosts.length ? { localeHosts } : {}),
      ...(Object.keys(siteFields).length ? { fields: siteFields } : {}),
    },
    ...(host ? { domain: { id: "", host, ...(domainLocale ? { defaultLocale: domainLocale } : {}) } } : {}),
    locale,
    route,
    entry: absentEntry,
    module: absentModule,
    modules: [],
    page: { id: "", routePath: route.path, templateKey, instanceKey: templateKey },
    parentModule: null,
    parentEntry: null,
    ...(payload.analytics ? { analytics: analyticsOf(payload.analytics) } : {}),
    ...(payload.template ? { template: templateDocument(payload.template, templateKey) } : {}),
    ...(payload.theme || payload.layout ? { theme: themeDocument(payload.theme ?? payload.layout, readString(payload.themeId)) } : {}),
    refs: refsOf(payload.refs),
    injections: Array.isArray(payload.injections) ? payload.injections : [],
    consent: payload.consent === false ? false : asRecord(payload.consent) ?? consentOf(payload),
    ...consentVisitOf(payload.consentVisit),
    cache: cacheOf(payload.cache, payload),
    ...(payload.preview === true ? { preview: true as const, ...acceptedPreviewTicket(payload) } : {}),
  };
}

function acceptedPreviewTicket(record: { previewTicket?: unknown }) {
  return typeof record.previewTicket === "string" && isPreviewTicket(record.previewTicket)
    ? { previewTicket: record.previewTicket }
    : {};
}

function adaptRedirect(payload: ServiceEnvelope & { kind: "redirect"; status: number; location?: string }, request?: ObservedRequest): PublicPayload {
  const locale = knownLocale(payload);
  const siteId = readString(payload.siteId);
  const host = request?.host ?? "";
  return {
    kind: "redirect",
    status: payload.status,
    ...(siteId ? { site: { id: siteId } } : {}),
    ...(siteId && host ? { domain: { id: "", host } } : {}),
    ...(locale ? { locale } : {}),
    route: routeFrom(contentPath(payload, request, locale), locale, request, readString(payload.location)),
    cache: cacheOf(payload.cache, payload),
  };
}

function adaptFile(payload: ServiceEnvelope & { kind: "file"; status: 200; path?: string; contentType: string; body?: string; read?: { address: string } }, request?: ObservedRequest): PublicPayload {
  const locale = knownLocale(payload);
  const siteId = readString(payload.siteId);
  const host = request?.host ?? "";
  return {
    kind: "file",
    status: 200,
    contentType: payload.contentType,
    ...(payload.body !== undefined ? { body: payload.body } : {}),
    ...(payload.read ? { read: payload.read } : {}),
    ...(siteId ? { site: { id: siteId } } : {}),
    ...(siteId && host ? { domain: { id: "", host } } : {}),
    ...(locale ? { locale } : {}),
    route: routeFrom(contentPath(payload, request, locale), locale, request),
    cache: cacheOf(payload.cache, payload),
  };
}

function adaptManifest(payload: ServiceEnvelope & { kind: "manifest"; status: 200; path?: string; contentType: string; document: unknown; fields?: unknown; refs?: unknown }, request?: ObservedRequest): PublicPayload {
  const locale = localeOf(payload);
  const host = request?.host ?? "";
  return {
    kind: "manifest",
    status: 200,
    contentType: payload.contentType,
    document: payload.document,
    site: { id: readString(payload.siteId), fields: asRecord(payload.fields) ?? {} },
    ...(payload.refs ? { refs: refsOf(payload.refs) } : {}),
    ...(host ? { domain: { id: "", host } } : {}),
    locale,
    route: routeFrom(contentPath(payload, request, locale), locale, request),
    cache: cacheOf(payload.cache, payload),
  };
}

function adaptShared(payload: SharedDocument, request?: ObservedRequest): PublicPayload {
  const record = payload as ServiceEnvelope & { kind: "robots" | "sitemap" | "merchant"; body?: string; document?: unknown };
  const locale = knownLocale(record);
  const siteId = readString(record.siteId);
  const host = request?.host ?? "";
  const shared = {
    ...(siteId ? { site: { id: siteId } } : {}),
    ...(siteId && host ? { domain: { id: "", host } } : {}),
    ...(locale ? { locale } : {}),
    route: routeFrom(contentPath(record, request, locale), locale, request),
    cache: cacheOf(record.cache, record),
  };
  const sharedPayloads = {
    sitemap: () => ({ kind: "sitemap" as const, status: 200 as const, document: record.document as Extract<PublicPayload, { kind: "sitemap" }>["document"], ...(typeof record.body === "string" ? { body: record.body } : {}), ...shared }),
    merchant: () => ({ kind: "merchant" as const, status: 200 as const, document: record.document as Extract<PublicPayload, { kind: "merchant" }>["document"], ...shared }),
    robots: () => ({ kind: "robots" as const, status: 200 as const, body: readString(record.body), ...shared }),
  } satisfies Record<typeof record.kind, () => PublicPayload>;
  return sharedPayloads[record.kind]();
}

function isContract(payload: PublicPayloadInput): payload is PublicPayload {
  return Boolean(payload.cache && typeof payload.cache === "object" && "mode" in payload.cache);
}

function isContractPage(record: ServicePage): record is PayloadOf<"page"> {
  const theme = asRecord(record.theme);
  return Boolean(theme && Object.hasOwn(theme, "setting") && record.route && record.site && record.page && isContract(record as PublicPayload));
}

export function themeDocument(value: unknown, id: string, settingsKey: "settings" | "setting" = "settings"): PublicDocument {
  const record = asRecord(value) ?? {};
  return {
    id: readString(record.id) || id,
    setting: asRecord(record[settingsKey]) ?? {},
    settingBinds: asRecord(record.settingBinds) ?? {},
    messages: asRecord(record.messages) ?? {},
    slots: normalizeSlots(record.slots, settingsKey),
    ...hiddenNames(record),
  };
}

export function templateDocument(value: unknown, key: string, settingsKey: "settings" | "setting" = "settings"): PublicTemplate {
  const record = asRecord(value) ?? {};
  const templateKey = readString(record.key) || key;
  return {
    ...themeDocument(value, readString(record.id), settingsKey),
    key: templateKey,
    instanceKey: readString(record.instanceKey) || templateKey,
  };
}

function pageDocument(value: unknown, id: string, path: string, templateKey: string): PublicPageDocument {
  const record = asRecord(value) ?? {};
  const key = readString(record.templateKey) || templateKey;
  const slots = normalizeSlots(record.slots);
  return {
    id: readString(record.id) || id,
    routePath: readString(record.routePath) || path,
    templateKey: key,
    instanceKey: readString(record.instanceKey) || key,
    ...(Object.keys(slots).length ? { slots } : {}),
    ...hiddenNames(record),
  };
}

function hiddenNames(record: Record<string, unknown>) {
  const hiddens = readHiddens(record);
  return hiddens.length ? { hiddens } : {};
}

function normalizeSlots(value: unknown, settingsKey: "settings" | "setting" = "settings") {
  const slots = asRecord(value) ?? {};
  const next: Record<string, unknown[]> = {};
  for (const [name, items] of Object.entries(slots)) {
    if (!Array.isArray(items)) continue;
    next[name] = items.flatMap((item) => {
      const row = asRecord(item);
      if (!row) return [];
      const key = typeof row.key === "string" ? row.key : "";
      if (!key) return [];
      return [{
        ...(typeof row.id === "string" && row.id ? { id: row.id } : {}),
        key,
        setting: asRecord(row[settingsKey]) ?? {},
        settingBinds: asRecord(row.settingBinds) ?? {},
        messages: asRecord(row.messages) ?? {},
      }];
    });
  }
  return next;
}

function plainPublicLists(record: Readonly<Record<string, unknown>>): PublicRefs {
  const lists: Partial<Record<(typeof plainPublicRefNames)[number], readonly unknown[]>> = {};
  for (const key of plainPublicRefNames) {
    if (Array.isArray(record[key])) lists[key] = record[key];
  }
  return lists;
}

function refsOf(value: unknown): PublicRefs {
  const record = asRecord(value) ?? {};
  return {
    ...(Array.isArray(record.link) ? { link: record.link } : {}),
    ...plainPublicLists(record),
    ...(asRecord(record.asset) ? { asset: asRecord(record.asset) as PublicRefs["asset"] } : {}),
    ...(asRecord(record.module) ? { module: asRecord(record.module) as PublicRefs["module"] } : {}),
  };
}

function moduleOf(id: string, key: string, name: string, routePrefix: string, fields: Readonly<Record<string, unknown>>): PublicModule {
  return { id, key, name, routePrefix, fields };
}

function moduleIndex(value: unknown): PublicModuleIndex[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const id = readString(row.id);
    const key = readString(row.key);
    if (!id || !key) return [];
    return [{
      id,
      key,
      name: readString(row.name),
      routePrefix: readString(row.routePrefix),
      parentKey: readString(row.parentKey) || null,
      ...(row.listCreatedAt === "desc" || row.listCreatedAt === "asc" ? { listCreatedAt: row.listCreatedAt } : {}),
      ...(Array.isArray(row.categoryLists) ? { categoryLists: row.categoryLists.flatMap((value) => {
        const list = asRecord(value);
        const key = readString(list?.key);
        const field = readString(list?.field);
        return key && field ? [{ key, field }] : [];
      }) } : {}),
    }];
  });
}

type ObservedRequest = Readonly<{ origin: string; host: string; href: string; pathname: string; query: Readonly<Record<string, string>> }>;

function observe(url?: URL): ObservedRequest | undefined {
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined;
  const query: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (!Object.hasOwn(query, key)) query[key] = value;
  }
  return { origin: url.origin, host: url.hostname.toLowerCase().replace(/\.$/, ""), href: url.href, pathname: url.pathname || "/", query };
}

function knownLocale(record: ServiceEnvelope): PublicLocale | undefined {
  if (record.locale && typeof record.locale === "object") return localeOf(record);
  if (!readString(record.locale)) return undefined;
  return localeOf(record);
}

function contentPath(record: ServiceEnvelope, request: ObservedRequest | undefined, locale: PublicLocale | undefined) {
  const given = readString(record.path);
  if (given) return given;
  const pathname = request?.pathname || "/";
  const code = locale?.prefixed ? locale.code : "";
  const prefix = code ? `/${code}` : "";
  if (prefix && pathname.toLowerCase() === prefix) return "/";
  if (prefix && pathname.toLowerCase().startsWith(`${prefix}/`)) return pathname.slice(prefix.length) || "/";
  return pathname;
}

function routeFrom(path: string, locale: PublicLocale | undefined, request?: ObservedRequest, location?: string): PublicRoute {
  const content = path || "/";
  const code = locale?.prefixed ? locale.code : "";
  const current = code ? (content === "/" ? `/${code}` : `/${code}${content.startsWith("/") ? content : `/${content}`}`) : content;
  const requestPath = request?.pathname || content;
  const origin = request?.origin ?? "";
  return {
    baseUrl: origin,
    path: content,
    url: origin ? `${origin}${requestPath.startsWith("/") ? requestPath : `/${requestPath}`}` : "",
    ...(request ? { requestUrl: request.href } : {}),
    ...(origin ? { canonical: `${origin}${current.startsWith("/") ? current : `/${current}`}` } : {}),
    query: request?.query ?? {},
    ...(location !== undefined ? { location } : {}),
  };
}

function routingOf(value: unknown) {
  return typeof value === "string" && (localeRoutings as readonly string[]).includes(value) ? value : undefined;
}

function localeHostsOf(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const record = asRecord(item);
    const locale = readString(record?.locale).toLowerCase();
    const host = readString(record?.host).toLowerCase();
    return locale && host ? [{ locale, host }] : [];
  });
}

function localeOf(record: ServiceEnvelope): PublicLocale {
  if (record.locale && typeof record.locale === "object") {
    const locale = record.locale as PublicLocale;
    return { code: readString(locale.code), og: readString(locale.og) || localeOg(readString(locale.code)), prefixed: locale.prefixed === true };
  }
  const code = readString(record.locale);
  return { code, og: localeOg(code), prefixed: record.localePrefixed === true };
}

function pageCacheOf(cache: unknown, record: { siteId?: unknown; locale?: unknown; site?: { id?: unknown } }, pageId: string): PublicCache {
  const adapted = cacheOf(cache, record);
  const siteId = readString(record.siteId ?? record.site?.id);
  if (!siteId || !pageId) return adapted;
  return { ...adapted, tags: [...new Set([...adapted.tags, cmsPageCacheTag(siteId, pageId)])] };
}

function cacheOf(cache: unknown, record?: { siteId?: unknown; locale?: unknown }): PublicCache {
  if (cache && typeof cache === "object" && "mode" in cache) {
    const mode = (cache as { mode?: unknown }).mode;
    const tags = (cache as { tags?: unknown }).tags;
    return { mode: cacheMode(mode), tags: Array.isArray(tags) ? tags.filter((tag) => typeof tag === "string") : [] };
  }
  const siteId = readString(record?.siteId);
  const locale = readString(record?.locale && typeof record.locale === "object" ? (record.locale as { code?: unknown }).code : record?.locale);
  return { mode: cacheMode(cache), tags: siteId ? [`cms:site:${siteId}`, ...(locale ? [`cms:site:${siteId}:locale:${locale}`] : [])] : [] };
}

function cacheMode(value: unknown): PublicCacheMode {
  return typeof value === "string" && (cacheModes as readonly string[]).includes(value) ? value : "skip";
}

function consentVisitOf(value: unknown): { consentVisit?: ConsentVisit } {
  const record = asRecord(value);
  const mode = record?.mode;
  const analytics = record?.analytics;
  if (typeof mode === "string" && (consentVisitModes as readonly string[]).includes(mode) && typeof analytics === "string" && (consentRequirements as readonly string[]).includes(analytics)) {
    const unselected = Array.isArray(record?.unselected)
      ? record.unselected.filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];
    return { consentVisit: { mode, analytics, prompt: record?.prompt === true, ...(unselected.length ? { unselected } : {}) } };
  }
  return {};
}

function analyticsOf(value: unknown): AnalyticsSettings {
  const record = asRecord(value);
  return { enabled: record?.enabled === true, consent: record?.consent === "exempt" ? "exempt" : "required" };
}

function consentOf(payload: ServiceEnvelope & { consentVersion?: unknown; consent?: unknown }) {
  const consent = asRecord(payload.consent);
  if (consent && typeof consent.version === "number") return { version: consent.version };
  const version = Number(payload.consentVersion);
  return { version: Number.isInteger(version) && version > 0 ? version : 0 };
}

type ServiceEnvelope = {
  kind: string;
  cache?: unknown;
  translationComplete?: boolean;
  siteId?: unknown;
  locale?: unknown;
  localePrefixed?: unknown;
  status?: unknown;
  reason?: unknown;
  location?: unknown;
  path?: unknown;
  contentType?: string;
  body?: string;
  read?: { address: string };
  document?: unknown;
  fields?: unknown;
  analytics?: unknown;
  consent?: unknown;
  consentVisit?: unknown;
  consentVersion?: unknown;
  preview?: unknown;
  previewTicket?: unknown;
  template?: unknown;
  templateKey?: unknown;
  theme?: unknown;
  themeId?: unknown;
  layout?: unknown;
  refs?: unknown;
  injections?: unknown;
  defaultLocale?: unknown;
  defaultCurrency?: unknown;
  supportedLocales?: unknown;
  localeRouting?: unknown;
  localeHosts?: unknown;
  domainLocale?: unknown;
  route?: PublicRoute;
  site?: PublicSite;
};

type ServicePage = ServiceEnvelope & {
  templateKey?: unknown;
  themeId?: unknown;
  moduleId?: unknown;
  moduleKey?: unknown;
  moduleName?: unknown;
  moduleRoutePrefix?: unknown;
  modules?: unknown;
  childList?: PayloadOf<"page">["childList"];
  ancestors?: PayloadOf<"page">["ancestors"];
  entryId?: unknown;
  entryCreatedAt?: unknown;
  pageId?: unknown;
  layout?: unknown;
  template?: unknown;
  page?: unknown;
  theme?: unknown;
  refs?: unknown;
  injections?: unknown;
  seo?: unknown;
  seoFields?: Readonly<Record<string, unknown>>;
  seoNoindex?: boolean;
  seoNoindexLocales?: readonly string[];
  parent?: unknown;
  defaultLocale?: unknown;
  supportedLocales?: unknown;
  domainLocale?: unknown;
  lists?: unknown;
};
