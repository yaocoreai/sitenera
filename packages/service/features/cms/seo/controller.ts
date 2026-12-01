import { AIError } from "../../../common/ai/service.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { normalizeDomainHost } from "../domain-host.ts";
import { advancePagePathGenerations, pageTargetDocumentKeys, publicPageWarmTargets, readLandingPathConfiguration, refreshPublishedModuleSeo, refreshPublishedSeo, sitemapScanCacheKey } from "../page/service.ts";
import { publishPageSeoChange, requestSiteHtmlPublication } from "../page/publication.ts";
import { invalidatePublicFiles } from "../page/published-files.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { refreshPageSeoBundle } from "../page/record-cache.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { generatePageSeoLocales } from "./generate.ts";
import { createCmsSeoService } from "./service.ts";
import { syncPaginationSource } from "./pagination.ts";
import { seoValidator } from "./validator.ts";

export async function listSeoProfiles(ctx: RequestContext) {
  return ctx.json(createCmsSeoService(await ctx.app.database()).profiles());
}

export async function readSeoSite(ctx: RequestContext) {
  const found = await run(ctx, (seo) => seo.readSite());
  if (!found) ctx.fail(404, "cms_seo_not_found", "CMS SEO template not found");
  return ctx.json(found);
}

export async function updateSeoSite(ctx: RequestContext) {
  const body = ctx.parse(seoValidator.siteUpdate, ctx.body ?? {}, "body");
  const updated = await run(ctx, (seo) => seo.updateSite({ ...body }));
  await refreshPublishedSeo(await ctx.app.database(), await ctx.app.cache());
  await syncPaginationSource(await ctx.app.database(), await ctx.app.translation());
  await requestSiteHtmlPublication(ctx.app);
  return ctx.json(updated);
}

export async function listSeoModules(ctx: RequestContext) {
  return ctx.json(await run(ctx, (seo) => seo.listModules()));
}

export async function saveSeoModule(ctx: RequestContext) {
  const body = ctx.parse(seoValidator.moduleSave, ctx.body ?? {}, "body");
  const saved = await run(ctx, (seo) => seo.saveModule(body.moduleId, { ...body }));
  const [database, cache] = await Promise.all([ctx.app.database(), ctx.app.cache()]);
  if (body.includeInSitemap !== undefined) {
    await Promise.all([invalidatePublicFiles(database), cache.delete(sitemapScanCacheKey(cmsSiteOwnerId))]);
  }
  if (body.content !== undefined || body.productSnippetCheck !== undefined) await refreshPublishedModuleSeo(database, cache);
  if (body.content !== undefined) {
    const targets = await publicPageWarmTargets(database, undefined, { moduleId: body.moduleId });
    await advancePagePathGenerations(cache, pageTargetDocumentKeys(targets));
    await requestSiteHtmlPublication(ctx.app, body.moduleId);
  }
  return ctx.json(saved);
}

export async function listSeoPages(ctx: RequestContext) {
  return ctx.json(await run(ctx, (seo) => seo.listPages()));
}

export async function readSeoPage(ctx: RequestContext) {
  const query = ctx.parse(seoValidator.pageRead, ctx.query, "query");
  return ctx.json(await run(ctx, (seo) => seo.readPage(query.pageId)));
}

export async function readLandingDiagnostics(ctx: RequestContext) {
  const query = ctx.parse(seoValidator.landingDiagnostics, ctx.query, "query");
  const host = normalizeDomainHost(query.host);
  const database = await ctx.app.database();
  const scope = { siteId: query.siteId, host, path: query.path, checkedAt: new Date().toISOString() };
  try {
    const evidence = await readLandingPathConfiguration(database, query.siteId, host, query.path);
    if (evidence.status === "redirect") return ctx.json({ ...scope, status: "redirect", redirect: evidence.redirect });
    if (evidence.status !== "page") return ctx.json({ ...scope, status: evidence.status });
    const { pageId } = evidence.page;
    const { noindex, includeInSitemap } = await run(ctx, (seo) => seo.readPage(pageId));
    return ctx.json({ ...scope, status: "page", pageId, seo: { noindex, includeInSitemap } });
  } catch (error) {
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_seo_invalid", error.message);
    throw error;
  }
}

export async function saveSeoPage(ctx: RequestContext) {
  const body = ctx.parse(seoValidator.pageSave, ctx.body ?? {}, "body");
  const { snapshotWorkMarker, ...saved } = await run(ctx, (seo) => seo.savePage(body.pageId, { ...body }),
    async () => refreshPageSeoBundle(await ctx.app.database(), await ctx.app.cache(), body.pageId));
  await publishPageSeoChange(ctx.app, body.pageId, snapshotWorkMarker);
  return ctx.json(saved);
}

export async function listSeoLocales(ctx: RequestContext) {
  const query = ctx.parse(seoValidator.localeList, ctx.query, "query");
  return ctx.json(await run(ctx, (seo) => seo.listLocales(query.pageId)));
}

export async function saveSeoLocale(ctx: RequestContext) {
  const body = ctx.parse(seoValidator.localeSave, ctx.body ?? {}, "body");
  const { snapshotWorkMarker, publicationLocale, ...saved } = await run(ctx, (seo) => seo.saveLocale(body.pageId, { ...body }),
    async () => refreshPageSeoBundle(await ctx.app.database(), await ctx.app.cache(), body.pageId));
  await publishPageSeoChange(ctx.app, body.pageId, snapshotWorkMarker, publicationLocale);
  return ctx.json(saved);
}

export async function generateSeoLocales(ctx: RequestContext) {
  const body = ctx.parse(seoValidator.localeGenerate, ctx.body ?? {}, "body");
  try {
    return ctx.json(await generatePageSeoLocales(await ctx.app.database(), await ctx.app.ai(), body, await ctx.app.translation()));
  } catch (error) {
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_seo_not_found", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_seo_invalid", error.message);
    if (error instanceof AIError) ctx.fail(400, "cms_seo_invalid", error.message);
    throw error;
  }
}

async function run<T>(ctx: RequestContext, action: (seo: ReturnType<typeof createCmsSeoService>) => Promise<T>, rewriteRejected?: () => Promise<void>) {
  try {
    return await action(createCmsSeoService(await ctx.app.database(), await ctx.app.config()));
  } catch (error) {
    if (rewriteRejected && (error instanceof CmsNotFoundError || error instanceof CmsConflictError)) await rewriteRejected();
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_seo_not_found", error.message);
    if (error instanceof CmsConflictError) ctx.fail(409, "cms_seo_conflict", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_seo_invalid", error.message);
    throw error;
  }
}
