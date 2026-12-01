import type { AppContext } from "../app/context.ts";
import type { RequestCookies } from "../route/cookie.ts";
import { readPrincipal } from "./issue.ts";
import { authAccessCookieName, authRefreshCookieName, type AuthPrincipal } from "./policy.ts";
import type { AuthRealm } from "./realm.ts";

type BrowserSession =
  | { kind: "missing" }
  | { kind: "invalid" }
  | { kind: "access"; principal: AuthPrincipal }
  | { kind: "refresh"; principal: AuthPrincipal };

export async function readBrowserSession(
  app: AppContext,
  realm: AuthRealm,
  cookies: Pick<RequestCookies, "get">,
): Promise<BrowserSession> {
  const appName = app.platform.appName;
  const accessToken = cookies.get(authAccessCookieName(appName, realm.audience));
  if (accessToken) {
    const principal = await (await app.auth()).readAccess(realm.audience, accessToken);
    if (principal) return { kind: "access", principal };
  }

  const refreshToken = cookies.get(authRefreshCookieName(appName, realm.audience));
  if (!refreshToken) return { kind: accessToken ? "invalid" : "missing" };

  const principal = await readPrincipal(await app.auth(), realm, await app.database(), { token: refreshToken });
  return principal ? { kind: "refresh", principal } : { kind: "invalid" };
}

export async function hasBrowserSession(app: AppContext, realm: AuthRealm, cookies: Pick<RequestCookies, "get">) {
  const session = await readBrowserSession(app, realm, cookies);
  return session.kind === "access" || session.kind === "refresh";
}
