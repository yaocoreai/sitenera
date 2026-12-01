import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { ServiceMode } from "@service/common/app/context.ts";
import type { Translation } from "@service/common/translation/contracts.ts";
import { forgetConfigRecords } from "@service/common/config/service.ts";
import {
  activeEntryPageIds,
  assetCacheKey,
  cmsConfigFrom,
  cmsModuleKindsWithPages,
  cmsSiteConfigKey,
  cmsSiteOwnerId,
  createPublicPageService,
  invalidatePublicFiles,
  linkCacheKey,
  pageSnapshotArchivePrefix,
  publicHostCacheKey,
  publishedSurveyCacheKey,
  readDomainsRecord,
  readSiteRecord,
  refreshConsentCache,
  refreshInjectionsCache,
  refreshManifestCache,
  refreshModuleCatalog,
  refreshPayloadRecords,
  refreshPublicHostCache,
  refreshPublicPathCatalogs,
  refreshPublishedSeo,
  refreshThemeDocuments,
} from "@service/app/maintenance.ts";
import { warmRequests } from "./requests.ts";

export type WarmResult = Readonly<{
  pages: number;
  requests: number;
  hosts: number;
}>;

export type WarmProgress = Readonly<{
  phase: string;
  index: number;
  total: number;
  host?: string;
  path?: string;
}>;

const empty: WarmResult = { pages: 0, requests: 0, hosts: 0 };
const catalogSteps = ["modules", "themes", "hosts", "redirects", "consent", "injections", "manifest", "seo"] as const;
const referencePrefixes = [assetCacheKey(""), linkCacheKey(""), publishedSurveyCacheKey(""), pageSnapshotArchivePrefix] as const;

export async function warmPublicPayload(input: Readonly<{
  database: Database;
  cache: Cache;
  translation: Translation;
  mode: ServiceMode;
  publicStorageBase?: string;
  onProgress?: (progress: WarmProgress) => void;
}>): Promise<WarmResult> {
  const report = input.onProgress ?? (() => undefined);
  const config = cmsConfigFrom(input.database);
  const site = await readSiteRecord(config);
  let catalogIndex = 0;
  const catalog = async (run: () => Promise<void>) => {
    const phase = catalogSteps[catalogIndex];
    catalogIndex += 1;
    if (!phase) return;
    report({ phase, index: catalogIndex, total: catalogSteps.length });
    await run();
  };
  await catalog(() => refreshModuleCatalog(input.database, input.cache));
  await catalog(() => refreshThemeDocuments(input.database, input.cache));
  await catalog(async () => {
    const prefix = publicHostCacheKey("");
    const previous = (await input.cache.list()).flatMap((key) => key.startsWith(prefix) ? [key.slice(prefix.length)] : []);
    await refreshPublicHostCache(input.database, input.cache, cmsSiteOwnerId, previous, { renderedDocuments: false });
  });
  await catalog(() => refreshPublicPathCatalogs(input.database, input.cache));
  await catalog(() => refreshConsentCache(input.database, input.cache, cmsSiteOwnerId));
  await catalog(() => refreshInjectionsCache(input.database, input.cache, cmsSiteOwnerId));
  await catalog(() => refreshManifestCache(input.database, input.cache));
  await catalog(() => refreshPublishedSeo(input.database, input.cache, { renderedDocuments: false }));
  await refreshPayloadRecords(input.database, input.cache, (progress) => report(progress));
  await invalidatePublicFiles(input.database);
  await forgetReferenceCache(input.cache, report);
  report({ phase: "config", index: 1, total: 1 });
  await forgetConfigRecords(input.cache, cmsSiteConfigKey);
  if (!site) return empty;
  const domains = await readDomainsRecord(config);
  const routes = await activeRoutePaths(input.database);
  const requests = warmRequests({
    status: site.value.status,
    defaultLocale: site.value.defaultLocale,
    supportedLocales: site.value.supportedLocales,
    localeRouting: site.value.localeRouting,
    publishedThemeId: site.value.publishedThemeId,
    domains: domains.value.items,
  }, routes, input.mode);
  if (!requests.length) return { ...empty, pages: routes.length };
  const pages = createPublicPageService(input.database, input.cache, input.translation, {
    mode: input.mode,
    snapshots: true,
    rebuildSnapshots: true,
    ...(input.publicStorageBase ? { publicStorageBase: input.publicStorageBase } : {}),
  });
  for (let index = 0; index < requests.length; index += 1) {
    const request = requests[index];
    if (!request) continue;
    report({ phase: "paths", index: index + 1, total: requests.length, host: request.host, path: request.path });
    await pages.get({ host: request.host, path: request.path, origin: `https://${request.host}` });
  }
  return {
    pages: routes.length,
    requests: requests.length,
    hosts: new Set(requests.map((request) => request.host)).size,
  };
}

async function forgetReferenceCache(cache: Cache, report: (progress: WarmProgress) => void) {
  const keys = (await cache.list()).filter((key) => referencePrefixes.some((prefix) => key.startsWith(prefix)));
  if (!keys.length) {
    report({ phase: "references", index: 1, total: 1 });
    return;
  }
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    if (!key) continue;
    report({ phase: "references", index: index + 1, total: keys.length });
    await cache.delete(key);
  }
}

async function activeRoutePaths(database: Database) {
  const kinds = cmsModuleKindsWithPages();
  if (!kinds.length) return [];
  const rows = await database.prepare(
    `select page.id as page_id, page.module_id as module_id, page.route_path as route_path
      from cms_pages page
      join cms_modules module on module.id = page.module_id
      where page.status = 'active' and module.status = 'active' and module.type in (${kinds.map(() => "?").join(", ")})
      order by page.route_path`,
  ).bind(...kinds).all<{ page_id: string; module_id: string; route_path: string }>();
  const active = await activeEntryPageIds(database, rows.results.map((row) => ({ moduleId: row.module_id, pageId: row.page_id })));
  return rows.results.flatMap((row) => active.has(row.page_id) ? [row.route_path] : []);
}
