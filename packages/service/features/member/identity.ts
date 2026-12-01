import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import { AuthConflict } from "../../common/auth/errors.ts";
import { normalizeEmail } from "../../common/auth/normalize.ts";
import { authNow } from "../../common/auth/time.ts";
type LinkAudience = "guest" | "member" | "admin";

type AccountEmailLookup = (
  database: Database,
  email: string,
) => Promise<readonly { id: string; email: string | null }[]>;

type AccountHit = {
  audience: LinkAudience;
  id: string;
  email: string | null;
};

export type AccountLinkPlan = {
  identityId: string | null;
  attach: readonly AccountHit[];
};

const audiences = ["guest", "member", "admin"] as const satisfies readonly LinkAudience[];

export async function planAccountLink(
  database: Database,
  audience: LinkAudience,
  accountId: string,
  email: string | null,
  accounts: Readonly<{ guest: AccountEmailLookup; admin: AccountEmailLookup }>,
): Promise<AccountLinkPlan> {
  if (!email) return { identityId: null, attach: [] };
  const matches = await accountsWithEmail(database, audience, accountId, email, accounts);
  const identities = new Set<string>();
  const attach: AccountHit[] = [];
  for (const match of matches) {
    const identityId = await identityOf(database, match.audience, match.id);
    if (identityId) identities.add(identityId);
    else attach.push(match);
  }
  if (identities.size > 1) throw new AuthConflict();
  return {
    identityId: identities.values().next().value ?? globalThis.crypto.randomUUID(),
    attach,
  };
}

export async function unlinkAccount(database: Database, audience: LinkAudience, accountId: string) {
  await deleteOwnLink(database, audience, accountId);
}

export async function applyAccountLink(
  database: Database,
  audience: LinkAudience,
  accountId: string,
  plan: AccountLinkPlan,
) {
  await deleteOwnLink(database, audience, accountId);
  if (!plan.identityId) return;
  await insertLink(database, audience, accountId, plan.identityId);
  for (const match of plan.attach) {
    try {
      await insertLink(database, match.audience, match.id, plan.identityId);
    } catch (error) {
      if (!isDatabaseConstraintError(error, "unique")) throw error;
      const identityId = await identityOf(database, match.audience, match.id);
      if (identityId !== plan.identityId) throw new AuthConflict();
    }
  }
}

async function accountsWithEmail(
  database: Database,
  audience: LinkAudience,
  accountId: string,
  email: string,
  accounts: Readonly<{ guest: AccountEmailLookup; admin: AccountEmailLookup }>,
) {
  const found: AccountHit[] = [];
  const loaders = {
    guest: () => accounts.guest(database, email),
    member: () => memberAccountsByEmail(database, email),
    admin: () => accounts.admin(database, email),
  } as const;
  for (const current of audiences) {
    for (const row of await loaders[current]()) {
      if (current === audience && row.id === accountId) continue;
      found.push({
        audience: current,
        id: row.id,
        email: normalizeEmail(row.email),
      });
    }
  }
  return found;
}

async function memberAccountsByEmail(database: Database, email: string) {
  const db = orm(database);
  const result = await db
    .table("member_accounts")
    .select("id", "email")
    .where("email", email)
    .getResult<{ id: string; email: string | null }>();
  return result.results ?? [];
}

async function identityOf(database: Database, audience: LinkAudience, accountId: string) {
  const column = linkColumn(audience);
  const db = orm(database);
  const row = await db
    .table("member_identities")
    .selectRaw("identity_id")
    .whereRaw(`${column} = ?`)
    .statement(accountId)
    .first<{ identity_id: string }>();
  return row?.identity_id ?? null;
}

async function deleteOwnLink(database: Database, audience: LinkAudience, accountId: string) {
  const column = linkColumn(audience);
  const db = orm(database);
  await db
    .table("member_identities")
    .deleteFrom()
    .whereRaw(`${column} = ?`)
    .statement(accountId)
    .run();
}

async function insertLink(
  database: Database,
  audience: LinkAudience,
  accountId: string,
  identityId: string,
) {
  const db = orm(database);
  await db
    .table("member_identities")
    .insert({
      id: globalThis.crypto.randomUUID(),
      identity_id: identityId,
      guest_account_id: audience === "guest" ? accountId : null,
      member_account_id: audience === "member" ? accountId : null,
      admin_account_id: audience === "admin" ? accountId : null,
      match: "email",
      created_at: authNow(),
    })
    .run();
}

function linkColumn(audience: LinkAudience) {
  if (audience === "guest") return "guest_account_id";
  if (audience === "member") return "member_account_id";
  return "admin_account_id";
}
