import { registerHistoricalAssetTranslationSources } from "../translation-sources.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import { localeRoutingCacheGenerationKey } from "@platform/http/cache-control.ts";
import { log } from "@platform/log/index.ts";
import { forgetConfigRecord } from "../../../common/config/service.ts";
import { defineSchedule } from "../../../common/schedule/service.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import { advancePageDocumentGeneration, forgetCachePrefixes } from "../page/service.ts";
import type { ThemeTranslationCatalog } from "../theme/content-translation.ts";
import { registerMissingOwnerSources, registerMissingThemeSources } from "../theme/missing-sources.ts";
import {
  cmsConfigFrom,
  cmsSiteConfigKey,
  cmsSiteConsentConfigKey,
  cmsSiteDomainsConfigKey,
  cmsSiteLocaleCacheConfigKey,
  cmsSiteTranslationResetConfigKey,
  cmsSiteTranslationSyncConfigKey,
  commitConfigPlans,
  isStaleConfig,
  readSiteRecord,
  siteTranslationGroup,
  type SiteDocument,
  type Versioned,
} from "./document.ts";
import { CmsConflictError } from "../shared.ts";

export const cmsSiteTranslationSchedule = defineSchedule({
  key: "cms.site-translation.reconcile",
  revision: 1,
  cron: "* * * * *",
  replaySafety: "idempotent",
});

export const cmsSiteLocaleCacheSchedule = defineSchedule({
  key: "cms.site-locale-cache.reconcile",
  revision: 1,
  cron: "* * * * *",
  replaySafety: "idempotent",
});

export async function invalidateSiteLocaleCache(cache: Cache) {
  await Promise.all([cmsSiteConfigKey, cmsSiteDomainsConfigKey, cmsSiteConsentConfigKey].map(key => forgetConfigRecord(cache, key)));
  await forgetCachePrefixes(cache, ["host:", "route:", "page-document:", "sitemap-scan:", "merchant-feed:"]);
  await cache.put(localeRoutingCacheGenerationKey, crypto.randomUUID());
}

export async function reconcileSiteLocaleCache(database: Database, cache: Cache) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  const revision = site?.value.localeRoutingRevision ?? site?.value.localeRevision;
  if (revision !== undefined) {
    await publishSiteLocaleCache(database, revision, () => invalidateSiteLocaleCache(cache));
  }
}

export async function publishSiteLocaleCache(database: Database, revision: number, invalidate: () => Promise<void>) {
  const previous = await cmsConfigFrom(database).get(cmsSiteLocaleCacheConfigKey);
  if (typeof previous?.value === "number" && previous.value >= revision) return;
  await invalidate();
  await acknowledgeRevision(database, cmsSiteLocaleCacheConfigKey, revision, previous?.version);
}

export async function syncSiteTranslationLocales(translation: Translation, site: Versioned<SiteDocument>) {
  await translation.setGroupLocales({
    groupKey: siteTranslationGroup,
    sourceLocale: site.value.defaultLocale,
    locales: site.value.supportedLocales.filter(locale => locale.toLowerCase() !== site.value.defaultLocale.toLowerCase()),
    declarationRevision: site.value.localeRevision ?? site.version,
  });
}

export async function dispatchSiteTranslationLocales(database: Database, getTranslation: () => Translation | Promise<Translation>) {
  try {
    await declareCurrentSiteTranslation(database, await getTranslation());
  } catch (error) {
    log.warn({ module: "cms", feature: "site-translation", message: "Site translation locale synchronization pending", error });
  }
}

export async function declareCurrentSiteTranslation(database: Database, translation: Translation) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (site) await syncSiteTranslationLocales(translation, site);
}

export async function finishSiteTranslationReset(database: Database, translation: Translation) {
  const config = cmsConfigFrom(database);
  const reset = await config.get(cmsSiteTranslationResetConfigKey);
  if (typeof reset?.value !== "number") return;
  await translation.clear({ groupKey: siteTranslationGroup, declarationRevision: reset.value });
  try {
    await commitConfigPlans(database, [await config.prepareDelete(cmsSiteTranslationResetConfigKey, "cms-reset", reset.version)]);
  } catch (error) {
    if (!(error instanceof CmsConflictError) && !isStaleConfig(error)) throw error;
  }
}

export async function reconcileSiteTranslations(
  database: Database,
  translation: Translation,
  loadThemeCatalog: () => Promise<ThemeTranslationCatalog>,
  cache?: Cache,
) {
  const config = cmsConfigFrom(database);
  await finishSiteTranslationReset(database, translation);
  const site = await readSiteRecord(config);
  if (!site) return;
  const revision = site.value.localeRevision ?? site.version;
  const previous = await config.get(cmsSiteTranslationSyncConfigKey);
  if (typeof previous?.value === "number" && previous.value >= revision) return;

  await syncSiteTranslationLocales(translation, site);
  if (site.value.supportedLocales.length > 1) {
    await registerMissingOwnerSources(database);
    await registerHistoricalAssetTranslationSources(database);
    await registerMissingThemeSources(database, translation, loadThemeCatalog, true);
    if (cache) await advancePageDocumentGeneration(cache);
  }
  await acknowledgeRevision(database, cmsSiteTranslationSyncConfigKey, revision, previous?.version);
}

async function acknowledgeRevision(database: Database, key: string, revision: number, previousVersion: number | undefined) {
  const config = cmsConfigFrom(database);
  try {
    const plan = await config.prepareSet(key, { value: revision }, "cms", previousVersion ?? 0);
    await commitConfigPlans(database, [plan]);
  } catch (error) {
    if (!(error instanceof CmsConflictError) && !isStaleConfig(error)) throw error;
  }
}
