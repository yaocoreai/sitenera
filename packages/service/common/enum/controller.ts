import { ServiceFailure } from "@platform/http/failure.ts";
import type { RequestContext } from "../route/controller.ts";
import { EnumConflictError, EnumValidationError } from "./service.ts";
import { enumValidator } from "./validator.ts";

export async function getEnum(ctx: RequestContext) {
  const query = ctx.parse(enumValidator.query, ctx.query, "query");
  try {
    const catalog = await (await ctx.app.enum()).listPublic(query.key, enumParent(query), query.rootsOnly ?? false);
    if (!catalog) ctx.fail(404, "enum_not_found", "Enum catalog is missing");
    return ctx.json(catalog);
  } catch (error) {
    failEnum(ctx, error);
  }
}

export async function listAdminEnums(ctx: RequestContext) {
  const query = ctx.parse(enumValidator.list, ctx.query, "query");
  const enums = await ctx.app.enum();
  try {
    return ctx.json(await enums.listCatalogs(query.page, query.pageSize, {
      key: query.key,
      visibility: query.visibility,
    }));
  } catch (error) {
    failEnum(ctx, error);
  }
}

export async function readAdminEnumOverview(ctx: RequestContext) {
  try {
    return ctx.json(await (await ctx.app.enum()).overview());
  } catch (error) {
    failEnum(ctx, error);
  }
}

export async function readAdminEnum(ctx: RequestContext) {
  const query = ctx.parse(enumValidator.read, ctx.query, "query");
  try {
    const catalog = await (await ctx.app.enum()).getCatalog(query.key);
    if (!catalog) ctx.fail(404, "enum_not_found", "Enum catalog is missing");
    return ctx.json(catalog);
  } catch (error) {
    failEnum(ctx, error);
  }
}

export async function listAdminEnumItems(ctx: RequestContext) {
  const query = ctx.parse(enumValidator.query, ctx.query, "query");
  try {
    const catalog = await (await ctx.app.enum()).list(query.key, enumParent(query), query.rootsOnly ?? false);
    if (!catalog) ctx.fail(404, "enum_not_found", "Enum catalog is missing");
    return ctx.json(catalog);
  } catch (error) {
    failEnum(ctx, error);
  }
}

export async function updateAdminEnum(ctx: RequestContext) {
  const body = ctx.parse(enumValidator.update, ctx.body ?? {}, "body");
  try {
    return ctx.json(await (await ctx.app.enum()).setCatalog({
      key: body.key,
      visibility: body.visibility,
      expectedRevision: body.expectedRevision,
      actor: adminActor(ctx),
    }));
  } catch (error) {
    failEnum(ctx, error);
  }
}

function enumParent(query: { parentKey?: string; parentCode?: string }) {
  return query.parentKey !== undefined && query.parentCode !== undefined
    ? { key: query.parentKey, code: query.parentCode }
    : undefined;
}

function adminActor(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
  return auth.user.account ?? auth.accountId;
}

function failEnum(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof EnumValidationError) ctx.fail(400, "enum_invalid", error.message);
  if (error instanceof EnumConflictError) ctx.fail(409, "enum_conflict", error.message);
  throw error;
}
