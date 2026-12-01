import { clearAuthCookie, setAccessCookie, setRefreshCookie } from "../../../common/auth/cookie.ts";
import { readAuthClient } from "../../../common/auth/client.ts";
import { failAuth } from "../../../common/auth/failure.ts";
import { requirePrincipal } from "../../../common/auth/principal.ts";
import {
  authAccessCookieName,
  authRefreshCookieName,
  isAppClientType,
} from "../../../common/auth/policy.ts";
import { memberRealm } from "../realm.ts";
import {
  listMemberSessions as listSessions,
  loginMember,
  logoutMember,
  readMemberSession as readCurrent,
  refreshMemberSession,
  revokeMemberSession as revokeSession,
} from "./service.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { memberSessionValidator } from "./validator.ts";

export async function createMemberSession(ctx: RequestContext) {
  const body = ctx.parse(memberSessionValidator.create, ctx.body, "body");
  try {
    const issued = await loginMember(ctx.app, { ...body, ...readAuthClient(ctx) });
    setAccessCookie(ctx.cookie, issued.accessCookieName, issued.accessToken);
    setRefreshCookie(ctx.cookie, issued.refreshCookieName, issued.refreshToken);
    return ctx.json({
      user: issued.user,
      session: issued.session,
      ...issuedTokens(issued.clientType, issued.accessToken, issued.refreshToken, issued.accessExpiresAt),
    });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function readMemberSession(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, memberRealm);
  try {
    const current = await readCurrent(ctx.app, principal);
    if (!current || !("user" in current)) {
      ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
    }
    return ctx.json(current);
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function deleteMemberSession(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, memberRealm);
  try {
    await logoutMember(ctx.app, principal);
    clearMemberCookies(ctx);
    return ctx.json({ loggedOut: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function listMemberSessions(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, memberRealm);
  try {
    return ctx.json(await listSessions(ctx.app, principal));
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function revokeMemberSession(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, memberRealm);
  const body = ctx.parse(memberSessionValidator.revoke, ctx.body, "body");
  try {
    await revokeSession(ctx.app, principal, body.sessionId);
    if (body.sessionId === principal.sessionId) clearMemberCookies(ctx);
    return ctx.json({ revoked: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function refreshMember(ctx: RequestContext) {
  const body = ctx.parse(memberSessionValidator.refresh, ctx.body ?? {}, "body");
  const refreshToken = body.refreshToken
    ?? ctx.cookie.get(authRefreshCookieName(ctx.app.platform.appName, memberRealm.audience));
  if (!refreshToken) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  try {
    const issued = await refreshMemberSession(ctx.app, refreshToken);
    if (!issued) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
    setAccessCookie(ctx.cookie, issued.accessCookieName, issued.accessToken);
    return ctx.json({
      user: issued.user,
      session: issued.session,
      ...refreshedTokens(issued.clientType, issued.accessToken, issued.accessExpiresAt),
    });
  } catch (error) {
    failAuth(ctx, error);
  }
}

function clearMemberCookies(ctx: RequestContext) {
  const appName = ctx.app.platform.appName;
  clearAuthCookie(ctx.cookie, authAccessCookieName(appName, memberRealm.audience));
  clearAuthCookie(ctx.cookie, authRefreshCookieName(appName, memberRealm.audience));
}

function issuedTokens(clientType: string, accessToken: string, refreshToken: string, accessExpiresAt: string) {
  return isAppClientType(clientType)
    ? { accessToken, refreshToken, accessExpiresAt }
    : {};
}

function refreshedTokens(clientType: string, accessToken: string, accessExpiresAt: string) {
  return isAppClientType(clientType) ? { accessToken, accessExpiresAt } : {};
}
