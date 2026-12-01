import type { RequestContext } from "../../../common/route/controller.ts";
import { forgetSitePageDocuments } from "../page/service.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { createCmsMerchantService } from "./service.ts";
import { merchantValidator } from "./validator.ts";

export async function listMerchantTemplates(ctx: RequestContext) {
  return ctx.json(await run(ctx, (merchant) => merchant.list()));
}

export async function readMerchantTemplate(ctx: RequestContext) {
  const query = ctx.parse(merchantValidator.remove, ctx.query, "query");
  const found = await run(ctx, (merchant) => merchant.read(query.moduleId));
  if (!found) ctx.fail(404, "cms_merchant_not_found", "Merchant template not found");
  return ctx.json(found);
}

export async function saveMerchantTemplate(ctx: RequestContext) {
  const body = ctx.parse(merchantValidator.save, ctx.body ?? {}, "body");
  const saved = await run(ctx, (merchant) => merchant.save(body.moduleId, body.content));
  await forgetSitePageDocuments(await ctx.app.database(), await ctx.app.cache(), undefined, undefined, { publicFilesChanged: false });
  return ctx.json(saved);
}

export async function deleteMerchantTemplate(ctx: RequestContext) {
  const query = ctx.parse(merchantValidator.remove, ctx.query, "query");
  const deleted = await run(ctx, (merchant) => merchant.delete(query.moduleId));
  await forgetSitePageDocuments(await ctx.app.database(), await ctx.app.cache(), undefined, undefined, { publicFilesChanged: false });
  return ctx.json(deleted);
}

export async function exportMerchantFeed(ctx: RequestContext) {
  const query = ctx.parse(merchantValidator.export, ctx.query, "query");
  const file = await run(ctx, async (merchant) => merchant.export(query, await ctx.app.translation()));
  return ctx.file(file.body, { contentType: "application/xml; charset=utf-8", filename: file.filename });
}

async function run<T>(ctx: RequestContext, action: (merchant: ReturnType<typeof createCmsMerchantService>) => Promise<T>) {
  try {
    return await action(createCmsMerchantService(await ctx.app.database(), await ctx.app.config()));
  } catch (error) {
    if (error instanceof CmsConflictError) ctx.fail(409, "cms_merchant_conflict", error.message);
    if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_merchant_not_found", error.message);
    if (error instanceof CmsValidationError) ctx.fail(400, "cms_merchant_invalid", error.message);
    throw error;
  }
}
