import type { AnalyticsSettings, ErrorPayload, PagePayload, PublicCacheMode, PublicLocale, PublicModuleIndex, PublicPayload, PublicRefs, PublicRoute, SitemapDocument } from "../../../theme/payload.ts";
import { themeDocument, templateDocument } from "../../../theme/adapt.ts";
import { readHiddens } from "../../../theme/hiddens.ts";
import { asRecord, localeOg, readString } from "../../../theme/refs.ts";

export {
  mockAnalytics,
  mockAsset,
  mockCache,
  mockConsent,
  mockDocument,
  mockDomain,
  mockEntry,
  mockInjection,
  mockLink,
  mockLocale,
  mockModule,
  mockPageDocument,
  mockRefEntry,
  mockReference,
  mockRefs,
  mockRoute,
  mockSection,
  mockSeo,
  mockSitemapUrl,
  mockSnippet,
  mockSite,
  mockTemplate,
} from "./data.ts";

type MockEnvelope = {
  locale?: string;
  localePrefixed?: boolean;
  siteId?: string;
  cache?: PublicCacheMode;
  path?: string;
};

export type MockSection = Readonly<{
  key: string;
  id?: string;
  setting?: Readonly<Record<string, unknown>>;
  settingBinds?: Readonly<Record<string, unknown>>;
  messages?: Readonly<Record<string, unknown>>;
}>;

type MockFields = Readonly<Record<string, unknown>>;

type MockModuleInput = Readonly<{
  id?: string;
  key?: string;
  name?: string;
  routePrefix?: string;
  fields?: MockFields;
}>;

export type MockPageInput = MockEnvelope & {
  path?: string;
  templateKey?: string;
  moduleKey?: string;
  routePrefix?: string;
  entryId?: string;
  pageId?: string;
  themeId?: string;
  slot?: string;
  theme?: unknown;
  layout?: unknown;
  template?: unknown;
  page?: unknown;
  sections?: readonly MockSection[];
  site?: Readonly<{
    id?: string;
    defaultLocale?: string;
    supportedLocales?: readonly string[];
    defaultCurrency?: string;
    publishedThemeId?: string;
    fields?: MockFields;
  }>;
  domain?: Readonly<{
    id?: string;
    host?: string;
    defaultLocale?: string;
    canonicalPolicy?: any;
  }>;
  module?: MockModuleInput;
  entry?: Readonly<{ id?: string; fields?: MockFields }>;
  parentModule?: MockModuleInput | null;
  parentEntry?: Readonly<{ id?: string; fields?: MockFields }> | null;
  modules?: readonly PublicModuleIndex[];
  childList?: PagePayload["childList"];
  slots?: Readonly<Record<string, readonly MockSection[]>>;
  route?: Partial<PublicRoute>;
  refs?: PublicRefs;
  consent?: unknown;
  analytics?: AnalyticsSettings;
  injections?: readonly unknown[];
  seo?: unknown;
};

export type ThemeMockTarget = Readonly<{
  key: string;
  contentPath: string;
  localePrefixed: boolean;
  locale: string;
  search: string;
}>;

export function themeMockTarget(pathname: string, prefixes: readonly string[] = []): ThemeMockTarget | undefined {
  const [before = "", query] = pathname.split("?");
  const search = query ? `?${query.split("#")[0]}` : "";
  const path = before.replace(/\/+$/, "") || "/";
  const lower = path.toLowerCase();
  const prefix = localePrefix(lower, prefixes);
  const content = (prefix ? path.slice(prefix.length + 1) : path).toLowerCase() || "/";
  if (content === "/") return { key: "index", contentPath: "/", localePrefixed: Boolean(prefix), locale: prefix, search };
  const segments = content.slice(1).split("/");
  if (!segments.every((segment) => /^[a-z0-9][a-z0-9.-]*$/.test(segment))) return undefined;
  return { key: content.slice(1), contentPath: content, localePrefixed: Boolean(prefix), locale: prefix, search };
}

export function themeMockKey(pathname: string, prefixes: readonly string[] = []) {
  return themeMockTarget(pathname, prefixes)?.key;
}

export function mockRedirect(location: string, status = 302, input: MockEnvelope = {}): PublicPayload {
  const context = mockContext(input, input.path || "/");
  return {
    ...context,
    kind: "redirect",
    status,
    route: { ...context.route, location },
  };
}

export function mockFile(input: MockEnvelope & {
  path: string;
  contentType: string;
  body?: string;
  read?: Readonly<{ address: string }>;
}): PublicPayload {
  const context = mockContext(input, input.path);
  return {
    ...context,
    kind: "file",
    status: 200,
    contentType: input.contentType,
    ...(input.body !== undefined ? { body: input.body } : {}),
    ...(input.read ? { read: input.read } : {}),
  };
}

export function mockRobots(body: string, input: MockEnvelope = {}): PublicPayload {
  return { ...mockContext(input, "/robots.txt"), kind: "robots", status: 200, body };
}

export function mockSitemap(document: SitemapDocument, input: MockEnvelope = {}): PublicPayload {
  return { ...mockContext(input, "/sitemap.xml"), kind: "sitemap", status: 200, document };
}

export function mockManifest(input: MockEnvelope & {
  path: string;
  contentType: string;
  document: unknown;
  site?: Readonly<{ id?: string; fields?: Readonly<Record<string, unknown>> }>;
}): PublicPayload {
  const context = mockContext(input, input.path);
  return {
    ...context,
    kind: "manifest",
    status: 200,
    contentType: input.contentType,
    document: input.document,
    site: {
      ...context.site,
      ...(input.site?.id ? { id: input.site.id } : {}),
      fields: input.site?.fields ?? context.site.fields ?? {},
    },
  };
}

export function mockError(status = 404, reason = "mock", input: MockEnvelope & {
  analytics?: AnalyticsSettings;
  consentVersion?: number;
} = {}): ErrorPayload {
  if (!input.locale && !input.siteId) return { kind: "error", status, reason, cache: { mode: input.cache ?? "skip", tags: [] } };
  const context = mockContext(input, input.path || "/");
  return {
    ...context,
    kind: "error",
    status,
    reason,
    analytics: input.analytics ?? { enabled: false, consent: "required" },
    consent: { version: input.consentVersion ?? 1 },
    consentVisit: mockConsentVisit,
  };
}

export function mockPage(input: MockPageInput = {}): PagePayload {
  const locale = fillLocale(input.locale ?? "zh", input.localePrefixed === true);
  const path = input.route?.path || input.path || "/";
  const origin = (input.route?.baseUrl || "http://localhost").replace(/\/$/, "");
  const site = input.site;
  const domain = input.domain;
  const templateKey = input.templateKey || readString(asRecord(input.template)?.key) || readString(asRecord(input.page)?.templateKey);
  const supportedLocales = site?.supportedLocales?.map((item) => item.trim()).filter(Boolean);
  return {
    kind: "page",
    status: 200,
    site: {
      id: site?.id || input.siteId || "mock-site",
      defaultLocale: site?.defaultLocale || locale.code,
      supportedLocales: supportedLocales?.length ? supportedLocales : [locale.code],
      defaultCurrency: site?.defaultCurrency || "cny",
      publishedThemeId: site?.publishedThemeId || input.themeId || "mock-theme",
      fields: site?.fields ?? {},
    },
    domain: {
      id: domain?.id || "mock-domain",
      host: domain?.host || "localhost",
      defaultLocale: domain?.defaultLocale || locale.code,
      canonicalPolicy: domain?.canonicalPolicy || "independent",
    },
    locale,
    route: {
      baseUrl: origin,
      path,
      url: input.route?.url ?? `${origin}${path}`,
      canonical: input.route?.canonical ?? `${origin}${path}`,
      query: input.route?.query ?? {},
      ...(input.route?.location !== undefined ? { location: input.route.location } : {}),
    },
    module: fillModule(input.module, { id: "mock-module", key: input.moduleKey, routePrefix: input.routePrefix }),
    entry: { id: input.entry?.id || input.entryId || "mock-entry", fields: input.entry?.fields ?? {} },
    modules: input.modules ?? [],
    childList: input.childList ?? null,
    parentModule: input.parentModule ? fillModule(input.parentModule, { id: input.parentModule.id ?? "" }) : null,
    parentEntry: input.parentEntry ? { id: input.parentEntry.id ?? "", fields: input.parentEntry.fields ?? {} } : null,
    page: mockPageDocument(input, templateKey, path),
    theme: themeDocument(input.theme ?? input.layout, input.themeId ?? "mock-theme", "setting"),
    template: templateDocument(input.template, templateKey, "setting"),
    refs: input.refs ?? {},
    consent: input.consent ?? null,
    consentVisit: mockConsentVisit,
    analytics: input.analytics ?? { enabled: false, consent: "required" },
    injections: input.injections ?? [],
    seo: input.seo ?? {},
    cache: { mode: input.cache ?? "skip", tags: [] },
  };
}

const mockConsentVisit = { mode: "opt-in", analytics: "required", prompt: true };

function fillModule(value: MockPageInput["module"], fallback: Readonly<{ id?: string; key?: string; routePrefix?: string }>) {
  return {
    id: value?.id || fallback.id || "",
    key: value?.key || fallback.key || "",
    name: value?.name ?? "",
    routePrefix: value?.routePrefix || fallback.routePrefix || "",
    fields: value?.fields ?? {},
  };
}

function mockPageDocument(input: MockPageInput, templateKey: string, path: string): PagePayload["page"] {
  const existing = asRecord(input.page) ?? {};
  const slots = contractSlots(existing.slots);
  for (const [name, items] of Object.entries(contractSlots(input.slots))) {
    if (slots[name] === undefined) slots[name] = items;
  }
  const sections = contractSections(input.sections);
  if (input.slot && sections.length > 0 && slots[input.slot] === undefined) slots[input.slot] = sections;
  const key = readString(existing.templateKey) || templateKey;
  const hiddens = readHiddens(existing);
  return {
    id: readString(existing.id) || input.pageId || "mock-page",
    routePath: readString(existing.routePath) || path,
    templateKey: key,
    instanceKey: readString(existing.instanceKey) || key,
    ...(Object.keys(slots).length ? { slots } : {}),
    ...(hiddens.length ? { hiddens } : {}),
  };
}

function contractSlots(value: unknown) {
  const slots = asRecord(value) ?? {};
  const next: Record<string, ReturnType<typeof contractSections>> = {};
  for (const [name, items] of Object.entries(slots)) {
    if (Array.isArray(items)) next[name] = contractSections(items);
  }
  return next;
}

function contractSections(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const key = readString(row.key);
    if (!key) return [];
    const id = readString(row.id);
    return [{
      ...(id ? { id } : {}),
      key,
      setting: asRecord(row.setting) ?? {},
      settingBinds: asRecord(row.settingBinds) ?? {},
      messages: asRecord(row.messages) ?? {},
    }];
  });
}

export function withMockLocale(payload: PublicPayload, target: ThemeMockTarget, origin?: string): PublicPayload {
  const prefixed = Boolean(target.localePrefixed && target.locale);
  if (!payload.route) return prefixed && payload.kind === "error" ? { ...payload, locale: fillLocale(target.locale, true) } : payload;
  const path = payload.kind === "page" && !prefixed ? payload.route.path : target.contentPath;
  return applyMockOrigin({
    ...payload,
    ...(prefixed ? { locale: fillLocale(target.locale, true) } : {}),
    route: visibleRoute(payload.route, target, path),
  }, origin);
}

function visibleRoute(route: PublicRoute, target: ThemeMockTarget, path: string): PublicRoute {
  const prefixed = Boolean(target.localePrefixed && target.locale);
  const origin = route.baseUrl || "http://localhost";
  const visible = prefixed ? `/${target.locale}${path === "/" ? "" : path}` : path;
  return { ...route, path, url: `${origin}${visible}`, canonical: `${origin}${visible}`, query: searchQuery(target.search) };
}

function applyMockOrigin<T extends PublicPayload>(payload: T, origin: string | undefined): T {
  if (!origin || !payload.route?.baseUrl) return payload;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return payload;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) return payload;
  const from = payload.route.baseUrl;
  const to = url.origin;
  if (!to || from === to) return payload;
  return {
    ...payload,
    ...(payload.domain ? { domain: { ...payload.domain, host: url.hostname } } : {}),
    route: {
      ...payload.route,
      baseUrl: to,
      url: replaceOrigin(payload.route.url, from, to),
      ...(payload.route.canonical ? { canonical: replaceOrigin(payload.route.canonical, from, to) } : {}),
    },
  };
}

function replaceOrigin(value: string, from: string, to: string) {
  if (value === from) return to;
  if (value.startsWith(`${from}/`)) return `${to}${value.slice(from.length)}`;
  return value;
}

function searchQuery(search: string) {
  const query: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)) {
    if (!Object.hasOwn(query, key)) query[key] = value;
  }
  return query;
}

function mockContext(input: MockEnvelope, path: string) {
  const locale = fillLocale(input.locale ?? "zh", input.localePrefixed === true);
  return {
    site: { id: input.siteId ?? "mock-site", fields: {} },
    domain: { id: "mock-domain", host: "localhost", defaultLocale: locale.code, canonicalPolicy: "independent" },
    locale,
    route: { baseUrl: "http://localhost", path, url: path ? `http://localhost${path}` : "http://localhost", query: {} },
    cache: { mode: input.cache ?? "skip" as const, tags: [] },
  };
}

function fillLocale(code: string, prefixed: boolean): PublicLocale {
  return { code, og: localeOg(code), prefixed };
}

function localePrefix(path: string, prefixes: readonly string[]) {
  const tokens = prefixes
    .map((item) => item.trim().toLowerCase())
    .filter((item) => /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(item))
    .sort((left, right) => right.length - left.length);
  return tokens.find((item) => path === `/${item}` || path.startsWith(`/${item}/`)) ?? "";
}
