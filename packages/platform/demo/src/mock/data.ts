import type { AnalyticsSettings, PublicCache, PublicCacheMode, PublicDocument, PublicDomain, PublicEntry, PublicLocale, PublicModule, PublicPageDocument, PublicRefs, PublicRoute, PublicSite, PublicTemplate } from "../../../theme/payload.ts";
import { localeOg } from "../../../theme/refs.ts";

const plainRefNames = ["survey"] as const;
const publicAssetBuckets = ["image", "file", "audio", "video", "link"] as const;

type Fields = Readonly<Record<string, unknown>>;

export function mockReference(reference: string, id: string, extra: Fields = {}) {
  return { reference, id, ...extra };
}

export function mockSite(fields: Fields = {}, extra: Omit<PublicSite, "id" | "fields"> & { id?: string } = {}): PublicSite {
  return {
    id: extra.id ?? "",
    ...(extra.defaultLocale ? { defaultLocale: extra.defaultLocale } : {}),
    ...(extra.supportedLocales ? { supportedLocales: extra.supportedLocales } : {}),
    ...(extra.defaultCurrency ? { defaultCurrency: extra.defaultCurrency } : {}),
    ...(extra.publishedThemeId ? { publishedThemeId: extra.publishedThemeId } : {}),
    fields,
  };
}

export function mockDomain(host = "localhost", extra: Omit<PublicDomain, "id" | "host"> & { id?: string } = {}): PublicDomain {
  return {
    id: extra.id ?? "",
    host,
    ...(extra.defaultLocale ? { defaultLocale: extra.defaultLocale } : {}),
    ...(extra.canonicalPolicy ? { canonicalPolicy: extra.canonicalPolicy } : {}),
  };
}

export function mockLocale(code: string, prefixed = false): PublicLocale {
  return { code, og: localeOg(code), prefixed };
}

export function mockRoute(path: string, extra: Omit<PublicRoute, "path" | "baseUrl" | "url" | "canonical"> & { baseUrl?: string; url?: string; canonical?: string; locale?: string; prefixed?: boolean } = {}): PublicRoute {
  const origin = (extra.baseUrl ?? "http://localhost").replace(/\/$/, "");
  const visible = extra.prefixed && extra.locale ? (path === "/" ? `/${extra.locale}` : `/${extra.locale}${path}`) : path;
  return {
    baseUrl: origin,
    path,
    url: extra.url ?? `${origin}${visible}`,
    canonical: extra.canonical ?? `${origin}${visible}`,
    query: extra.query ?? {},
    ...(extra.location !== undefined ? { location: extra.location } : {}),
  };
}

export function mockModule(key: string, extra: { id?: string; name?: string; routePrefix?: string; fields?: Fields } = {}): PublicModule {
  return {
    id: extra.id ?? "",
    key,
    name: extra.name ?? "",
    routePrefix: extra.routePrefix ?? "",
    fields: extra.fields ?? {},
  };
}

export function mockEntry(fields: Fields = {}, extra: { id?: string } = {}): PublicEntry {
  return { id: extra.id ?? "", fields };
}

export function mockRefEntry(moduleKey: string, id: string, fields: Fields = {}, path?: string) {
  return { id, moduleKey, ...(path ? { path } : {}), fields };
}

export function mockSection(key: string, setting: Fields = {}, extra: { id?: string; settingBinds?: Fields; messages?: Fields } = {}) {
  return {
    ...(extra.id ? { id: extra.id } : {}),
    key,
    setting,
    settingBinds: extra.settingBinds ?? {},
    messages: extra.messages ?? {},
  };
}

export function mockDocument(input: { id?: string; setting?: Fields; settingBinds?: Fields; messages?: Fields; slots?: PublicDocument["slots"]; hiddens?: readonly string[] } = {}): PublicDocument {
  const hiddens = hiddenNames(input.hiddens);
  return {
    id: input.id ?? "",
    setting: input.setting ?? {},
    settingBinds: input.settingBinds ?? {},
    messages: input.messages ?? {},
    slots: input.slots ?? {},
    ...(hiddens ? { hiddens } : {}),
  };
}

export function mockTemplate(key: string, input: { id?: string; instanceKey?: string; setting?: Fields; settingBinds?: Fields; messages?: Fields; slots?: PublicTemplate["slots"]; hiddens?: readonly string[] } = {}): PublicTemplate {
  return { ...mockDocument(input), key, instanceKey: input.instanceKey || key };
}

export function mockPageDocument(templateKey: string, slots?: PublicPageDocument["slots"], extra: { id?: string; routePath?: string; instanceKey?: string; hiddens?: readonly string[] } = {}): PublicPageDocument {
  const hiddens = hiddenNames(extra.hiddens);
  return {
    id: extra.id ?? "",
    routePath: extra.routePath ?? "/",
    templateKey,
    instanceKey: extra.instanceKey || templateKey,
    ...(slots && Object.keys(slots).length ? { slots } : {}),
    ...(hiddens ? { hiddens } : {}),
  };
}

function hiddenNames(value: readonly string[] | undefined) {
  const names = value?.filter((item) => item.length > 0);
  return names?.length ? names : undefined;
}

export function mockLink(id: string, href: string, extra: { title?: string; remark?: string | null } = {}) {
  return { id, title: extra.title ?? "", remark: extra.remark ?? null, href };
}


export function mockAsset(id: string, url: string, extra: { alt?: string; contentType?: string; width?: number; height?: number; deliveryUrl?: string } = {}) {
  return {
    id,
    alt: extra.alt ?? "",
    contentType: extra.contentType ?? "",
    ...(extra.width !== undefined ? { width: extra.width } : {}),
    ...(extra.height !== undefined ? { height: extra.height } : {}),
    url,
    delivery: { type: "file" as const, url: extra.deliveryUrl ?? url },
  };
}

type MockRefsInput = Partial<Record<typeof plainRefNames[number] | typeof publicAssetBuckets[number], readonly unknown[]>> & {
  module?: Readonly<Record<string, readonly unknown[]>>;
};

export function mockRefs(input: MockRefsInput = {}): PublicRefs {
  const lists: Record<string, readonly unknown[]> = {};
  for (const key of plainRefNames) {
    const list = input[key];
    if (Array.isArray(list) && list.length) lists[key] = list;
  }
  const asset: Record<string, readonly unknown[]> = {};
  for (const kind of publicAssetBuckets) {
    const list = input[kind];
    if (Array.isArray(list) && list.length) asset[kind] = list;
  }
  const modules = input.module
    ? Object.fromEntries(Object.entries(input.module).filter(([, items]) => items.length))
    : undefined;
  return {
    ...lists,
    ...(Object.keys(asset).length ? { asset } : {}),
    ...(modules && Object.keys(modules).length ? { module: modules } : {}),
  };
}

export function mockSeo(input: {
  title?: string;
  description?: string;
  canonical?: string;
  alternates?: readonly Readonly<{ hreflang: string; href: string }>[];
  robots?: Readonly<{ robots: readonly string[] }> | readonly string[];
  icons?: readonly Readonly<{ rel?: string; href: string; sizes?: string }>[];
  openGraph?: Fields;
  twitter?: Fields;
  jsonLd?: readonly unknown[];
} = {}) {
  return input;
}

export function mockCache(mode: PublicCacheMode = "skip", tags: readonly string[] = []): PublicCache {
  return { mode, tags };
}

export function mockAnalytics(enabled = false, consent: AnalyticsSettings["consent"] = "required"): AnalyticsSettings {
  return { enabled, consent };
}

export function mockConsent(input: {
  version?: number;
  maxAgeDays?: number;
  consentPolicy?: ReturnType<typeof mockReference> | null;
  cookiePolicy?: ReturnType<typeof mockReference> | null;
} = {}) {
  return {
    version: input.version ?? 1,
    ...(input.maxAgeDays !== undefined ? { maxAgeDays: input.maxAgeDays } : {}),
    consentPolicy: input.consentPolicy ?? null,
    cookiePolicy: input.cookiePolicy ?? null,
  };
}

export function mockSnippet(placement: any, code: string) {
  return { placement, code };
}

export function mockInjection(id: string, extra: {
  snippets?: readonly ReturnType<typeof mockSnippet>[];
  subscriptions?: readonly { code: string }[];
  requiredConsent?: readonly string[];
  sortOrder?: number;
} = {}) {
  return {
    id,
    snippets: extra.snippets ?? [],
    subscriptions: extra.subscriptions ?? [],
    requiredConsent: extra.requiredConsent ?? [],
    sortOrder: extra.sortOrder ?? 0,
  };
}



export function mockSitemapUrl(loc: string, extra: { lastmod?: string; alternates?: readonly Readonly<{ hreflang: string; href: string }>[] } = {}) {
  return {
    loc,
    ...(extra.lastmod ? { lastmod: extra.lastmod } : {}),
    alternates: extra.alternates ?? [],
  };
}
