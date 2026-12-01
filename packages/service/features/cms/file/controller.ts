import type { RequestContext } from "../../../common/route/controller.ts";
import { configuredStaticOverridePaths, publishPathOverrideChange } from "../page/publication.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { createCmsSiteFileService } from "./service.ts";
import { fileValidator } from "./validator.ts";

export async function listSiteFiles(ctx: RequestContext) {
  const query = ctx.parse(fileValidator.list, ctx.query, "query");
  return ctx.json(await run(ctx, (files) => files.list(query.siteId)));
}

export async function resolveSiteFiles(ctx: RequestContext) {
  const body = ctx.parse(fileValidator.resolve, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (files) => files.resolveIds(body.siteId, body.ids)));
}

export async function createSiteFile(ctx: RequestContext) {
  const body = ctx.parse(fileValidator.create, ctx.body ?? {}, "body");
  const { staticOverrideWork, ...created } = await run(ctx, (files) => files.create(body.siteId, { ...body }), configuredStaticOverridePaths(ctx.app));
  const database = await ctx.app.database();
  await publishPathOverrideChange(ctx.app, database, "files", created.siteId, staticOverrideWork);
  return ctx.json(created);
}

export async function updateSiteFile(ctx: RequestContext) {
  const body = ctx.parse(fileValidator.update, ctx.body ?? {}, "body");
  const { staticOverrideWork, ...updated } = await run(ctx, (files) => files.update(body.siteFileId, { ...body }), configuredStaticOverridePaths(ctx.app));
  const database = await ctx.app.database();
  await publishPathOverrideChange(ctx.app, database, "files", updated.siteId, staticOverrideWork);
  return ctx.json(updated);
}

export async function deleteSiteFile(ctx: RequestContext) {
  const body = ctx.parse(fileValidator.delete, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const { staticOverrideWork, ...deleted } = await run(ctx, (files) => files.delete(body.siteFileId, body.expectedRevision), configuredStaticOverridePaths(ctx.app));
  await publishPathOverrideChange(ctx.app, database, "files", cmsSiteOwnerId, staticOverrideWork);
  return ctx.json(deleted);
}

async function run<T>(
  ctx: RequestContext,
  action: (files: ReturnType<typeof createCmsSiteFileService>) => Promise<T>,
  staticPaths?: ReadonlySet<string>,
) {
  try {
    return await action(createCmsSiteFileService(await ctx.app.database(), staticPaths));
  } catch (error) {
    failFile(ctx, error);
  }
}

function failFile(ctx: RequestContext, error: unknown): never {
  if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_file_not_found", error.message);
  if (error instanceof CmsConflictError) ctx.fail(409, "cms_file_conflict", error.message);
  if (error instanceof CmsValidationError) ctx.fail(400, "cms_file_invalid", error.message);
  throw error;
}
