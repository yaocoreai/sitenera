import type { RequestContext } from "../../../common/route/controller.ts";
import { forgetSitePageDocuments, refreshManifestCache } from "../page/service.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { createCmsManifestService } from "./service.ts";
import { manifestValidator } from "./validator.ts";

export async function listManifests(ctx: RequestContext) {
  const query = ctx.parse(manifestValidator.list, ctx.query, "query");
  return ctx.json(await run(ctx, (manifests) => manifests.list(query.siteId, query)));
}

export async function createManifest(ctx: RequestContext) {
  const body = ctx.parse(manifestValidator.create, ctx.body ?? {}, "body");
  const created = await run(ctx, (manifests) => manifests.create(body.siteId, { ...body }));
  const database = await ctx.app.database();
  const cache = await ctx.app.cache();
  await refreshManifestCache(database, cache);
  await forgetSitePageDocuments(database, cache, undefined, undefined, { publicFilesChanged: false });
  return ctx.json(created);
}

export async function updateManifest(ctx: RequestContext) {
  const body = ctx.parse(manifestValidator.update, ctx.body ?? {}, "body");
  const updated = await run(ctx, (manifests) => manifests.update(body.templateId, { ...body }));
  const database = await ctx.app.database();
  const cache = await ctx.app.cache();
  await refreshManifestCache(database, cache);
  await forgetSitePageDocuments(database, cache, undefined, undefined, { publicFilesChanged: false });
  return ctx.json(updated);
}

export async function deleteManifest(ctx: RequestContext) {
  const body = ctx.parse(manifestValidator.delete, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const deleted = await run(ctx, (manifests) => manifests.delete(body.templateId, body.expectedRevision));
  const cache = await ctx.app.cache();
  await refreshManifestCache(database, cache);
  await forgetSitePageDocuments(database, cache, undefined, undefined, { publicFilesChanged: false });
  return ctx.json(deleted);
}

async function run<T>(ctx: RequestContext, action: (manifests: ReturnType<typeof createCmsManifestService>) => Promise<T>) {
  try {
    return await action(createCmsManifestService(await ctx.app.database(), await ctx.app.config()));
  } catch (error) {
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_manifest_not_found", error.message);
    if (error instanceof CmsConflictError) ctx.fail(409, "cms_manifest_conflict", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_manifest_invalid", error.message);
    throw error;
  }
}
