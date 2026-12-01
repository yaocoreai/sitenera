import { expr } from "@platform/database/expression.ts";
import { schema } from "@platform/database/schema.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { preparePaymentCurrency, preparePaymentCurrencyRemoval } from "../../../common/payment/service.ts";
import { canonicalPolicyPublishes } from "@service/features/cms/contract/canonical-policy.ts";
import { isCmsRecordStatus, type CmsRecordStatus } from "@service/features/cms/contract/record-status.ts";
import { siteLocaleRouting, type SiteLocaleRouting } from "@service/features/cms/contract/locale-routing.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { log } from "@platform/log/index.ts";
import type { Config, ConfigMutationPlan } from "../../../common/config/contracts.ts";
import type { Queue } from "../../../common/queue/model/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { prepareSeoLocaleChange, wakeSeoLocaleFill } from "../seo/work.ts";
import { cmsSiteFieldsConfigKey } from "./fields.ts";
import { dispatchSiteTranslationLocales, finishSiteTranslationReset, publishSiteLocaleCache, syncSiteTranslationLocales } from "./translation-sync.ts";
import { manageConsentVersion, normalizeConsent } from "../consent/service.ts";
import { normalizeDomain, settleDomains } from "../domain/rules.ts";
import { normalizeDomainHost } from "../domain-host.ts";
import { assertCmsDomainUnreferenced } from "../domain/service.ts";
import { CmsConflictError, CmsValidationError } from "../shared.ts";
import { CmsSiteConflictError, CmsSiteValidationError } from "./errors.ts";
import {
  assetStorageMountKey,
  cmsConfigFrom,
  cmsSiteConfigKey,
  cmsSyncCleanupConfigKey,
  cmsMerchantConfigPrefix,
  cmsSiteConsentConfigKey,
  cmsSiteDomainsConfigKey,
  cmsSiteManifestConfigKey,
  cmsSiteSeoConfigKey,
  cmsSiteTranslationResetConfigKey,
  cmsSiteTranslationSyncConfigKey,
  cmsSiteLocaleCacheConfigKey,
  cmsSiteOwnerId,
  commitConfigPlans,
  readConsentRecord,
  readDomainsRecord,
  readSiteAndDomains,
  readSiteDomainsAndConsent,
  readSiteRecord,
  siteDocumentValue,
  siteTranslationGroup,
  type DomainDocument,
  type SiteDocument,
} from "./document.ts";

export { defaultSiteName, resolveSiteIcon, resolveSiteName, type SiteIconFile } from "./icon.ts";
export { CmsSiteConflictError, CmsSiteValidationError };
export { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
export { assetStorageMountKey, cmsConfigFrom, cmsSiteOwnerId, readConsentRecord, readSiteRecord };
export { readCommentAdminTarget, readCommentPublicTarget, type CommentAdminTarget, type CommentPublicTarget } from "../comment-target.ts";

export type SiteInput = Readonly<{
  remark?: unknown;
  consent?: unknown;
  defaultLocale?: unknown;
  supportedLocales?: unknown;
  localeRouting?: unknown;
  defaultCurrency?: unknown;
  sortOrder?: unknown;
  status?: unknown;
  domains?: unknown;
}>;

type TranslationSource = () => Translation | Promise<Translation>;
type QueueSource = () => Queue | Promise<Queue>;

type NormalizedDomain = ReturnType<typeof normalizeDomain> & { id?: string };
export function assertCmsSiteCreation(input: SiteInput) {
  normalizeSite(input, true);
}

export function prepareCmsSiteCreation(
  _database: Database,
  input: SiteInput,
  options: Readonly<{ id?: string; now?: string }> = {},
) {
  const normalized = normalizeSite(input, true);
  return {
    id: cmsSiteOwnerId,
    hosts: normalized.domains.map((domain) => domain.host),
    now: options.now ?? new Date().toISOString(),
    normalized,
  } as const;
}

export function createCmsSiteService(
  database: Database,
  getTranslation?: TranslationSource,
  config: Config = cmsConfigFrom(database),
  getQueue?: QueueSource,
) {
  return {
    async get(_id?: string) {
      return readSiteSnapshot(config);
    },
    async locales(_siteId?: string) {
      const site = await readSiteRecord(config);
      if (!site) return undefined;
      return { defaultLocale: site.value.defaultLocale, supportedLocales: [...site.value.supportedLocales] };
    },
    async ensureConsent(_siteId: string, consent: unknown) {
      const site = await readSiteRecord(config);
      if (!site) return undefined;
      const current = await readConsentRecord(config);
      if (current?.value && typeof current.value === "object" && !Array.isArray(current.value)) return this.get();
      const normalized = normalizeConsent(consent);
      if (!normalized) throw new CmsSiteValidationError("Invalid consent");
      const value = JSON.parse(JSON.stringify({ ...normalized, version: 1 })) as JsonValue;
      try {
        if (current) {
          const plan = await config.prepareSet(cmsSiteConsentConfigKey, { value, visibility: "private" }, "admin", current.version);
          await commitConfigPlans(database, [plan]);
        } else {
          await writeConsent(config, database, value);
        }
      } catch (error) {
        if (!(error instanceof CmsConflictError)) throw error;
      }
      return this.get();
    },
    async create(input: SiteInput, _options: Readonly<{ id?: string }> = {}) {
      const normalized = normalizeSite(input, true);
      if (await config.get(cmsSiteTranslationResetConfigKey)) throw new CmsSiteConflictError("CMS translation reset is incomplete");
      if (await readSiteRecord(config)) throw new CmsSiteConflictError("CMS site already exists");
      if (normalized.localeRouting === "path") await assertAddedLocalesDoNotHideRoutes(database, normalized.supportedLocales);
      const consent = normalized.consent ? { ...normalized.consent, version: 1 } : undefined;
      const now = new Date().toISOString();
      const domains = normalized.domains.map((domain, sortOrder) => ({ ...domainRecord(domain, now), sortOrder }));
      assertUniqueHosts(domains);
      const document: SiteDocument = {
        remark: normalized.remark,
        defaultLocale: normalized.defaultLocale,
        supportedLocales: normalized.supportedLocales,
        localeRouting: normalized.localeRouting,
        defaultCurrency: normalized.defaultCurrency,
        publishedThemeId: null,
        status: normalized.status,
        createdAt: now,
        updatedAt: now,
        injections: [],
      };
      const plans = [
        await preparePaymentCurrency(config, normalized.defaultCurrency),
        await config.prepareSet(cmsSiteConfigKey, { value: siteDocumentValue(document), visibility: "private" }),
        await config.prepareSet(cmsSiteDomainsConfigKey, { value: { items: domains }, visibility: "private" }),
        await config.prepareSet(cmsSiteConsentConfigKey, { value: consent ? JSON.parse(JSON.stringify(consent)) as JsonValue : null, visibility: "private" }),
      ];
      try {
        await commitConfigPlans(database, [
          config.prepareLiveGuard(cmsSiteConfigKey),
          config.prepareLiveGuard(cmsSiteTranslationResetConfigKey),
          ...await leftoverSiteContent(config),
          ...plans,
        ]);
      } catch (error) {
        if (error instanceof CmsSiteConflictError) throw error;
        if (error instanceof CmsConflictError) throw new CmsSiteConflictError("CMS site already exists");
        throw error;
      }
      const created = required(await this.get(), "CMS site create result is missing");
      if (getTranslation) await syncSiteTranslationLocales(await getTranslation(), { version: created.revision, value: document });
      return created;
    },
    async update(
      _id: string | undefined,
      input: SiteInput & Readonly<{ expectedRevision?: unknown }>,
      refreshHosts?: (siteId: string, previousHosts: readonly string[], localeRoutingChanged: boolean) => Promise<void>,
    ) {
      const current = await readSiteRecord(config);
      if (!current) return undefined;
      const expectedRevision = readPositiveInteger(input.expectedRevision, "expectedRevision");
      if (current.version !== expectedRevision) throw new CmsSiteConflictError("CMS site revision conflict");
      const domains = await readDomainsRecord(config);
      const consentRecord = await readConsentRecord(config);
      const currentSite = toSite(current.value, current.version, domains.value.items, consentRecord?.value);
      const normalized = normalizeSite({ ...currentSite, ...input, domains: input.domains ?? [] }, false, domains.value.items);
      if (normalized.defaultLocale !== current.value.defaultLocale) fail("CMS site default locale cannot be changed");
      if (normalized.defaultCurrency !== current.value.defaultCurrency) fail("CMS site default currency cannot be changed");
      if (normalized.localeRouting === "path") {
        const previousPrefixes = new Set(current.value.localeRouting === "path"
          ? current.value.supportedLocales.map(locale => locale.toLowerCase()) : []);
        await assertAddedLocalesDoNotHideRoutes(database, normalized.supportedLocales.filter(locale => !previousPrefixes.has(locale.toLowerCase())));
      }
      if (input.domains === undefined) {
        for (const domain of domains.value.items) {
          if (domain.defaultLocale && !normalized.supportedLocales.includes(domain.defaultLocale)) {
            fail("Domain locale must be supported by the site");
          }
        }
      }
      const consent = manageConsentVersion(normalized.consent, currentSite.consent);
      const now = new Date().toISOString();
      const localesChanged = normalized.supportedLocales.join() !== current.value.supportedLocales.join();
      const routingChanged = normalized.localeRouting !== current.value.localeRouting || localesChanged;
      const next: SiteDocument = {
        ...current.value,
        remark: normalized.remark,
        supportedLocales: normalized.supportedLocales,
        localeRevision: localesChanged ? current.version + 1 : current.value.localeRevision ?? current.version,
        localeRoutingRevision: routingChanged ? current.version + 1 : current.value.localeRoutingRevision ?? current.value.localeRevision,
        localeRouting: normalized.localeRouting,
        status: normalized.status,
        updatedAt: now,
      };
      const plans: ConfigMutationPlan<unknown>[] = [await config.prepareSet(cmsSiteConfigKey, { value: siteDocumentValue(next), visibility: "private" }, "admin", current.version)];
      if (input.consent !== undefined) {
        if (!consentRecord) plans.push(config.prepareLiveGuard(cmsSiteConsentConfigKey));
        plans.push(await config.prepareSet(cmsSiteConsentConfigKey, {
          value: consent ? JSON.parse(JSON.stringify(consent)) as JsonValue : null,
          visibility: "private",
        }, "admin", consentRecord?.version));
      }
      let nextDomains = domains.value.items;
      if (input.domains !== undefined || routingChanged) {
        nextDomains = input.domains === undefined ? settleDomains(domains.value.items, nextDomains, normalized, now) : mergeDomains(domains.value.items, normalized.domains, now, normalized);
        for (const domain of domains.value.items) {
          if (!nextDomains.some((item) => item.id === domain.id)) {
            try {
              await assertCmsDomainUnreferenced(database, config, domain.id);
            } catch (error) {
              if (error instanceof CmsValidationError) fail(error.message);
              throw error;
            }
          }
        }
        if (domains.version < 1) plans.push(config.prepareLiveGuard(cmsSiteDomainsConfigKey));
        plans.push(await config.prepareSet(cmsSiteDomainsConfigKey, { value: { items: nextDomains }, visibility: "private" }, "admin", domains.version >= 1 ? domains.version : undefined));
      }
      const onCacheError = routingChanged ? (error: unknown) => {
        log.warn({ module: "cms", feature: "site", message: "Site configuration cache publication pending", error });
      } : undefined;
      const seoLocaleChange = prepareSeoLocaleChange(database, {
        defaultLocale: next.defaultLocale,
        previousLocales: current.value.supportedLocales,
        nextLocales: next.supportedLocales,
        now,
      });
      if (seoLocaleChange.statements.length) plans.push(seoLocaleChange);
      const results = await commitConfigPlans(database, plans, onCacheError);
      if (!results.length) throw new CmsSiteConflictError("CMS site revision conflict");
      if (refreshHosts) {
        const refresh = () => refreshHosts(cmsSiteOwnerId, domains.value.items.map((domain) => domain.host), routingChanged);
        if (routingChanged) {
          try {
            await publishSiteLocaleCache(database, current.version + 1, refresh);
          } catch (error) {
            log.warn({ module: "cms", feature: "site", message: "Site locale cache invalidation pending", error });
          }
        } else {
          await refresh();
        }
      }
      const updated = required(await readSiteSnapshot(routingChanged ? cmsConfigFrom(database) : config), "CMS site update result is missing");
      if (getTranslation && localesChanged) await dispatchSiteTranslationLocales(database, getTranslation);
      if (seoLocaleChange.hasAddedLocales) await wakeSeoLocaleFill(await openQueue(getQueue));
      return updated;
    },
  };
}

async function readSiteSnapshot(config: Config) {
  const site = await readSiteRecord(config);
  if (!site) return undefined;
  const [domains, consent] = await Promise.all([readDomainsRecord(config), readConsentRecord(config)]);
  return toSite(site.value, site.version, domains.value.items, consent?.value);
}

export async function readFirstOperationalIndependentHost(database: Database, cache?: Cache) {
  const { site, domains } = await readSiteAndDomains(cmsConfigFrom(database, cache));
  if (!site || site.value.status !== "active") return undefined;
  return domains.value.items.find((domain) => canonicalPolicyPublishes(domain.canonicalPolicy))?.host;
}

export async function resolveRequestSite(
  database: Database,
  cache: Cache | undefined,
  input: Readonly<{ mode?: string; host?: string }>,
) {
  const { site, domains, consent } = await readSiteDomainsAndConsent(cmsConfigFrom(database, cache));
  if (!site || site.value.status !== "active") return undefined;
  const host = input.mode === "development"
    ? domains.value.items.find((domain) => canonicalPolicyPublishes(domain.canonicalPolicy))?.host
    : input.host;
  if (!host || !domains.value.items.some((domain) => domain.host === host)) return undefined;
  const gate = readConsentGate(consent?.value);
  return {
    siteId: cmsSiteOwnerId,
    host,
    hosts: domains.value.items.map((domain) => domain.host),
    consentVersion: gate.version,
    consentEnabled: gate.enabled,
  };
}

export async function listCmsSiteHosts(database: Database, _siteId?: string) {
  const domains = await readDomainsRecord(cmsConfigFrom(database));
  return domains.value.items.map((domain) => domain.host);
}

export async function patchCmsSiteRecord(
  database: Database,
  patch: Partial<Pick<SiteDocument, "publishedThemeId" | "supportedLocales" | "status" | "defaultLocale" | "localeRouting">>,
) {
  const config = cmsConfigFrom(database);
  const site = await readSiteRecord(config);
  if (!site) throw new CmsSiteConflictError("CMS site not found");
  const localeRevision = patch.defaultLocale !== undefined || patch.supportedLocales !== undefined
    ? site.version + 1 : site.value.localeRevision ?? site.version;
  const localeRoutingRevision = localeRevision === site.version + 1 || (patch.localeRouting !== undefined && patch.localeRouting !== site.value.localeRouting)
    ? site.version + 1 : site.value.localeRoutingRevision ?? site.value.localeRevision;
  const next = { ...site.value, ...patch, localeRevision, localeRoutingRevision, updatedAt: new Date().toISOString() };
  await commitConfigPlans(database, [
    await config.prepareSet(cmsSiteConfigKey, { value: siteDocumentValue(next), visibility: "private" }, "admin", site.version),
  ]);
}

async function leftoverSiteContent(config: Config) {
  const current = await config.get(cmsSiteSeoConfigKey);
  const keys = [
    ...(current ? [cmsSiteSeoConfigKey] : []),
    ...await configKeysByPrefix(config, cmsMerchantConfigPrefix),
    ...await configKeysByPrefix(config, "cms.site.seo."),
    ...await configKeysByPrefix(config, "cms.site.injection."),
  ];
  return Promise.all([...new Set(keys)].map((key) => config.prepareDelete(key)));
}

async function configKeysByPrefix(config: Config, keyPrefix: string) {
  const keys: string[] = [];
  let page = 1;
  for (;;) {
    const listed = await config.list({ keyPrefix, page, pageSize: 100 });
    keys.push(...listed.items.map((item) => item.key));
    if (listed.pageCount <= page) return keys;
    page += 1;
  }
}

export async function discardCmsSite(database: Database, _siteId?: string, translation?: Translation) {
  await discardUnversionedCmsSite(database, cmsConfigFrom(database), translation);
}

async function discardUnversionedCmsSite(database: Database, config: ReturnType<typeof cmsConfigFrom>, translation?: Translation) {
  const site = await readSiteRecord(config);
  const db = orm(database);
  const present = await db
    .table("sqlite_master")
    .selectRaw("name")
    .whereRaw("type='table' and name like 'cms!_%' escape '!'")
    .getResult<{ name: string }>();
  const names = new Set(present.results.map((row) => row.name));
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const statements: DatabaseStatement[] = [];
  for (const name of names) {
    if (!name.startsWith("cms_entry_")) continue;
    const table = quote(name);
    const db = orm(database);
    if (names.has("cms_index_search")) statements.push(db
      .table("cms_index_search")
      .deleteFrom()
      .whereRaw(`owner_id in (select id from ${table})`)
      .statement());
    if (names.has("cms_index_references")) statements.push(db
      .table("cms_index_references")
      .deleteFrom()
      .whereRaw(`owner_type='siteModuleEntry' and owner_id in (select id from ${table})`)
      .statement());
  }
  if (names.has("cms_pages")) statements.push(db.table("cms_pages").deleteFrom().statement());
  for (const name of names) if (name.startsWith("cms_entry_")) statements.push(schema.drop(name).statement(database));
  for (const name of ["cms_files", "cms_route_redirects", "cms_index_references", "cms_index_search", "cms_theme_templates", "cms_themes"]) {
    const db = orm(database);
    if (names.has(name)) statements.push(db.table(fromExpression(quote(name))).deleteFrom().statement());
  }
  if (statements.length) await database.batch(statements);
  if (names.has("cms_modules")) {
    await db.table("cms_modules").where(expr.eq(expr.col("parent_key"), expr.col("key"))).update({ parent_key: null }).run();
    for (let guard = 0; ; guard += 1) {
      const db = orm(database);
      const before = await db.table("cms_modules").count("count").first<{ count: number }>();
      if (!Number(before?.count ?? 0)) break;
      if (guard > 100) throw new CmsConflictError("CMS module parent cycle");
      await db
        .table("cms_modules")
        .deleteFrom()
        .whereRaw(
          "key not in (select parent_key from (select distinct parent_key from cms_modules where parent_key is not null and key<>parent_key) as parents)",
        )
        .run();
      const after = await db.table("cms_modules").count("count").first<{ count: number }>();
      if (Number(after?.count ?? 0) === Number(before?.count ?? 0)) throw new CmsConflictError("CMS module parent cycle");
    }
  }
  const currencyPlan = await preparePaymentCurrencyRemoval(config);
  const siteKeys = [cmsSiteConfigKey, cmsSyncCleanupConfigKey, cmsSiteDomainsConfigKey, cmsSiteConsentConfigKey, cmsSiteManifestConfigKey, cmsSiteSeoConfigKey, cmsSiteFieldsConfigKey, cmsSiteTranslationSyncConfigKey, cmsSiteLocaleCacheConfigKey,
    ...await configKeysByPrefix(config, cmsMerchantConfigPrefix),
    ...await configKeysByPrefix(config, "cms.site.seo."), ...await configKeysByPrefix(config, "cms.site.injection.")];
  const sitePlans: ConfigMutationPlan<unknown>[] = await Promise.all([...new Set(siteKeys)].map(key => config.prepareDelete(
    key, "cms-reset", key === cmsSiteConfigKey ? site?.version : undefined,
  )));
  if (translation && site) {
    sitePlans.push(await config.prepareSet(cmsSiteTranslationResetConfigKey, { value: site.version, visibility: "private" }, "cms-reset"));
  }
  await commitConfigPlans(database, [currencyPlan, ...sitePlans]);
  if (translation) await finishSiteTranslationReset(database, translation);
}

function toSite(document: SiteDocument, version: number, domains: readonly DomainDocument[], consent: JsonValue | undefined) {
  return {
    id: cmsSiteOwnerId,
    remark: document.remark,
    defaultLocale: document.defaultLocale,
    supportedLocales: [...document.supportedLocales],
    localeRouting: document.localeRouting,
    defaultCurrency: document.defaultCurrency,
    publishedThemeId: document.publishedThemeId,
    consent: consent ?? null,
    status: document.status,
    lifecycleState: "operational" as const,
    revision: version,
    domains: domains.map((domain) => ({
      id: domain.id,
      host: domain.host,
      defaultLocale: domain.defaultLocale,
      canonicalPolicy: domain.canonicalPolicy,
      redirectTo: domain.redirectTo,
      redirectStatusCode: domain.redirectStatusCode,
      recoveryEnabled: domain.recoveryEnabled,
      indexNowFileId: domain.indexNowFileId,
      sortOrder: domain.sortOrder,
      revision: domain.revision,
      createdAt: domain.createdAt,
      updatedAt: domain.updatedAt,
    })),
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

async function openQueue(getQueue: QueueSource | undefined) {
  if (!getQueue) return undefined;
  try {
    return await getQueue();
  } catch {
    return undefined;
  }
}

async function writeConsent(config: Config, database: Database, consent: unknown) {
  const plan = await config.prepareSet(cmsSiteConsentConfigKey, { value: JSON.parse(JSON.stringify(consent)) as JsonValue, visibility: "private" });
  try {
    await commitConfigPlans(database, [config.prepareLiveGuard(cmsSiteConsentConfigKey), plan]);
  } catch (error) {
    if (error instanceof CmsConflictError) return;
    throw error;
  }
}

function mergeDomains(existing: readonly DomainDocument[], next: readonly NormalizedDomain[], now: string, site: { defaultLocale: string; localeRouting: string }) {
  const existingById = new Map(existing.map(domain => [domain.id, domain]));
  const nextHosts = new Set(next.map((domain) => domain.host));
  if (existing.some((domain) => canonicalPolicyPublishes(domain.canonicalPolicy)) && !next.some((domain) => canonicalPolicyPublishes(domain.canonicalPolicy))) {
    fail(existing.some((domain) => canonicalPolicyPublishes(domain.canonicalPolicy) && nextHosts.has(domain.host))
      ? "The last independent CMS domain cannot be converted to an alias"
      : "The last independent CMS domain cannot be deleted");
  }
  const merged = next.map((domain) => {
    const current = domain.id ? existingById.get(domain.id) : undefined;
    if (!current) return domainRecord(domain, now);
    if (sameDomain(current, domain)) return current;
    return {
      ...current,
      host: domain.host,
      defaultLocale: domain.defaultLocale ?? null,
      canonicalPolicy: domain.canonicalPolicy,
      redirectTo: domain.redirectTo ?? null,
      redirectStatusCode: domain.redirectStatusCode ?? null,
      recoveryEnabled: domain.recoveryEnabled,
      indexNowFileId: canonicalPolicyPublishes(domain.canonicalPolicy) ? current.indexNowFileId : null,
      revision: current.revision + 1,
      updatedAt: now,
    } satisfies DomainDocument;
  });
  assertUniqueHosts(merged);
  return settleDomains(existing, merged, site, now).map((domain, sortOrder) => {
    if (domain.sortOrder === sortOrder) return domain;
    const before = existingById.get(domain.id);
    return before && before.revision === domain.revision
      ? { ...domain, sortOrder, revision: before.revision + 1, updatedAt: now }
      : { ...domain, sortOrder };
  });
}

function domainRecord(domain: NormalizedDomain, now: string): DomainDocument {
  return {
    id: crypto.randomUUID(),
    host: domain.host,
    defaultLocale: domain.defaultLocale ?? null,
    canonicalPolicy: domain.canonicalPolicy,
    redirectTo: domain.redirectTo ?? null,
    redirectStatusCode: domain.redirectStatusCode ?? null,
    recoveryEnabled: domain.recoveryEnabled,
    indexNowFileId: null,
    sortOrder: 0,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function sameDomain(current: DomainDocument, domain: NormalizedDomain) {
  return current.host === domain.host && current.recoveryEnabled === domain.recoveryEnabled
    && (current.defaultLocale ?? null) === (domain.defaultLocale ?? null)
    && current.canonicalPolicy === domain.canonicalPolicy
    && (current.redirectTo ?? null) === (domain.redirectTo ?? null)
    && (current.redirectStatusCode ?? null) === (domain.redirectStatusCode ?? null);
}

function assertUniqueHosts(domains: readonly { host: string }[]) {
  if (new Set(domains.map((domain) => domain.host)).size !== domains.length) fail("Duplicate domain host");
}

function normalizeSite(input: SiteInput, creating: boolean, existing: readonly DomainDocument[] = []) {
  const defaultLocale = normalizeLocale(input.defaultLocale, creating);
  const supportedLocales = normalizeLocales(input.supportedLocales, defaultLocale);
  const defaultCurrency = typeof input.defaultCurrency === "string" && /^[A-Za-z]{3}$/.test(input.defaultCurrency.trim())
    ? input.defaultCurrency.trim().toLowerCase()
    : fail("Invalid defaultCurrency");
  const rows = input.domains === undefined ? [] : input.domains;
  if (!Array.isArray(rows) || rows.length > 100) return fail("Invalid domains");
  const domains = rows.map((row): NormalizedDomain => {
    if (!row || typeof row !== "object") return fail("Invalid domain");
    const host = typeof row.host === "string" ? normalizeDomainHost(row.host.trim()) : "";
    const current = existing.find(item => row.id === undefined ? item.host === host : item.id === row.id);
    if (row.id !== undefined && !current) return fail("Unknown domain id");
    if (row.revision !== undefined && current?.revision !== row.revision) throw new CmsSiteConflictError("CMS domain revision conflict");
    try {
      return { ...normalizeDomain(row, supportedLocales, current), id: current?.id };
    } catch (error) {
      if (error instanceof CmsValidationError) return fail(error.message);
      throw error;
    }
  });
  assertUniqueHosts(domains);
  const localeRouting = normalizeLocaleRouting(input.localeRouting);
  if (creating) settleDomains([], domains.map(domain => domainRecord(domain, "")), { defaultLocale, localeRouting }, "");
  return {
    remark: input.remark === undefined || input.remark === null ? null : readString(input.remark, "remark", 500, true),
    consent: normalizeConsent(input.consent),
    defaultLocale,
    supportedLocales,
    localeRouting,
    defaultCurrency,
    status: input.status === undefined ? "active" as const : normalizeStatus(input.status),
    domains,
  };
}

function normalizeLocaleRouting(value: unknown): SiteLocaleRouting {
  if (value === undefined || value === null || value === "") return "path";
  const routing = siteLocaleRouting(value);
  if (!routing) fail("Invalid localeRouting");
  return routing;
}

function normalizeLocale(value: unknown, requiredLocale: boolean): string {
  if (!requiredLocale && value === undefined) return "";
  const result = readString(value, "locale", 32).toLowerCase();
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(result)) fail("Invalid locale");
  return result;
}

function normalizeLocales(value: unknown, defaultLocale: string): string[] {
  if (!Array.isArray(value) || !value.length) fail("Invalid supportedLocales");
  if (value.length > 32) fail("Invalid supportedLocales");
  const result = [...new Set(value.map((locale) => normalizeLocale(locale, true)))];
  if (!result.includes(defaultLocale)) fail("supportedLocales must contain defaultLocale");
  return result;
}

function normalizeStatus(value: unknown): CmsRecordStatus {
  if (!isCmsRecordStatus(value)) return fail("Invalid status");
  return value;
}

function readString(value: unknown, field: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string") fail(`Invalid ${field}`);
  const result = value.trim();
  if ((!allowEmpty && !result) || result.length > max) fail(`Invalid ${field}`);
  return result;
}

function readInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value)) fail(`Invalid ${field}`);
  return value as number;
}

function readPositiveInteger(value: unknown, field: string): number {
  const result = readInteger(value, field);
  if (result < 1) fail(`Invalid ${field}`);
  return result;
}

function readConsentGate(value: JsonValue | undefined) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { enabled: false, version: 0 };
  const version = Number((value as { version?: number }).version) || 0;
  return { enabled: version > 0, version };
}

function required<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}

function fail(message: string): never {
  throw new CmsSiteValidationError(message);
}

async function assertAddedLocalesDoNotHideRoutes(database: Database, locales: readonly string[]) {
  for (const locale of locales) {
    const code = locale.trim().toLowerCase();
    if (code.length < 3 || /^[a-z]{2}-[a-z]{2}$/.test(code) || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(code)) continue;
    const prefix = `/${code}`;
    const db = orm(database);
    const row = await db
      .table("paths")
      .selectRaw("path")
      .whereRaw("lower(path) = ? or lower(path) like ?")
      .limitRaw("1")
      .withRaw(
        "paths(path) as (\n         select route_path from cms_pages\n         union all\n         select case when route_prefix = '' then '' when substr(route_prefix, 1, 1) = '/' then route_prefix else '/' || route_prefix end from cms_modules\n       )",
      )
      .statement(prefix, `${prefix}/%`)
      .first<{ path: string }>();
    if (row) fail(`Locale ${code} is already a public path`);
  }
}
