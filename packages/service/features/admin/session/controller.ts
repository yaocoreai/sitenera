import { clearAuthCookie, setAccessCookie, setRefreshCookie } from "../../../common/auth/cookie.ts";
import { readAuthClient } from "../../../common/auth/client.ts";
import { failAuth } from "../../../common/auth/failure.ts";
import { requirePrincipal } from "../../../common/auth/principal.ts";
import {
  authAccessCookieName,
  authRefreshCookieName,
  isAppClientType,
} from "../../../common/auth/policy.ts";
import { adminRealm } from "../realm.ts";
import {
  listAdminSessions as listSessions,
  loginAdmin,
  logoutAdmin,
  readAdminSession as readCurrent,
  refreshAdminSession,
  revokeAdminSession as revokeSession,
} from "./service.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { adminSessionValidator } from "./validator.ts";

export async function createAdminSession(ctx: RequestContext) {
  const body = ctx.parse(adminSessionValidator.create, ctx.body, "body");
  try {
    const issued = await loginAdmin(ctx.app, { ...body, ...readAuthClient(ctx) });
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

export async function readAdminSession(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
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

export async function deleteAdminSession(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  try {
    await logoutAdmin(ctx.app, principal);
    clearAdminCookies(ctx);
    return ctx.json({ loggedOut: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function listAdminSessions(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  try {
    const listed = await listSessions(ctx.app, principal);
    return ctx.json({
      sessions: listed.sessions.map(({ accountId, ...session }) => ({
        ...session,
        adminId: accountId,
      })),
    });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function revokeAdminSession(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  const body = ctx.parse(adminSessionValidator.revoke, ctx.body, "body");
  try {
    await revokeSession(ctx.app, principal, body.sessionId);
    if (body.sessionId === principal.sessionId) clearAdminCookies(ctx);
    return ctx.json({ revoked: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function refreshAdmin(ctx: RequestContext) {
  const body = ctx.parse(adminSessionValidator.refresh, ctx.body ?? {}, "body");
  const refreshToken = body.refreshToken
    ?? ctx.cookie.get(authRefreshCookieName(ctx.app.platform.appName, adminRealm.audience));
  if (!refreshToken) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  try {
    const issued = await refreshAdminSession(ctx.app, refreshToken);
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

function clearAdminCookies(ctx: RequestContext) {
  const appName = ctx.app.platform.appName;
  clearAuthCookie(ctx.cookie, authAccessCookieName(appName, adminRealm.audience));
  clearAuthCookie(ctx.cookie, authRefreshCookieName(appName, adminRealm.audience));
}

function issuedTokens(clientType: string, accessToken: string, refreshToken: string, accessExpiresAt: string) {
  return isAppClientType(clientType)
    ? { accessToken, refreshToken, accessExpiresAt }
    : {};
}

function refreshedTokens(clientType: string, accessToken: string, accessExpiresAt: string) {
  return isAppClientType(clientType) ? { accessToken, accessExpiresAt } : {};
}
