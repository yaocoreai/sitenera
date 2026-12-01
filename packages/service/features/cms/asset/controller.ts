import type { RequestContext } from "../../../common/route/controller.ts";
import { requestSiteHtmlPublication } from "../page/publication.ts";
import { assetCacheKey, assetPublicationGenerationKey } from "../page/ref-type.ts";
import { advancePageDocumentGeneration } from "../page/service.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { assetDirectoryDrivers, assetProviders } from "./providers.ts";
import { createCmsAssetService } from "./service.ts";
import { assetValidator } from "./validator.ts";

export async function listAssetProviders(ctx: RequestContext) {
  return ctx.json({ providers: assetProviders, directoryDrivers: assetDirectoryDrivers });
}

export async function listAssetSources(ctx: RequestContext) {
  const query = ctx.parse(assetValidator.sourceList, ctx.query, "query");
  return ctx.json(await run(ctx, (assets) => assets.listSources(query.siteId, query.status)));
}

export async function countAssetSources(ctx: RequestContext) {
  const query = ctx.parse(assetValidator.sourceCount, ctx.query, "query");
  return ctx.json(await run(ctx, (assets) => assets.countAssets(query.siteId)));
}

export async function browseAssetSource(ctx: RequestContext) {
  const query = ctx.parse(assetValidator.browse, ctx.query, "query");
  return ctx.json(await run(ctx, (assets) => assets.browse(query.sourceId, { ...query })));
}

export async function issueAssetUploadTicket(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.uploadTicket, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (assets) => assets.issueUploadTicket(body.sourceId, { ...body })));
}

export async function ensureStorageAsset(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.storageEnsure, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (assets) => assets.ensureStorage({ ...body })));
}

export async function updateStorageAsset(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.storageUpdate, ctx.body ?? {}, "body");
  const updated = await run(ctx, (assets) => assets.updateStorage({ ...body }));
  await forgetAssetPublication(ctx, updated.extensionId);
  return ctx.json(updated);
}

export async function deleteStorageAsset(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.storageDelete, ctx.body ?? {}, "body");
  const deleted = await run(ctx, (assets) => assets.deleteStorage({ ...body }));
  await forgetAssetPublication(ctx, deleted.id);
  return ctx.json(deleted);
}

export async function createAssetDirectory(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.directoryCreate, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (assets) => assets.createDirectory(body.sourceId, { ...body })));
}

export async function updateAssetDirectory(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.directoryUpdate, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (assets) => assets.updateDirectory(body.directoryId, { ...body })));
}

export async function deleteAssetDirectory(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.directoryDelete, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (assets) => assets.deleteDirectory(body.directoryId, body.expectedRevision)));
}

export async function createAssetExtension(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.extensionCreate, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (assets) => assets.createExtension(body.sourceId, { ...body })));
}

export async function readAssetExtension(ctx: RequestContext) {
  const query = ctx.parse(assetValidator.extensionRead, ctx.query, "query");
  return ctx.json(await run(ctx, (assets) => assets.readExtension(query.extensionId)));
}

export async function updateAssetExtension(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.extensionUpdate, ctx.body ?? {}, "body");
  const updated = await run(ctx, (assets) => assets.updateExtension(body.extensionId, { ...body }));
  await forgetAssetPublication(ctx, updated.extensionId);
  return ctx.json(updated);
}

export async function deleteAssetExtension(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.extensionDelete, ctx.body ?? {}, "body");
  const deleted = await run(ctx, (assets) => assets.deleteExtension(body.extensionId, body.expectedRevision));
  await forgetAssetPublication(ctx, deleted.id);
  return ctx.json(deleted);
}

export async function resolveEditorAssets(ctx: RequestContext) {
  const body = ctx.parse(assetValidator.resolve, ctx.body ?? {}, "body");
  return ctx.json(await run(ctx, (assets) => assets.resolveEditor(body.siteId, { ...body })));
}

async function forgetAssetPublication(ctx: RequestContext, assetId: string) {
  const cache = await ctx.app.cache();
  await Promise.all([
    cache.put(assetPublicationGenerationKey(assetId), crypto.randomUUID()),
    cache.delete(assetCacheKey(assetId, ctx.app.configuration.publicStorageBase ?? "")),
  ]);
  await advancePageDocumentGeneration(cache);
  await requestSiteHtmlPublication(ctx.app);
}

async function service(ctx: RequestContext) {
  return createCmsAssetService(await ctx.app.database(), await ctx.app.storage(), await ctx.app.cache(), {
    ...(ctx.app.configuration.publicStorageBase
      ? { publicStorageBase: ctx.app.configuration.publicStorageBase }
      : {}),
  });
}

async function run<T>(ctx: RequestContext, action: (assets: Awaited<ReturnType<typeof service>>) => Promise<T>) {
  try {
    return await action(await service(ctx));
  } catch (error) {
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_asset_not_found", error.message);
    if (error instanceof CmsConflictError) ctx.fail(409, "cms_asset_conflict", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_asset_invalid", error.message);
    throw error;
  }
}
