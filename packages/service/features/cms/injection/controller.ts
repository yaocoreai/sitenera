import type { RequestContext } from "../../../common/route/controller.ts";
import { requestSiteHtmlPublication } from "../page/publication.ts";
import { advancePageDocumentGeneration, refreshInjectionsCache } from "../page/service.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { createCmsInjectionService } from "./service.ts";
import { injectionValidator } from "./validator.ts";

export async function listInjections(ctx: RequestContext) {
  const query = ctx.parse(injectionValidator.list, ctx.query, "query");
  return ctx.json(await run(ctx, (injections) => injections.list(query.siteId)));
}

export async function getInjection(ctx: RequestContext) {
  const query = ctx.parse(injectionValidator.get, ctx.query, "query");
  const found = await run(ctx, (injections) => injections.get(query.injectionId));
  if (!found) ctx.fail(404, "cms_injection_not_found", "CMS document injection not found");
  return ctx.json(found);
}

export async function createInjection(ctx: RequestContext) {
  const body = ctx.parse(injectionValidator.create, ctx.body ?? {}, "body");
  const created = await run(ctx, (injections) => injections.create(body.siteId, { ...body }));
  await publishInjectionChange(ctx.app);
  return ctx.json(created);
}

export async function updateInjection(ctx: RequestContext) {
  const body = ctx.parse(injectionValidator.update, ctx.body ?? {}, "body");
  const updated = await run(ctx, (injections) => injections.update(body.injectionId, { ...body }));
  await publishInjectionChange(ctx.app);
  return ctx.json(updated);
}

export async function deleteInjection(ctx: RequestContext) {
  const body = ctx.parse(injectionValidator.delete, ctx.body ?? {}, "body");
  const deleted = await run(ctx, (injections) => injections.delete(body.injectionId, body.expectedRevision));
  await publishInjectionChange(ctx.app);
  return ctx.json(deleted);
}

async function publishInjectionChange(app: RequestContext["app"]) {
  const [database, cache] = await Promise.all([app.database(), app.cache()]);
  await refreshInjectionsCache(database, cache, cmsSiteOwnerId);
  await advancePageDocumentGeneration(cache);
  await requestSiteHtmlPublication(app);
}

async function run<T>(ctx: RequestContext, action: (injections: ReturnType<typeof createCmsInjectionService>) => Promise<T>) {
  try {
    return await action(createCmsInjectionService(await ctx.app.database(), await ctx.app.config()));
  } catch (error) {
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_injection_not_found", error.message);
    if (error instanceof CmsConflictError) ctx.fail(409, "cms_injection_conflict", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_injection_invalid", error.message);
    throw error;
  }
}
