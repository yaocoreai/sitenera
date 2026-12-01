import type { RequestContext } from "../../../common/route/controller.ts";
import { MemberAdminError } from "./errors.ts";
import {
  listMemberAccounts,
  listMemberSessions,
  readMemberActivity,
  revokeMemberSession,
  setMemberAccountStatus,
} from "./service.ts";
import { memberAdminValidator } from "./validator.ts";

export async function readMemberActivityRoute(ctx: RequestContext) {
  const query = ctx.parse(memberAdminValidator.activity, ctx.query, "query");
  try {
    return ctx.json(await readMemberActivity(await ctx.app.database(), query));
  } catch (error) {
    failMember(ctx, error);
  }
}

export async function readMemberAccounts(ctx: RequestContext) {
  const query = ctx.parse(memberAdminValidator.accounts, ctx.query, "query");
  try {
    const page = await listMemberAccounts(await ctx.app.database(), {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.status ? { status: query.status } : {}),
    });
    return ctx.json({ ...page, page: query.page, pageSize: query.pageSize });
  } catch (error) {
    failMember(ctx, error);
  }
}

export async function readMemberSessions(ctx: RequestContext) {
  const query = ctx.parse(memberAdminValidator.sessions, ctx.query, "query");
  try {
    const page = await listMemberSessions(await ctx.app.database(), {
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
      ...(query.keyword ? { keyword: query.keyword } : {}),
      ...(query.state ? { state: query.state } : {}),
      ...(query.accountId ? { accountId: query.accountId } : {}),
    });
    return ctx.json({ ...page, page: query.page, pageSize: query.pageSize });
  } catch (error) {
    failMember(ctx, error);
  }
}

export async function revokeMemberSessionRoute(ctx: RequestContext) {
  const body = ctx.parse(memberAdminValidator.revoke, ctx.body ?? {}, "body");
  try {
    return ctx.json(await revokeMemberSession(ctx.app, body.id));
  } catch (error) {
    failMember(ctx, error);
  }
}

export async function setMemberStatusRoute(ctx: RequestContext) {
  const body = ctx.parse(memberAdminValidator.status, ctx.body ?? {}, "body");
  try {
    return ctx.json(await setMemberAccountStatus(ctx.app, body.id, body.status));
  } catch (error) {
    failMember(ctx, error);
  }
}

function failMember(ctx: RequestContext, error: unknown): never {
  if (error instanceof MemberAdminError) ctx.fail(error.status, error.code, error.message);
  throw error;
}
