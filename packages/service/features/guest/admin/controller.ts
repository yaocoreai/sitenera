import type { RequestContext } from "../../../common/route/controller.ts";
import { GuestAdminError } from "./errors.ts";
import {
  listGuestAccounts,
  listGuestSessions,
  readGuestActivity,
  revokeGuestAccountSessions,
  revokeGuestSession,
} from "./service.ts";
import { guestAdminValidator } from "./validator.ts";

export async function readGuestActivityRoute(ctx: RequestContext) {
  const query = ctx.parse(guestAdminValidator.activity, ctx.query, "query");
  try {
    return ctx.json(await readGuestActivity(await ctx.app.database(), query));
  } catch (error) {
    failGuest(ctx, error);
  }
}

export async function readGuestAccounts(ctx: RequestContext) {
  const query = ctx.parse(guestAdminValidator.accounts, ctx.query, "query");
  try {
    const page = await listGuestAccounts(await ctx.app.database(), {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      ...(query.keyword ? { keyword: query.keyword } : {}),
    });
    return ctx.json({ ...page, page: query.page, pageSize: query.pageSize });
  } catch (error) {
    failGuest(ctx, error);
  }
}

export async function readGuestSessions(ctx: RequestContext) {
  const query = ctx.parse(guestAdminValidator.sessions, ctx.query, "query");
  try {
    const page = await listGuestSessions(await ctx.app.database(), {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.state ? { state: query.state } : {}),
      ...(query.accountId ? { accountId: query.accountId } : {}),
    });
    return ctx.json({ ...page, page: query.page, pageSize: query.pageSize });
  } catch (error) {
    failGuest(ctx, error);
  }
}

export async function revokeGuestSessionRoute(ctx: RequestContext) {
  const body = ctx.parse(guestAdminValidator.revoke, ctx.body ?? {}, "body");
  try {
    return ctx.json(await revokeGuestSession(ctx.app, body.id));
  } catch (error) {
    failGuest(ctx, error);
  }
}

export async function revokeGuestAccountRoute(ctx: RequestContext) {
  const body = ctx.parse(guestAdminValidator.revoke, ctx.body ?? {}, "body");
  try {
    return ctx.json(await revokeGuestAccountSessions(ctx.app, body.id));
  } catch (error) {
    failGuest(ctx, error);
  }
}

function failGuest(ctx: RequestContext, error: unknown): never {
  if (error instanceof GuestAdminError) ctx.fail(error.status, error.code, error.message);
  throw error;
}
