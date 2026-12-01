import { clearAuthCookie, setAccessCookie, setRefreshCookie } from "../../../common/auth/cookie.ts";
import { readAuthClient } from "../../../common/auth/client.ts";
import { failAuth } from "../../../common/auth/failure.ts";
import { requirePrincipal } from "../../../common/auth/principal.ts";
import {
  authAccessCookieName,
  authRefreshCookieName,
  isAppClientType,
} from "../../../common/auth/policy.ts";
import { guestRealm } from "../realm.ts";
import { createGuestSession, logoutGuest, readGuestSession, refreshGuestSession } from "./service.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { guestSessionValidator } from "./validator.ts";

export async function createGuest(ctx: RequestContext) {
  const body = ctx.parse(guestSessionValidator.create, ctx.body ?? {}, "body");
  try {
    const issued = await createGuestSession(ctx.app, { ...body, ...readAuthClient(ctx) });
    setAccessCookie(ctx.cookie, issued.accessCookieName, issued.accessToken);
    setRefreshCookie(ctx.cookie, issued.refreshCookieName, issued.refreshToken);
    return ctx.json({
      account: issued.account,
      session: issued.session,
      ...issuedTokens(issued.clientType, issued.accessToken, issued.refreshToken, issued.accessExpiresAt),
    });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function readGuest(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, guestRealm);
  try {
    const current = await readGuestSession(ctx.app, principal);
    if (!current || !("account" in current)) {
      ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
    }
    return ctx.json(current);
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function deleteGuest(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, guestRealm);
  try {
    await logoutGuest(ctx.app, principal);
    clearGuestCookies(ctx);
    return ctx.json({ loggedOut: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function refreshGuest(ctx: RequestContext) {
  const body = ctx.parse(guestSessionValidator.refresh, ctx.body ?? {}, "body");
  const refreshToken = body.refreshToken ?? ctx.cookie.get(authRefreshCookieName(ctx.app.platform.appName, guestRealm.audience));
  if (!refreshToken) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  try {
    const issued = await refreshGuestSession(ctx.app, refreshToken);
    if (!issued) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
    setAccessCookie(ctx.cookie, issued.accessCookieName, issued.accessToken);
    return ctx.json({
      account: issued.account,
      session: issued.session,
      ...refreshedTokens(issued.clientType, issued.accessToken, issued.accessExpiresAt),
    });
  } catch (error) {
    failAuth(ctx, error);
  }
}

function clearGuestCookies(ctx: RequestContext) {
  const appName = ctx.app.platform.appName;
  clearAuthCookie(ctx.cookie, authAccessCookieName(appName, guestRealm.audience));
  clearAuthCookie(ctx.cookie, authRefreshCookieName(appName, guestRealm.audience));
}

function issuedTokens(clientType: string, accessToken: string, refreshToken: string, accessExpiresAt: string) {
  return isAppClientType(clientType)
    ? { accessToken, refreshToken, accessExpiresAt }
    : {};
}

function refreshedTokens(clientType: string, accessToken: string, accessExpiresAt: string) {
  return isAppClientType(clientType) ? { accessToken, accessExpiresAt } : {};
}
