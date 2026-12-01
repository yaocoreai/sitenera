import { paginationPath } from "@platform/http/pagination-url.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { AppContext, ServiceConfiguration } from "../../../common/app/context.ts";
import type { JobPublisher } from "../../../common/queue/model/contracts.ts";
import { log } from "@platform/log/index.ts";
import { cmsConfigFrom, cmsSiteOwnerId, readDomainsRecord } from "../site/document.ts";
import { enqueuePageHtmlPublication, enqueuePageHtmlWarm, enqueueSiteHtmlPublication, pageHtmlWarmAddress } from "./html-warm.ts";
import { invalidatePublicFiles } from "./published-files.ts";
import { refreshEntryRecord, refreshPageLocale, refreshPageRecord, refreshPageSeoBundle, refreshPageSeoLocale } from "./record-cache.ts";
import { advancePagePathGenerations, findActiveStaticPageAddresses, forgetSitePageDocuments, pageTargetDocumentKeys, publicPageWarmTargets, readLandingPathConfiguration, refreshPublicPathCatalogs, sitemapScanCacheKey } from "./service.ts";
import { markPageSnapshotWorkApplied } from "./snapshot-work.ts";
import { completeStaticOverrideWork, type StaticOverrideWork } from "./static-override-work.ts";
import { automaticStaticOrigins, readStaticOriginRoutes } from "./static-origin-routes.ts";

type PagePublicationChange =
  | { kind: "seo"; pageId: string; locale?: string }
  | { kind: "content"; pageId: string; entryId?: string }
  | { kind: "locale-content"; pageId: string; locale: string };
type PagePublicationTargets = readonly { url: string; locale: string }[];

export async function refreshPagePublication(database: Database, cache: Cache, change: PagePublicationChange, targets?: PagePublicationTargets) {
  const { pageId, kind } = change;
  const locale = kind === "content" ? undefined : change.locale;
  const [addresses] = await Promise.all([
    targets ?? publicPageWarmTargets(database, undefined, { pageId, locale }),
    refreshPagePublicationRecords(database, cache, change),
  ]);
  const [generation] = await Promise.all([
    advancePagePathGenerations(cache, pageTargetDocumentKeys(addresses)),
    ...(!locale ? [cache.delete(sitemapScanCacheKey(cmsSiteOwnerId)), invalidatePublicFiles(database)] : []),
  ]);
  return { targets: addresses, generation };
}

async function refreshPagePublicationRecords(database: Database, cache: Cache, change: PagePublicationChange) {
  if (change.kind === "seo") return change.locale
    ? refreshPageSeoLocale(database, cache, change.pageId, change.locale)
    : refreshPageSeoBundle(database, cache, change.pageId);
  if (change.kind === "locale-content") return refreshPageLocale(database, cache, change.pageId, change.locale);
  if (change.entryId) await refreshEntryRecord(database, cache, change.entryId);
  await refreshPageRecord(database, cache, change.pageId);
}

export async function publishPageSeoChange(app: AppContext, pageId: string, marker: string, locale?: string) {
  const [database, cache] = await Promise.all([app.database(), app.cache()]);
  const { targets, generation } = await refreshPagePublication(database, cache, { kind: "seo", pageId, locale });
  await markPageSnapshotWorkApplied(cache, marker);
  await requestPageHtmlPublication(app, cache, targets, generation);
}

export async function requestPageHtmlPublication(app: AppContext, cache: Cache, targets: PagePublicationTargets, generation?: string) {
  if (app.platform?.mode !== "production" || !targets.length) return;
  try {
    const { staticDocumentUrls, allowedOrigins } = app.configuration;
    const staticUrls = new Set(staticDocumentUrls);
    const origins = automaticStaticOrigins(app.configuration);
    const publishes = (target: PagePublicationTargets[number]) => staticUrls.has(target.url) || origins.includes(new URL(target.url).origin);
    let queue: ReturnType<AppContext["jobPublisher"]> | undefined;
    const openQueue = () => queue ??= app.jobPublisher();
    await enqueuePageHtmlPublication(openQueue, targets.filter(publishes), allowedOrigins, generation);
    await enqueuePageHtmlWarm(cache, openQueue, targets.filter(target => !publishes(target)), allowedOrigins);
  } catch (error) {
    log.warn({ module: "cms", feature: "page-html-publication", message: "Could not queue page HTML after save", error });
  }
}

export async function requestSiteHtmlPublication(app: AppContext, moduleId?: string) {
  if (app.platform?.mode !== "production" || (!app.configuration.staticDocumentUrls?.length && !automaticStaticOrigins(app.configuration).length)) return;
  try {
    await enqueueSiteHtmlPublication(await app.jobPublisher(), moduleId);
  } catch (error) {
    log.warn({ module: "cms", feature: "page-html-publication", message: "Could not queue site HTML after save", error });
  }
}

export function configuredStaticOverridePaths(app: AppContext) {
  const { staticDocumentUrls, allowedOrigins, retireObsoleteStaticDocument } = app.configuration;
  if (app.platform?.mode !== "production" || !retireObsoleteStaticDocument) return;
  if (automaticStaticOrigins(app.configuration).length) return new Set(["*"]);
  if (!staticDocumentUrls?.length) return;
  return new Set(staticDocumentUrls.flatMap(address => {
    const url = pageHtmlWarmAddress(address, allowedOrigins);
    return url ? [url.pathname] : [];
  }));
}

export async function publishPathOverrideChange(app: AppContext, database: Database, catalog: StaticOverrideWork["catalog"],
  siteId: string | undefined, work: StaticOverrideWork | undefined) {
  if (!work) {
    const cache = await app.cache();
    await refreshPublicPathCatalogs(database, cache, catalog);
    if (siteId) await forgetSitePageDocuments(database, cache, siteId, undefined, { publicFilesChanged: false });
    return;
  }
  try {
    await applyStaticOverrideWork(database, await app.cache(), app.configuration, () => app.jobPublisher(), work);
    await completeStaticOverrideWork(database, work);
  } catch (error) {
    log.warn({ module: "cms", feature: "page-html-publication", message: "Static route publication will retry", error });
  }
}

export async function applyStaticOverrideWork(database: Database, cache: Cache, configuration: ServiceConfiguration,
  openQueue: () => Promise<JobPublisher>, work: StaticOverrideWork) {
  await refreshPublicPathCatalogs(database, cache, work.catalog);
  await forgetSitePageDocuments(database, cache, cmsSiteOwnerId, undefined, { publicFilesChanged: false });
  if (!configuration.retireObsoleteStaticDocument) return;
  const configured = [...new Set([...(configuration.staticDocumentUrls ?? []), ...await readStaticOriginRoutes(database, configuration)])];
  if (!configured.length) return;
  const paths = work.scopes;
  const domainHosts = paths.some(override => override.domainId)
    ? new Map((await readDomainsRecord(cmsConfigFrom(database))).value.items.map(domain => [domain.id, domain.host]))
    : undefined;
  const urls = new Map<string, URL>();
  for (const address of configured) {
    const url = pageHtmlWarmAddress(address, configuration.allowedOrigins);
    if (!url) continue;
    for (const override of paths) {
      if ((override.host && override.host !== url.hostname) ||
          (override.domainId && domainHosts?.get(override.domainId) !== url.hostname)) continue;
      if (url.pathname === override.path) urls.set(url.href, url);
      if (paginationPath(override.path)?.base === url.pathname) {
        urls.set(url.href, url);
        const variant = new URL(url);
        variant.pathname = override.path;
        urls.set(variant.href, variant);
      }
    }
  }
  if (!urls.size) return;
  const addresses = [...urls.values()];
  await advancePagePathGenerations(cache, pageTargetDocumentKeys(addresses.map(url => ({ url: url.href }))));
  await retireObsoleteStaticPageRoutes(database, cache, { ...configuration, staticDocumentUrls: [...urls.keys()] });
  const active = await findActiveStaticPageAddresses(database, addresses);
  if (!active.size) return;
  const hosts = [...new Set(addresses.map(url => url.hostname))];
  await enqueuePageHtmlPublication(openQueue, await publicPageWarmTargets(database, hosts, { addresses: active }), configuration.allowedOrigins);
}

export async function retireObsoleteStaticPageRoutes(database: Database, cache: Cache, configuration: ServiceConfiguration) {
  const { allowedOrigins, staticDocumentUrls, retireObsoleteStaticDocument } = configuration;
  if (!retireObsoleteStaticDocument) return;
  const urls = (staticDocumentUrls ?? []).map(address => new URL(address)).filter(url => allowedOrigins.includes(url.origin));
  const active = urls.length > 1 ? await findActiveStaticPageAddresses(database, urls) : undefined;
  for (const url of urls) {
    if (active?.has(url.href)) continue;
    await retireObsoleteStaticDocument(url, async () => {
      const route = await readLandingPathConfiguration(database, cmsSiteOwnerId, url.hostname, url.pathname);
      if (route.status === "page") return false;
      await advancePagePathGenerations(cache, pageTargetDocumentKeys([{ url: url.href }]));
      return true;
    });
  }
}
