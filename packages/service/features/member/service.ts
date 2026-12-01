import type { AppContext } from "../../common/app/context.ts";
import { hasBrowserSession } from "../../common/auth/browser-session.ts";
import { authAccessCookieName } from "../../common/auth/policy.ts";
import { memberRealm } from "./realm.ts";

export { applyAccountLink, planAccountLink, unlinkAccount } from "./identity.ts";

export function memberAccessCookieName(appName: string) {
  return authAccessCookieName(appName, memberRealm.audience);
}

export async function readMemberAccess(app: AppContext, token: string | undefined) {
  if (!token) return null;
  return (await app.auth()).readAccess(memberRealm.audience, token);
}

export function hasMemberSession(app: AppContext, cookies: { get(name: string): string | undefined }) {
  return hasBrowserSession(app, memberRealm, cookies);
}
