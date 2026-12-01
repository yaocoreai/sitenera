import type { ConsentVisit, ErrorPayload, PagePayload, PublicRefs } from "./payload.ts";
import { themeManifest } from "@platform/theme/manifest-registry.ts";
import { consentPurposes, parseConsentCookie } from "./consent-cookie.ts";

export { consentChoiceCookieName, consentPurposes, type ConsentPurpose } from "./consent-cookie.ts";
export const plainPublicRefNames = ["survey"] as const;
export const publicAssetBuckets = ["image", "file", "audio", "video", "link"] as const;

export type LinkRecord = Readonly<{ id: string; title: string; remark: string | null; href: string }>;
export type AssetRecord = Readonly<{
  id: string;
  alt: string;
  title?: string;
  remark?: string | null;
  contentType: string;
  url: string;
  delivery?: Readonly<{ type: "file"; url: string }>;
  storage?: true;
  width?: number;
  height?: number;
  byteSize?: number;
  poster?: Readonly<{ url: string }>;
}>;
export type EntryRecord = Readonly<{
  id: string;
  moduleKey: string;
  fields: Readonly<Record<string, unknown>>;
  path?: string;
}>;

export function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Readonly<Record<string, unknown>>;
}

export function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function localeOg(code: string) {
  const text = code.trim().toLowerCase();
  const match = /^([a-z]{2})-([a-z]{2})$/.exec(text);
  if (match?.[1] && match[2]) return `${match[1]}_${match[2].toUpperCase()}`;
  return /^[a-z]{2}$/.test(text) ? text : "";
}

export function assetUrl(asset: AssetRecord | undefined) {
  if (!asset) return "";
  return asset.delivery?.url || asset.url || "";
}

export function records(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = asRecord(item);
    return row ? [row] : [];
  });
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const maxDateFormatters = 32;
const referenceIndexes = new WeakMap<readonly unknown[], Map<string, unknown>>();

export function displayDate(value: unknown, locale?: string) {
  const text = readString(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(text)) return text;
  const time = Date.parse(text);
  if (!Number.isFinite(time)) return text;
  try {
    const language = locale || "und";
    const withTime = text.includes("T");
    const key = (withTime ? "time:" : "date:") + language;
    let formatter = dateFormatters.get(key);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(language, { dateStyle: "medium", ...(withTime ? { timeStyle: "short" } : { timeZone: "UTC" }) });
      if (dateFormatters.size >= maxDateFormatters) dateFormatters.delete(dateFormatters.keys().next().value!);
      dateFormatters.set(key, formatter);
    }
    return formatter.format(time);
  } catch {
    return text;
  }
}

export function referenceId(value: unknown, reference?: string): string {
  const record = asRecord(value);
  if (!record || typeof record.id !== "string") return "";
  if (reference && record.reference !== reference) return "";
  return record.id;
}
export function moduleReferenceIds(value: unknown, moduleKey: string): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.map(item => referenceId(item, `module.${moduleKey}`)).filter(Boolean);
  return [...new Set(ids)];
}



function siteTitleKey() {
  return themeManifest().site.properties?.find((property) => property.summary === "title")?.key;
}


const siteOrigin = "https://local.cms.invalid";

export function sameSitePath(href: string) {
  if (!href.startsWith("/") || href.startsWith("//")) return false;
  const next = href[1];
  if (next !== "\\" && next !== "\t" && next !== "\n" && next !== "\r") return true;
  try {
    return new URL(href, siteOrigin).origin === siteOrigin;
  } catch {
    return false;
  }
}

export function publicHref(value: string) {
  const href = value.trim();
  if (!href || href.length > 2048 || /[\u0000-\u001f\u007f]/.test(href)) return "";
  if (href.startsWith("/") && !href.startsWith("//")) return sameSitePath(href) ? href : "";
  try {
    const url = new URL(href);
    if (url.protocol === "https:" && !url.username && !url.password) return href;
  } catch {
    return "";
  }
  return "";
}

/** Public http URLs become https. Local and non-default ports stay on http. */
export function httpsAddress(value: string) {
  const href = value.trim();
  if (!href || href.length > 2048 || /[\u0000-\u001f\u007f]/.test(href)) return "";
  try {
    const url = new URL(href);
    if (url.username || url.password) return "";
    if (url.protocol === "https:") return href;
    if (url.protocol !== "http:") return "";
    if (localHostname(url.hostname) || (url.port !== "" && url.port !== "80")) return href;
    url.protocol = "https:";
    url.port = "";
    return url.toString();
  } catch {
    return "";
  }
}

function localHostname(host: string) {
  const name = host.toLowerCase().replace(/\.+$/, "");
  return name === "localhost" || name === "127.0.0.1" || name === "::1" || name === "[::1]" || name.endsWith(".localhost");
}

export type VisitorPlace = Readonly<{ country: string; region: string; eu?: true }>;

export function visitorPlaceFromGeo(input: Readonly<{ countryCode?: string; regionCode?: string; isEuCountry?: boolean }>): VisitorPlace {
  const country = placeCountry(input.countryCode ?? "");
  const region = country ? placeRegionCode(input.regionCode ?? "") : "";
  return input.isEuCountry === true ? { country, region, eu: true } : { country, region };
}

function placeCountry(value: string) {
  const country = value.trim();
  if (!/^[A-Za-z]{2}$/.test(country)) return "";
  const code = country.toUpperCase();
  return code === "XX" || code === "T1" ? "" : code;
}

function placeRegionCode(value: string) {
  const region = value.trim();
  return /^[A-Za-z0-9]{1,8}$/.test(region) ? region.toUpperCase() : "";
}

export function consentBar(
  payload: PagePayload | ErrorPayload,
  messages: Readonly<Record<string, unknown>> = {},
  decorate = false,
) {
  const consent = asRecord(payload.consent);
  const visit = payload.consentVisit;
  if (!decorate && (!consent || !visit?.prompt)) return undefined;
  const description = readString(messages.description);
  const accept = readString(messages.acceptAll);
  const reject = readString(messages.rejectOptional);
  const policies = consent ? [
    ...policyLink(payload, consent.consentPolicy, policyLabel(messages.consentPolicyTitle, "Privacy policy")),
    ...policyLink(payload, consent.cookiePolicy, policyLabel(messages.cookiePolicyTitle, "Cookie policy")),
  ] : [];
  const optOut = visit?.mode === "opt-out";
  if (!decorate && !optOut && !description && policies.length === 0) return undefined;
  const days = Number(consent?.maxAgeDays);
  return {
    description,
    accept,
    reject,
    policies,
    version: consentVersion(consent),
    maxAgeDays: Number.isInteger(days) && days > 0 ? days : 0,
  };
}

export function consentVersion(value: unknown) {
  const version = Number(asRecord(value)?.version);
  return Number.isInteger(version) && version > 0 ? version : 0;
}

export function consentBookActive(value: unknown) {
  return consentVersion(value) > 0;
}

export function injectionConsentVersion(value: unknown) {
  return consentBookActive(value) ? consentVersion(value) : 0;
}

export function visitorConsentCookie(
  consent: unknown,
  visit: ConsentVisit | undefined,
  cookie: string | undefined,
) {
  const unselected = visit?.unselected;
  if (!unselected?.length) return cookie;
  const version = consentVersion(consent);
  if (version < 1) return cookie;
  if (!consentChoice(cookie, version)) return consentChoiceValue(version, unselected);
  return cookie;
}

/** `all.{version}`, `necessary.{version}`, or `custom.{version}.{purpose+purpose}` in purpose order. */
export function consentChoiceValue(version: number, granted: readonly string[]) {
  const selected = consentPurposes.filter((purpose) => granted.includes(purpose));
  if (selected.length === consentPurposes.length) return `all.${version}`;
  if (!selected.length) return `necessary.${version}`;
  return `custom.${version}.${selected.join("+")}`;
}

export function consentChoice(value: string | undefined, version: number) {
  return readConsentCookie(value, version)?.choice;
}

export function grantedConsent(value: string | undefined, version: number) {
  const parsed = readConsentCookie(value, version);
  if (!parsed || parsed.choice === "necessary") return new Set<string>();
  if (parsed.choice === "all") return new Set<string>(consentPurposes);
  return new Set<string>(parsed.purposes);
}

export function consentCacheToken(value: string | undefined, version?: number) {
  const parsed = parseConsentCookie(value, consentPurposes);
  if (!parsed || (version !== undefined && parsed.version !== version)) return "";
  if (parsed.choice !== "custom") return `${parsed.choice}.${parsed.version}`;
  return `custom.${parsed.version}.${parsed.purposes.join("+")}`;
}

function readConsentCookie(value: string | undefined, version: number) {
  if (!Number.isInteger(version) || version < 1) return undefined;
  const parsed = parseConsentCookie(value, consentPurposes);
  if (!parsed || parsed.version !== version) return undefined;
  return { choice: parsed.choice, purposes: parsed.purposes };
}

function policyLabel(value: unknown, fallback: string) {
  return readString(value).trim() || fallback;
}

function policyLink(payload: PagePayload | ErrorPayload, value: unknown, title: string) {
  const record = asRecord(value);
  const reference = readString(record?.reference);
  const entry = reference.startsWith("module.") ? findEntry(payload, readString(record?.id), reference.slice(7)) : undefined;
  const label = title.trim();
  if (!entry || !label) return [];
  const href = entryHref(entry, payload);
  return [{ href, title: label }];
}




export type SurveyRecord = Readonly<{
  id: string;
  key: string;
  title: string;
  kind: string;
  identityPolicy: string;
  duplicatePolicy: string;
  questions: readonly Readonly<Record<string, unknown>>[];
}>;

export function findSurvey(payload: PagePayload, value: unknown): SurveyRecord | undefined {
  const id = referenceId(value, "survey");
  if (!id) return undefined;
  const survey = (payload.refs.survey ?? []).map(surveyRecord).find((item) => item?.id === id);
  return survey;
}

function surveyRecord(value: unknown): SurveyRecord | undefined {
  const record = asRecord(value);
  if (!record || typeof record.id !== "string" || !Array.isArray(record.questions)) return undefined;
  return {
    id: record.id,
    key: readString(record.key),
    title: readString(record.title),
    kind: readString(record.kind),
    identityPolicy: readString(record.identityPolicy),
    duplicatePolicy: readString(record.duplicatePolicy),
    questions: record.questions.flatMap((question) => {
      const row = asRecord(question);
      return row ? [row] : [];
    }),
  };
}


export function adoptQueryRefs(payload: PagePayload, refs: unknown) {
  const extra = asRecord(refs);
  if (!extra) return;
  const target = payload.refs as {
    survey?: unknown[];
    asset?: Record<string, unknown[]>;
    module?: Record<string, unknown[]>;
  };
  for (const key of plainPublicRefNames) adoptList(target as Record<string, unknown[]>, key, extra[key]);
  const assets = asRecord(extra.asset);
  if (assets) {
    target.asset ??= {};
    for (const key of publicAssetBuckets) adoptList(target.asset, key, assets[key]);
  }
  const modules = asRecord(extra.module);
  if (!modules) return;
  target.module ??= {};
  for (const [key, value] of Object.entries(modules)) adoptList(target.module, key, value);
}

function adoptList(bucket: Record<string, unknown[]>, key: string, value: unknown) {
  if (!Array.isArray(value) || !value.length) return;
  const list = bucket[key] ?? [];
  const index = referenceIndexes.get(list);
  const seen = index ? undefined : new Set(list.map(item => referenceId(item)));
  for (const item of value) {
    const id = referenceId(item);
    if (!id || index?.has(id) || seen?.has(id)) continue;
    list.push(item);
    index?.set(id, item);
    seen?.add(id);
  }
  bucket[key] = list;
}

export function findAsset(payload: { refs?: PublicRefs }, value: unknown): AssetRecord | undefined {
  const id = referenceId(value);
  if (!id) return undefined;
  const reference = readString(asRecord(value)?.reference);
  const kind = publicAssetBuckets.find((key) => reference === `asset.${key}`);
  if (!kind) return undefined;
  return assetRecord(referenceById(payload.refs?.asset?.[kind], id));
}

const storedReferenceKinds = {
  asset: "asset",
  module: "module",
  survey: "survey",
} as const;

export type PublicStoredReferenceKind = (typeof storedReferenceKinds)[keyof typeof storedReferenceKinds] | "other";

function exactPlainReference(kind: "survey") {
  return (reference: string) => reference === kind;
}

const storedReferenceTests = {
  asset: (reference: string) => reference.startsWith("asset."),
  module: (reference: string) => reference.startsWith("module."),
  survey: exactPlainReference("survey"),
};

const storedReferenceTestOrder = ["asset", "module", "survey"] as const;

export function publicStoredReferenceKind(reference: string): PublicStoredReferenceKind {
  for (const kind of storedReferenceTestOrder) {
    if (storedReferenceTests[kind](reference)) return storedReferenceKinds[kind];
  }
  return "other";
}

export function findLink(payload: PagePayload, value: unknown): LinkRecord | undefined {
  const asset = findAsset(payload, value);
  if (!asset?.url || readString(asRecord(value)?.reference) !== "asset.link") return undefined;
  return { id: asset.id, title: asset.title || "", remark: asset.remark ?? null, href: asset.url };
}

export function findEntry(payload: { refs?: PublicRefs }, id: string, moduleKey: string): EntryRecord | undefined {
  const modules = payload.refs?.module;
  if (!modules || !Object.hasOwn(modules, moduleKey)) return undefined;
  return entryRecord(referenceById(modules[moduleKey], id));
}

function referenceById(list: readonly unknown[] | undefined, id: string) {
  if (!list) return undefined;
  let index = referenceIndexes.get(list);
  if (!index) {
    index = new Map();
    for (const item of list) {
      const key = asRecord(item)?.id;
      if (typeof key === "string" && !index.has(key)) index.set(key, item);
    }
    referenceIndexes.set(list, index);
  }
  return index.get(id);
}

export function currentEntry(payload: PagePayload): EntryRecord {
  return {
    id: payload.entry.id,
    moduleKey: payload.module.key,
    ...(payload.route.path ? { path: payload.route.path } : {}),
    fields: payload.entry.fields,
  };
}

export function listItems(payload: PagePayload, moduleKey?: string): readonly Readonly<Record<string, unknown>>[] {
  const modules = payload.refs.module ?? {};
  const items = moduleKey ? modules[moduleKey] ?? [] : Object.values(modules).flat();
  return items.flatMap((item) => {
    const record = asRecord(item);
    return record ? [record] : [];
  });
}

export function entryTitleKey(moduleKey: string) {
  const module = themeManifest().modules?.find(item => item.key === moduleKey);
  return module?.entryProperties?.find(property => property.summary === "title")?.key;
}

export function entryTitle(moduleKey: string, fields: Readonly<Record<string, unknown>> | undefined): string {
  const key = entryTitleKey(moduleKey);
  if (!key) return "";
  return readString(fields?.[key]);
}

export function siteTitle(fields: Readonly<Record<string, unknown>> | undefined): string {
  const key = siteTitleKey();
  if (!key) return "";
  return readString(fields?.[key]);
}

type LocaleHrefSource = Readonly<{
  locale?: string | Readonly<{ code?: string; prefixed?: boolean }>;
  localePrefixed?: boolean;
}>;

const localeHrefPattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

export function localeHref(href: string, payload: LocaleHrefSource | undefined) {
  if (href.startsWith("/") && !href.startsWith("//") && !sameSitePath(href)) return "";
  return withLocalePath(href, payload);
}

function withLocalePath(href: string, payload: LocaleHrefSource | undefined) {
  const locale = localeCode(payload);
  if (!locale.prefixed) return href;
  if (!localeHrefPattern.test(locale.code)) return href;
  const split = href.search(/[?#]/);
  const path = split === -1 ? href : href.slice(0, split);
  const suffix = split === -1 ? "" : href.slice(split);
  if (!path.startsWith("/") || path.startsWith("//") || path === "/_" || path.startsWith("/_/")) return href;
  const prefix = `/${locale.code}`;
  const lower = path.toLowerCase();
  if (lower === prefix || lower.startsWith(`${prefix}/`)) {
    if (path.startsWith(prefix)) return href;
    return `${prefix}${path.slice(prefix.length)}${suffix}`;
  }
  const prefixed = path === "/" ? prefix : `${prefix}${path}`;
  return `${prefixed}${suffix}`;
}

function localeCode(payload: LocaleHrefSource | undefined) {
  if (payload?.locale && typeof payload.locale === "object") {
    return { code: readString(payload.locale.code).toLowerCase(), prefixed: payload.locale.prefixed === true };
  }
  return { code: readString(payload?.locale).toLowerCase(), prefixed: payload?.localePrefixed === true };
}

export function entryHref(item: Readonly<Record<string, unknown>>, payload?: LocaleHrefSource): string {
  const path = readString(item.path);
  const page = asRecord(item.page);
  const fullPath = readString(page?.fullPath);
  const href = path || fullPath;
  return sameSitePath(href) ? withLocalePath(href, payload) : "";
}


function linkRecord(value: unknown): LinkRecord | undefined {
  const record = asRecord(value);
  if (!record || typeof record.id !== "string" || typeof record.href !== "string") return undefined;
  return {
    id: record.id,
    title: readString(record.title),
    remark: typeof record.remark === "string" ? record.remark : null,
    href: record.href,
  };
}

function assetRecord(value: unknown): AssetRecord | undefined {
  const record = asRecord(value);
  const delivery = asRecord(record?.delivery);
  const url = typeof delivery?.url === "string" ? delivery.url : typeof record?.url === "string" ? record.url : undefined;
  if (!record || typeof record.id !== "string" || url === undefined) return undefined;
  const width = typeof record.width === "number" ? record.width : undefined;
  const height = typeof record.height === "number" ? record.height : undefined;
  const byteSize = typeof record.byteSize === "number" && Number.isInteger(record.byteSize) && record.byteSize >= 0 ? record.byteSize : undefined;
  const poster = asRecord(record.poster);
  const posterUrl = typeof poster?.url === "string" ? poster.url : "";
  const deliveryUrl = typeof delivery?.url === "string" ? delivery.url : "";
  return {
    id: record.id,
    alt: readString(record.alt),
    ...(typeof record.title === "string" ? { title: record.title } : {}),
    ...(record.remark === null || typeof record.remark === "string" ? { remark: record.remark ?? null } : {}),
    contentType: readString(record.contentType),
    url,
    ...(deliveryUrl ? { delivery: { type: "file" as const, url: deliveryUrl } } : {}),
    ...(record.storage === true ? { storage: true as const } : {}),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(byteSize === undefined ? {} : { byteSize }),
    ...(posterUrl ? { poster: { url: posterUrl } } : {}),
  };
}

function entryRecord(value: unknown): EntryRecord | undefined {
  const record = asRecord(value);
  if (!record || typeof record.id !== "string") return undefined;
  const path = readString(record.path);
  return {
    id: record.id,
    moduleKey: readString(record.moduleKey),
    fields: asRecord(record.fields) ?? {},
    ...(path ? { path } : {}),
  };
}
