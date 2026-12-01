import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../common/app/context.ts";
import { hasBrowserSession } from "../../common/auth/browser-session.ts";
import { authAccessCookieName } from "../../common/auth/policy.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { guestRealm } from "./realm.ts";
import { guestAccountTable } from "./tables.ts";

export function guestAccessCookieName(appName: string) {
  return authAccessCookieName(appName, guestRealm.audience);
}

export async function readGuestAccess(app: AppContext, token: string | undefined) {
  if (!token) return null;
  return (await app.auth()).readAccess(guestRealm.audience, token);
}

export function hasGuestSession(app: AppContext, cookies: { get(name: string): string | undefined }) {
  return hasBrowserSession(app, guestRealm, cookies);
}

export async function findGuestAccountsByEmail(database: Database, email: string) {
  const db = orm(database);
  const result = await db
    .table(fromExpression(guestAccountTable.name))
    .selectRaw("id, email")
    .whereRaw("email = ?")
    .statement(email)
    .all<{ id: string; email: string | null }>();
  return result.results ?? [];
}
