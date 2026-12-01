import { runCacheCommand } from "@platform/cache/clear.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { RequestContext } from "../route/controller.ts";
import { cacheValidator } from "./validator.ts";

export async function listAdminCache(ctx: RequestContext) {
  const query = ctx.parse(cacheValidator.list, ctx.query, "query");
  let keys: readonly string[];
  try {
    keys = await (await ctx.app.cache()).list();
  } catch (error) {
    if (error instanceof Error && error.message === "Cache list is not configured") {
      ctx.fail(503, "cache_list_unavailable", "Cache list is not configured");
    }
    if (error instanceof Error && error.message.includes(" is a link: ")) {
      ctx.fail(409, "cache_list_invalid", error.message);
    }
    throw error;
  }
  const needle = query.key;
  const matched = [...new Set(needle ? keys.filter((key) => key.includes(needle)) : keys)].sort();
  const total = matched.length;
  const pageCount = total === 0 ? 0 : Math.ceil(total / query.pageSize);
  const start = (query.page - 1) * query.pageSize;
  return ctx.json({
    items: matched.slice(start, start + query.pageSize).map((key) => ({ key })),
    total,
    page: query.page,
    pageSize: query.pageSize,
    pageCount,
  });
}

export async function readAdminCache(ctx: RequestContext) {
  const query = ctx.parse(cacheValidator.read, ctx.query, "query");
  const value = await (await ctx.app.cache()).get(query.key);
  if (value === null) ctx.fail(404, "cache_not_found", "Cache entry is missing");
  return ctx.json({ key: query.key, value });
}

export async function deleteAdminCache(ctx: RequestContext) {
  const body = ctx.parse(cacheValidator.delete, ctx.body ?? {}, "body");
  await (await ctx.app.cache()).delete(body.key);
  return ctx.json({ key: body.key, deleted: true as const });
}

export async function deleteAdminCacheBatch(ctx: RequestContext) {
  const body = ctx.parse(cacheValidator.deleteBatch, ctx.body ?? {}, "body");
  const cache = await ctx.app.cache();
  for (const key of body.keys) await cache.delete(key);
  return ctx.json({ deleted: body.keys.length });
}

export async function clearAdminCache(ctx: RequestContext) {
  ctx.parse(cacheValidator.clear, ctx.body ?? {}, "body");
  try {
    return ctx.json(await runCacheCommand({
      action: "clear",
      deployment: ctx.app.platform.deployment,
      environment: ctx.app.platform.environment,
    }));
  } catch (error) {
    failCache(ctx, error);
  }
}

function failCache(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof Error) {
    if (error.message.includes(" is a link: ") || error.message.includes(" is not a file: ")) {
      ctx.fail(409, "cache_clear_invalid", error.message);
    }
    if (
      error.message === "SERVICE_CACHE binding is not configured" ||
      error.message === "SERVICE_CACHE list returned a key without a name" ||
      error.message === "SERVICE_CACHE list returned a repeated cursor" ||
      error.message === "SERVICE_CACHE list did not return a cursor"
    ) {
      ctx.fail(503, "cache_clear_unavailable", error.message);
    }
  }
  throw error;
}
