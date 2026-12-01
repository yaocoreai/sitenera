import type { RequestContext } from "../../../common/route/controller.ts";
import { configuredStaticOverridePaths, publishPathOverrideChange } from "../page/publication.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { createCmsRedirectService } from "./service.ts";
import { redirectValidator } from "./validator.ts";

export async function listRedirects(ctx: RequestContext) {
  const query = ctx.parse(redirectValidator.list, ctx.query, "query");
  const redirects = createCmsRedirectService(await ctx.app.database());
  try {
    const page = await redirects.list(query.siteId, {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      host: query.host,
      fromPath: query.fromPath,
    });
    return ctx.json({ items: page.items, page: query.page, pageSize: query.pageSize, total: page.total });
  } catch (error) {
    failRedirect(ctx, error);
  }
}

export async function createRedirect(ctx: RequestContext) {
  const body = ctx.parse(redirectValidator.create, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const redirects = createCmsRedirectService(database, configuredStaticOverridePaths(ctx.app));
  try {
    const { staticOverrideWork, ...created } = await redirects.create(body.siteId, { ...body });
    await publishPathOverrideChange(ctx.app, database, "redirects", created.siteId, staticOverrideWork);
    return ctx.json(created);
  } catch (error) {
    failRedirect(ctx, error);
  }
}

export async function updateRedirect(ctx: RequestContext) {
  const body = ctx.parse(redirectValidator.update, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const redirects = createCmsRedirectService(database, configuredStaticOverridePaths(ctx.app));
  try {
    const { staticOverrideWork, ...updated } = await redirects.update(body.redirectId, { ...body });
    await publishPathOverrideChange(ctx.app, database, "redirects", updated.siteId, staticOverrideWork);
    return ctx.json(updated);
  } catch (error) {
    failRedirect(ctx, error);
  }
}

export async function deleteRedirect(ctx: RequestContext) {
  const body = ctx.parse(redirectValidator.delete, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const redirects = createCmsRedirectService(database, configuredStaticOverridePaths(ctx.app));
  try {
    const { staticOverrideWork, ...deleted } = await redirects.delete(body.redirectId, body.expectedRevision);
    await publishPathOverrideChange(ctx.app, database, "redirects", cmsSiteOwnerId, staticOverrideWork);
    return ctx.json(deleted);
  } catch (error) {
    failRedirect(ctx, error);
  }
}

function failRedirect(ctx: RequestContext, error: unknown): never {
  if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_redirect_not_found", error.message);
  if (error instanceof CmsConflictError) ctx.fail(409, "cms_redirect_conflict", error.message);
  if (error instanceof CmsValidationError) ctx.fail(400, "cms_redirect_invalid", error.message);
  throw error;
}
