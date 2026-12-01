import type { RequestContext } from "../../../common/route/controller.ts";
import { refreshPublicHostCache } from "../page/service.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "../shared.ts";
import { createCmsDomainService } from "./service.ts";
import { submitDomainIndexNow } from "./submit.ts";
import { domainValidator } from "./validator.ts";

export async function listDomains(ctx: RequestContext) {
  const query = ctx.parse(domainValidator.list, ctx.query, "query");
  const domains = createCmsDomainService(await ctx.app.database(), await ctx.app.config());
  try {
    const page = await domains.list(query.siteId, {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      keyword: query.keyword,
      canonicalPolicy: query.canonicalPolicy,
    });
    return ctx.json({ items: page.items, page: query.page, pageSize: query.pageSize, total: page.total });
  } catch (error) {
    failDomain(ctx, error);
  }
}

export async function createDomain(ctx: RequestContext) {
  const body = ctx.parse(domainValidator.create, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const domains = createCmsDomainService(database, await ctx.app.config());
  try {
    const domain = await domains.create(body.siteId, { ...body });
    await refreshPublicHostCache(database, await ctx.app.cache(), "site");
    return ctx.json(domain);
  } catch (error) {
    failDomain(ctx, error);
  }
}

export async function updateDomain(ctx: RequestContext) {
  const body = ctx.parse(domainValidator.update, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const domains = createCmsDomainService(database, await ctx.app.config());
  const current = await domains.get(body.domainId);
  try {
    const domain = await domains.update(body.domainId, { ...body });
    if (current) await refreshPublicHostCache(database, await ctx.app.cache(), "site", [current.host, domain.host]);
    return ctx.json(domain);
  } catch (error) {
    failDomain(ctx, error);
  }
}

export async function reorderDomains(ctx: RequestContext) {
  const body = ctx.parse(domainValidator.reorder, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const domains = createCmsDomainService(database, await ctx.app.config());
  try {
    const ordered = await domains.reorder(body.ids);
    await refreshPublicHostCache(database, await ctx.app.cache(), "site");
    return ctx.json(ordered);
  } catch (error) {
    failDomain(ctx, error);
  }
}

export async function submitIndexNow(ctx: RequestContext) {
  const body = ctx.parse(domainValidator.indexNow, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  try {
    return ctx.json(await submitDomainIndexNow(database, body.domainIds, await ctx.app.config()));
  } catch (error) {
    failDomain(ctx, error);
  }
}

export async function deleteDomain(ctx: RequestContext) {
  const body = ctx.parse(domainValidator.delete, ctx.body ?? {}, "body");
  const database = await ctx.app.database();
  const domains = createCmsDomainService(database, await ctx.app.config());
  const current = await domains.get(body.domainId);
  try {
    const deleted = await domains.delete(body.domainId, body.expectedRevision);
    if (current) await refreshPublicHostCache(database, await ctx.app.cache(), "site", [current.host]);
    return ctx.json(deleted);
  } catch (error) {
    failDomain(ctx, error);
  }
}

function failDomain(ctx: RequestContext, error: unknown): never {
  if (error instanceof CmsNotFoundError) ctx.fail(404, "cms_domain_not_found", error.message);
  if (error instanceof CmsConflictError) ctx.fail(409, "cms_domain_conflict", error.message);
  if (error instanceof CmsValidationError) ctx.fail(400, "cms_domain_invalid", error.message);
  throw error;
}
