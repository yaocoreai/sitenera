import type { RequestContext, RouteResult } from "../route/controller.ts";
import { readBrowserSession } from "./browser-session.ts";
import { setAccessCookie } from "./cookie.ts";
import { issueAccess } from "./issue.ts";
import { authAccessCookieName } from "./policy.ts";
import type { AuthRealm } from "./realm.ts";

export async function continueWithAuth(
  ctx: RequestContext,
  next: () => Promise<RouteResult>,
  realm: AuthRealm,
) {
  const bearer = readBearer(ctx);
  if (bearer) {
    if (bearer.startsWith("rt-")) {
      ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
    }
    const principal = await (await ctx.app.auth()).readAccess(realm.audience, bearer);
    if (!principal) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
    ctx.assertExpectedPrincipal?.(principal);
    ctx.state.auth = principal;
    return next();
  }
  const session = await readBrowserSession(ctx.app, realm, ctx.cookie);
  if (session.kind === "missing") {
    if (ctx.mate.authOptional === true) return next();
    ctx.fail(401, "auth_session_required", "Authentication is required");
  }
  if (session.kind === "invalid") ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  ctx.assertExpectedPrincipal?.(session.principal);
  if (session.kind === "access") {
    ctx.state.auth = session.principal;
    return next();
  }
  const auth = await ctx.app.auth();
  const database = await ctx.app.database();
  const granted = await issueAccess(auth, realm, database, session.principal.sessionId);
  if (!granted) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  setAccessCookie(ctx.cookie, authAccessCookieName(ctx.app.platform.appName, realm.audience), granted.accessToken);
  ctx.state.auth = await auth.readAccess(realm.audience, granted.accessToken) ?? session.principal;
  return next();
}

function readBearer(ctx: RequestContext) {
  const header = ctx.headers.get("authorization");
  if (!header) return undefined;
  return /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1];
}
