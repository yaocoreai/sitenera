import { cmsCanonicalPolicy, type CmsCanonicalPolicy } from "@service/features/cms/contract/canonical-policy.ts";
import type { CmsInjectionStatus } from "@service/features/cms/contract/document-injection.ts";
import type { CmsRecordStatus } from "@service/features/cms/contract/record-status.ts";
import { isCmsRedirectStatusCode, type CmsRedirectStatusCode } from "@service/features/cms/contract/redirect-status.ts";
import { siteLocaleRouting, type SiteLocaleRouting } from "@service/features/cms/contract/locale-routing.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Database, DatabaseResult } from "@platform/capability/contracts.ts";
import { createConfigService, isStaleConfigError } from "../../../common/config/service.ts";
import type { Config, ConfigMutationPlan, ConfigRecord } from "../../../common/config/contracts.ts";
import { CmsConflictError } from "../shared.ts";

export const cmsSiteOwnerId = "site";
export const cmsSiteConfigKey = "cms.site";
export const cmsSyncCleanupConfigKey = "cms.sync.pending-cleanup";
export const cmsSiteFieldsConfigKey = "cms.site.fields";
export const cmsSiteTranslationResetConfigKey = "cms.site.translation-reset";
export const cmsSiteTranslationSyncConfigKey = "cms.site.translation-sync.v3";
export const cmsSiteLocaleCacheConfigKey = "cms.site.locale-cache";
export const cmsSiteDomainsConfigKey = "cms.site.domains";
export const cmsSiteConsentConfigKey = "cms.site.consent";
export const cmsSiteManifestConfigKey = "cms.site.manifest";
export const cmsMerchantConfigPrefix = "cms.site.merchant.";
export function merchantConfigKey(moduleId: string) {
  return cmsMerchantConfigPrefix + moduleId;
}
export const cmsSiteSeoConfigKey = "cms.site.seo";
export const siteTranslationGroup = "site";
export const assetStorageMountKey = "asset";

export function cmsInjectionConfigKey(id: string) {
  return `cms.site.injection.${id}`;
}

export type InjectionIndexEntry = Readonly<{
  id: string;
  domainId: string | null;
  status: CmsInjectionStatus;
  sortOrder: number;
}>;

export type SiteDocument = Readonly<{
  remark: string | null;
  defaultLocale: string;
  supportedLocales: readonly string[];
  localeRevision?: number;
  localeRoutingRevision?: number;
  localeRouting: SiteLocaleRouting;
  defaultCurrency: string;
  publishedThemeId: string | null;
  status: CmsRecordStatus;
  createdAt: string;
  updatedAt: string;
  injections: readonly InjectionIndexEntry[];
}>;

export type SiteSeoDocument = Readonly<{
  schemaVersion: string;
  content: JsonValue;
  robotsTxt: string;
  createdAt: string;
  updatedAt: string;
}>;

export type DomainDocument = Readonly<{
  id: string;
  host: string;
  defaultLocale: string | null;
  canonicalPolicy: CmsCanonicalPolicy;
  redirectTo: string | null;
  redirectStatusCode: CmsRedirectStatusCode | null;
  recoveryEnabled: boolean;
  indexNowFileId: string | null;
  sortOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}>;

export type DomainsDocument = Readonly<{ items: readonly DomainDocument[] }>;

export type ManifestDocument = Readonly<{
  remark: string | null;
  manifestJson: JsonValue;
  status: CmsRecordStatus;
  createdAt: string;
  updatedAt: string;
}>;

export type InjectionBody = Readonly<{
  remark: string | null;
  snippets: JsonValue;
  subscriptions: JsonValue;
  requiredConsent: JsonValue;
  createdAt: string;
  updatedAt: string;
}>;

export type Versioned<T> = Readonly<{ version: number; value: T }>;

const fallbacks = new WeakMap<Database, Config>();
const cachedFallbacks = new WeakMap<Database, WeakMap<Cache, Config>>();
const emptyCache: Cache = {
  async get() {
    return null;
  },
  async getMany(keys) {
    return keys.map(() => null);
  },
  async put() {},
  async delete() {},
  async list() {
    return [];
  },
};

export function isConfig(value: unknown): value is Config {
  return Boolean(value && typeof value === "object" && typeof (value as Config).prepareSet === "function" && typeof (value as Config).get === "function");
}

export function cmsConfigFrom(source: Database | Config, cache?: Cache): Config {
  if (isConfig(source)) return source;
  if (cache) {
    let stores = cachedFallbacks.get(source);
    if (!stores) { stores = new WeakMap<Cache, Config>(); cachedFallbacks.set(source, stores); }
    const existing = stores.get(cache);
    if (existing) return existing;
    const created = createConfigService({ database: source, cache });
    stores.set(cache, created);
    return created;
  }
  const existing = fallbacks.get(source);
  if (existing) return existing;
  const created = createConfigService({ database: source, cache: emptyCache });
  fallbacks.set(source, created);
  return created;
}

export async function readVersioned<T>(config: Config, key: string, parse: (value: JsonValue) => T | undefined): Promise<Versioned<T> | undefined> {
  return versioned(await config.get(key), parse);
}

function versioned<T>(record: ConfigRecord | undefined, parse: (value: JsonValue) => T | undefined): Versioned<T> | undefined {
  if (!record) return undefined;
  const value = parse(record.value);
  if (value === undefined) return undefined;
  return { version: record.version, value };
}

export async function readSiteAndDomains(config: Config) {
  const [siteRecord, domainsRecord] = await config.getMany([cmsSiteConfigKey, cmsSiteDomainsConfigKey]);
  return {
    site: versioned(siteRecord, parseSiteDocument),
    domains: versioned(domainsRecord, parseDomainsDocument) ?? { version: 0, value: { items: [] } as DomainsDocument },
  };
}

export async function readSiteDomainsAndConsent(config: Config) {
  const [siteRecord, domainsRecord, consentRecord] = await config.getMany([
    cmsSiteConfigKey,
    cmsSiteDomainsConfigKey,
    cmsSiteConsentConfigKey,
  ]);
  return {
    site: versioned(siteRecord, parseSiteDocument),
    domains: versioned(domainsRecord, parseDomainsDocument) ?? { version: 0, value: { items: [] } as DomainsDocument },
    consent: versioned(consentRecord, (value) => value),
  };
}

export async function readSiteRecord(config: Config) {
  return readVersioned(config, cmsSiteConfigKey, parseSiteDocument);
}

export async function readDomainsRecord(config: Config) {
  const record = await readVersioned(config, cmsSiteDomainsConfigKey, parseDomainsDocument);
  return record ?? { version: 0, value: { items: [] } as DomainsDocument };
}

export async function readConsentRecord(config: Config) {
  return readVersioned(config, cmsSiteConsentConfigKey, (value) => value);
}

export async function readManifestRecord(config: Config) {
  return readVersioned(config, cmsSiteManifestConfigKey, parseManifestDocument);
}

export function parseSiteDocument(value: JsonValue): SiteDocument | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, JsonValue>;
  if (typeof record.defaultLocale !== "string" || !Array.isArray(record.supportedLocales)) return undefined;
  return {
    remark: typeof record.remark === "string" ? record.remark : null,
    defaultLocale: record.defaultLocale,
    supportedLocales: record.supportedLocales.filter((item): item is string => typeof item === "string"),
    ...(typeof record.localeRevision === "number" && Number.isSafeInteger(record.localeRevision) && record.localeRevision > 0
      ? { localeRevision: record.localeRevision } : {}),
    ...(typeof record.localeRoutingRevision === "number" && Number.isSafeInteger(record.localeRoutingRevision) && record.localeRoutingRevision > 0
      ? { localeRoutingRevision: record.localeRoutingRevision } : {}),
    localeRouting: siteLocaleRouting(record.localeRouting) ?? "path",
    defaultCurrency: typeof record.defaultCurrency === "string" ? record.defaultCurrency : "usd",
    publishedThemeId: typeof record.publishedThemeId === "string" ? record.publishedThemeId : null,
    status: record.status === "inactive" ? "inactive" : "active",
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date(0).toISOString(),
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date(0).toISOString(),
    injections: parseInjectionIndex(record.injections),
  };
}

export function parseSiteSeoDocument(value: JsonValue): SiteSeoDocument | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, JsonValue>;
  if (!record.content || typeof record.content !== "object" || Array.isArray(record.content)) return undefined;
  if (typeof record.robotsTxt !== "string") return undefined;
  return {
    schemaVersion: typeof record.schemaVersion === "string" ? record.schemaVersion : "2026-08-01",
    content: record.content,
    robotsTxt: record.robotsTxt,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date(0).toISOString(),
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date(0).toISOString(),
  };
}

export function parseDomainsDocument(value: JsonValue): DomainsDocument | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const items = (value as { items?: JsonValue }).items;
  if (!Array.isArray(items)) return undefined;
  const parsed = items.flatMap((item, index) => {
    const domain = parseDomain(item, index);
    return domain ? [domain] : [];
  });
  parsed.sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id));
  return { items: parsed };
}

function parseDomain(value: JsonValue, index: number): DomainDocument | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, JsonValue>;
  if (typeof record.id !== "string" || typeof record.host !== "string") return undefined;
  const policy = cmsCanonicalPolicy(record.canonicalPolicy) ?? "independent";
  return {
    id: record.id,
    host: record.host,
    defaultLocale: typeof record.defaultLocale === "string" ? record.defaultLocale : null,
    canonicalPolicy: policy,
    redirectTo: typeof record.redirectTo === "string" ? record.redirectTo : null,
    redirectStatusCode: isCmsRedirectStatusCode(record.redirectStatusCode) ? record.redirectStatusCode : null,
    recoveryEnabled: record.recoveryEnabled === true,
    indexNowFileId: typeof record.indexNowFileId === "string" ? record.indexNowFileId : null,
    sortOrder: Number.isSafeInteger(record.sortOrder) ? Number(record.sortOrder) : index,
    revision: Number.isSafeInteger(record.revision) ? Number(record.revision) : 1,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date(0).toISOString(),
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date(0).toISOString(),
  };
}

function parseManifestDocument(value: JsonValue): ManifestDocument | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, JsonValue>;
  if (!record.manifestJson || typeof record.manifestJson !== "object" || Array.isArray(record.manifestJson)) return undefined;
  return {
    remark: typeof record.remark === "string" ? record.remark : null,
    manifestJson: record.manifestJson,
    status: record.status === "inactive" ? "inactive" : "active",
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date(0).toISOString(),
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : new Date(0).toISOString(),
  };
}

function parseInjectionIndex(value: JsonValue | undefined): InjectionIndexEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, JsonValue>;
    if (typeof record.id !== "string") return [];
    return [{
      id: record.id,
      domainId: typeof record.domainId === "string" ? record.domainId : null,
      status: record.status === "disabled" ? "disabled" : "active",
      sortOrder: Number.isSafeInteger(record.sortOrder) ? Number(record.sortOrder) : 0,
    } satisfies InjectionIndexEntry];
  });
}

export async function commitConfigPlans<const T extends readonly ConfigMutationPlan<unknown>[]>(
  database: Database, plans: T, onCacheError?: (error: unknown) => void,
): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]["complete"]>> }> {
  const completed: unknown[] = [];
  if (!plans.length) return completed as { [K in keyof T]: Awaited<ReturnType<T[K]["complete"]>> };
  let results;
  try {
    results = await database.batch(plans.flatMap((plan) => plan.statements));
  } catch (error) {
    if (isStaleConfigError(error)) throw new CmsConflictError("CMS config revision conflict");
    throw error;
  }
  let offset = 0;
  for (const plan of plans) {
    const slice = results.slice(offset, offset + plan.statements.length);
    offset += plan.statements.length;
    try {
      completed.push(await plan.complete(slice, onCacheError));
    } catch (error) {
      if (isStaleConfig(error)) throw new CmsConflictError("CMS config revision conflict");
      throw error;
    }
  }
  return completed as { [K in keyof T]: Awaited<ReturnType<T[K]["complete"]>> };
}

export async function writeConfigValue(config: Config, database: Database, key: string, value: JsonValue, expectedVersion?: number) {
  if (expectedVersion !== undefined) {
    const current = await config.get(key);
    const version = current?.version ?? 0;
    if (version !== expectedVersion) throw new CmsConflictError("CMS config revision conflict");
  }
  const plan = await config.prepareSet(key, { value, visibility: "private" }, "admin", expectedVersion !== undefined && expectedVersion >= 1 ? expectedVersion : undefined);
  const [record] = await commitConfigPlans(database, [plan]);
  return record;
}

export async function deleteConfigKey(config: Config, key: string) {
  return config.delete(key);
}

export function isStaleConfig(error: unknown) {
  return isStaleConfigError(error);
}

export function siteDocumentValue(document: SiteDocument): JsonValue {
  return {
    remark: document.remark,
    defaultLocale: document.defaultLocale,
    supportedLocales: [...document.supportedLocales],
    ...(document.localeRevision === undefined ? {} : { localeRevision: document.localeRevision }),
    ...(document.localeRoutingRevision === undefined ? {} : { localeRoutingRevision: document.localeRoutingRevision }),
    localeRouting: document.localeRouting,
    defaultCurrency: document.defaultCurrency,
    publishedThemeId: document.publishedThemeId,
    status: document.status,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    injections: document.injections.map((item) => ({ ...item })),
  };
}

export async function replaceSiteIndexes(
  config: Config,
  database: Database,
  update: (site: SiteDocument) => SiteDocument,
) {
  const current = await readSiteRecord(config);
  if (!current) throw new CmsConflictError("CMS site not found");
  const next = update(current.value);
  const plan = await config.prepareSet(cmsSiteConfigKey, { value: siteDocumentValue(next), visibility: "private" }, "admin", current.version);
  await commitConfigPlans(database, [plan]);
  return next;
}

export type { ConfigRecord, DatabaseResult };
