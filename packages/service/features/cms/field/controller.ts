import { publishCommittedEntryLists } from "../entry/list-publication.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { refreshModuleCatalog } from "../module/service.ts";
import { advancePageDocumentGeneration, forgetSitePageDocuments } from "../page/service.ts";
import { requestSiteHtmlPublication } from "../page/publication.ts";
import { refreshEntryRecord } from "../page/record-cache.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { fieldValidator } from "./validator.ts";
import { cmsSiteOwnerId } from "../site/document.ts";
import { findEntityEntries } from "../entry/entity-lookup.ts";
import { syncEntityEntryTranslation } from "../entry/entity-translation-sync.ts";
import { readFixedOwnerValues, saveFixedOwnerValues } from "../entry/fixed-owner-service.ts";
import { listAdminDefinitions } from "./fixed-definitions.ts";

export async function readFixedValues(ctx: RequestContext) {
  const query = ctx.parse(fieldValidator.fixedRead, ctx.query, "query");
  try {
    return ctx.json(await readFixedOwnerValues(await ctx.app.database(), query, await ctx.app.translation(), await ctx.app.cache()));
  } catch (error) { failField(ctx, error); }
}

export async function saveFixedValues(ctx: RequestContext) {
  const body = ctx.parse(fieldValidator.fixedSave, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  try {
    const saved = await saveFixedOwnerValues(database, body, await ctx.app.cache());
    const cache = await ctx.app.cache();
    if (body.ownerType === "siteModule") await refreshModuleCatalog(database, cache);
    if (body.ownerType === "siteModuleEntry") {
      const location = (await findEntityEntries(database, [body.ownerId])).get(body.ownerId);
      try {
        if (location) await syncEntityEntryTranslation(database, await ctx.app.translation(), location.moduleKey, body.ownerId);
      } catch {
      }
      if (location) await publishCommittedEntryLists(ctx.app, location.moduleId);
      else await refreshEntryRecord(database, cache, body.ownerId);
    } else {
      if (body.ownerType === "site") await advancePageDocumentGeneration(cache);
      else await forgetSitePageDocuments(database, cache, cmsSiteOwnerId, undefined, { payloadChanged: true, publicFilesChanged: false });
      await requestSiteHtmlPublication(ctx.app);
    }
    return ctx.json({ revision: saved.revision });
  } catch (error) {
    if (error instanceof CmsConflictError || error instanceof CmsNotFoundError) {
      const rejectedCache = await ctx.app.cache();
      if (body.ownerType === "siteModule") await refreshModuleCatalog(database, rejectedCache);
      if (body.ownerType === "siteModuleEntry") await refreshEntryRecord(database, rejectedCache, body.ownerId);
    }
    failField(ctx, error);
  }
}

export async function listDefinitions(ctx: RequestContext) {
  const query = ctx.parse(fieldValidator.definitionList, ctx.query, "query");
  const database = await ctx.app.database();
  try {
    const result = await listAdminDefinitions(database, pageInput(query));
    return ctx.json({ ...result, page: query.page, pageSize: query.pageSize });
  } catch (error) { failField(ctx, error); }
}

function pageInput(query: Readonly<{ page: number; pageSize: number }>) {
  return {
    ...query,
    offset: (query.page - 1) * query.pageSize,
    limit: query.pageSize,
  };
}

function failField(ctx: RequestContext, error: unknown): never {
  if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_field_not_found", error.message);
  if (error instanceof CmsConflictError) ctx.fail(409, "cms_field_conflict", error.message);
  if (error instanceof CmsValidationError) ctx.fail(400, "cms_field_invalid", error.message);
  if (error instanceof SyntaxError) ctx.fail(400, "cms_field_invalid", "Invalid JSON");
  throw error;
}
