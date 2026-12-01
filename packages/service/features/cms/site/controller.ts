import { invalidatePublicFiles } from "../page/published-files.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { refreshPublicHostCache } from "../page/service.ts";
import { requestSiteHtmlPublication } from "../page/publication.ts";
import { CmsConflictError, CmsValidationError } from "../shared.ts";
import {
  CmsSiteConflictError,
  CmsSiteValidationError,
  createCmsSiteService,
} from "./service.ts";
import { resolveSiteIcon } from "./icon.ts";
import { publicSiteOrigin } from "./public-origin.ts";
import { invalidateSiteLocaleCache } from "./translation-sync.ts";
import { siteValidator } from "./validator.ts";

export async function readSite(ctx: RequestContext) {
  const sites = createCmsSiteService(await ctx.app.database(), undefined, await ctx.app.config());
  const site = await sites.get();
  if (!site) ctx.fail(404, "cms_site_not_found", "CMS site not found");
  return ctx.json(presentSite(ctx, site));
}

export async function readSiteIcon(ctx: RequestContext) {
  const query = ctx.parse(siteValidator.icon, ctx.query, "query");
  const icon = await resolveSiteIcon(await ctx.app.database(), await ctx.app.storage(), query.color);
  if ("location" in icon) return icon.location.startsWith("/") ? ctx.redirect(302, icon.location) : ctx.redirectExternal(302, icon.location);
  ctx.header("x-content-type-options", "nosniff");
  if (icon.contentType.startsWith("image/svg")) ctx.header("content-security-policy", "default-src 'none'; sandbox");
  if (icon.etag) ctx.header("etag", icon.etag);
  return ctx.file(icon.body, { contentType: icon.contentType, cache: icon.cache });
}

export async function updateSite(ctx: RequestContext) {
  const body = ctx.parse(siteValidator.update, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const sites = createCmsSiteService(
    database,
    () => ctx.app.translation(),
    await ctx.app.config(),
    () => ctx.app.queue(),
  );
  try {
    const site = await sites.update(undefined, body, async (siteId, previousHosts, localeRoutingChanged) => {
      const cache = await ctx.app.cache();
      if (localeRoutingChanged) {
        await invalidatePublicFiles(database);
        return invalidateSiteLocaleCache(cache);
      }
      await refreshPublicHostCache(database, cache, siteId, previousHosts, {
        allDocumentHosts: ctx.app.platform.mode === "development",
      });
    });
    if (!site) ctx.fail(404, "cms_site_not_found", "CMS site not found");
    await requestSiteHtmlPublication(ctx.app);
    return ctx.json(presentSite(ctx, site));
  } catch (error) {
    failSite(ctx, error);
  }
}

function presentSite<T extends { domains: readonly { host: string; canonicalPolicy: string }[] }>(ctx: RequestContext, site: T) {
  const publicOrigin = publicSiteOrigin({
    mode: ctx.app.platform.mode,
    serviceOrigin: ctx.app.configuration.allowedOrigins[0],
    domains: site.domains,
  });
  return publicOrigin ? { ...site, publicOrigin } : site;
}

function failSite(ctx: RequestContext, error: unknown): never {
  if (error instanceof CmsSiteConflictError) ctx.fail(409, "cms_site_conflict", error.message);
  if (error instanceof CmsConflictError) ctx.fail(409, "cms_site_conflict", error.message);
  if (error instanceof CmsSiteValidationError) ctx.fail(400, "cms_site_invalid", error.message);
  if (error instanceof CmsValidationError) ctx.fail(400, "cms_site_invalid", error.message);
  if (error instanceof SyntaxError) ctx.fail(400, "cms_site_invalid", "Invalid JSON");
  throw error;
}
