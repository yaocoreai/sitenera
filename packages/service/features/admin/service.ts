import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../common/app/context.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import { normalizeAccount, normalizeEmail } from "../../common/auth/normalize.ts";
import { authNow } from "../../common/auth/time.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { findGuestAccountsByEmail } from "../guest/service.ts";
import { applyAccountLink, planAccountLink } from "../member/service.ts";
import { adminAccountTable } from "./tables.ts";

export { adminAssistantAgent, adminAssistantInstructions } from "./assistant/agent.ts";
export { createAdminAssistantBrowserToolReader } from "./assistant/browser-tools.ts";
export { createAdminAssistantApiCaller } from "./assistant/api.ts";
export { prepareAdminAssistantReference, readAdminAssistantGuideOrigin } from "./assistant/guides.ts";
export { adminAssistantChatToolKeys, adminAssistantToolKeys, adminAssistantTools } from "./assistant/tools.ts";
export { hasLiveAdminSession, openSkipLoginSession } from "./session/service.ts";

const accounts = adminAccountTable.name;

export async function hasAdminAccount(app: AppContext) {
  const database = await app.database();
  const db = orm(database);
  const row = await db
    .table(fromExpression(accounts))
    .selectRaw("id")
    .limitRaw("1")
    .first<{ id: string }>();
  return Boolean(row);
}

export async function createAdminAccount(
  app: AppContext,
  input: Readonly<{
    account: string;
    name: string;
    email?: string | null;
    password: string;
  }>,
) {
  const database = await app.database();
  const account = normalizeAccount(input.account);
  const name = input.name.trim();
  const email = normalizeEmail(input.email);
  const id = globalThis.crypto.randomUUID();
  const linkPlan = email
    ? await planAccountLink(database, "admin", id, email, {
      guest: findGuestAccountsByEmail,
      admin: findAdminAccountsByEmail,
    })
    : undefined;
  const now = authNow();
  const passwordHash = await (await app.crypto()).hashPassword(input.password);
  try {
    const db = orm(database);
    const result = await db
      .table(fromExpression(accounts))
      .insertUsing(
        [
          "id",
          "account",
          "email",
          "name",
          "password_hash",
          "status",
          "last_login_at",
          "created_at",
          "updated_at",
        ],
        `select ?, ?, ?, ?, ?, 'active', null, ?, ?
                 from (select 1) as guard
                 where not exists (select 1 from (select id from ${accounts}) as existing)`,
      )
      .statement(id, account, email, name, passwordHash, now, now)
      .run();
    if ((result.rowsWritten ?? 0) === 0) return null;
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique")) return null;
    throw error;
  }
  if (linkPlan) {
    try {
      await applyAccountLink(database, "admin", id, linkPlan);
    } catch (error) {
      await deleteAdminAccount(app, id);
      throw error;
    }
  }
  return {
    id,
    account,
    name,
    email,
    createdAt: now,
  };
}

export async function findAdminAccountsByEmail(database: Database, email: string) {
  const db = orm(database);
  const result = await db
    .table(fromExpression(accounts))
    .selectRaw("id, email")
    .whereRaw("email = ?")
    .statement(email)
    .all<{ id: string; email: string | null }>();
  return result.results ?? [];
}

export async function deleteAdminAccount(app: AppContext, id: string) {
  await orm(await app.database())
    .table(fromExpression(accounts))
    .deleteFrom()
    .whereRaw("id = ?")
    .statement(id)
    .run();
}
