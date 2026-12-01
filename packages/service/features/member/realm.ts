import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { AuthUser } from "../../common/auth/policy.ts";
import type { AuthRealm, AuthSessionLookup, AuthSessionRecord } from "../../common/auth/realm.ts";
import { memberAccountTable, memberSessionTable } from "./tables.ts";

const sessions = memberSessionTable.name;

export const memberRealm: AuthRealm = {
  audience: "member",
  loadUser: loadMemberUser,
  insertSession,
  findSession,
  saveAccess,
  accessHash,
};

async function loadMemberUser(database: Database, accountId: string): Promise<AuthUser | null> {
  const db = orm(database);
  const account = await db
    .table(fromExpression(memberAccountTable.name))
    .selectRaw("id, account, name, email, status")
    .whereRaw("id = ?")
    .statement(accountId)
    .first<{
      id: string;
      account: string;
      name: string;
      email: string | null;
      status: string;
    }>();
  if (!account || account.status !== "active") return null;
  return {
    id: account.id,
    account: account.account,
    name: account.name,
    email: account.email,
    status: account.status,
  };
}

async function insertSession(
  database: Database,
  input: Parameters<AuthRealm["insertSession"]>[1],
) {
  const { draft, client } = input;
  const db = orm(database);
  await db
    .table(fromExpression(sessions))
    .insertValues(
      [
        "id",
        "account_id",
        "token_hash",
        "device_id",
        "device_name",
        "client_type",
        "ip_address",
        "user_agent",
        "last_seen_at",
        "expires_at",
        "revoked_at",
        "created_at",
        "updated_at",
        "variables",
      ],
      "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, ?, ?, ?)",
    )
    .statement(
      draft.sessionId,
      input.accountId,
      draft.tokenHash,
      client.deviceId,
      client.deviceName,
      client.clientType,
      client.ipAddress,
      client.userAgent,
      draft.now,
      draft.expiresAt,
      draft.now,
      draft.now,
      draft.variables,
    )
    .run();
}

async function findSession(database: Database, lookup: AuthSessionLookup): Promise<AuthSessionRecord | null> {
  const db = orm(database);
  const row = "tokenHash" in lookup
    ? await db
      .table(fromExpression(sessions))
      .selectRaw("id, account_id, expires_at, revoked_at, variables")
      .whereRaw("token_hash = ?")
      .statement(lookup.tokenHash)
      .first<SessionRow>()
    : "accountId" in lookup
      ? await db
        .table(fromExpression(sessions))
        .selectRaw("id, account_id, expires_at, revoked_at, variables")
        .whereRaw("id = ? and account_id = ?")
        .statement(lookup.sessionId, lookup.accountId)
        .first<SessionRow>()
      : await db
        .table(fromExpression(sessions))
        .selectRaw("id, account_id, expires_at, revoked_at, variables")
        .whereRaw("id = ?")
        .statement(lookup.sessionId)
        .first<SessionRow>();
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    variables: row.variables,
  };
}

async function saveAccess(database: Database, sessionId: string, accessHash: string, now: string) {
  const db = orm(database);
  const written = await db
    .table(fromExpression(sessions))
    .updateRaw("access_token_hash = ?, last_seen_at = ?, updated_at = ?")
    .whereRaw("id = ? and revoked_at is null and expires_at > ?")
    .statement(accessHash, now, now, sessionId, now)
    .run();
  return written.rowsWritten !== 0;
}

async function accessHash(database: Database, sessionId: string) {
  const db = orm(database);
  const row = await db
    .table(fromExpression(sessions))
    .selectRaw("access_token_hash")
    .whereRaw("id = ?")
    .statement(sessionId)
    .first<{ access_token_hash: string | null }>();
  return row?.access_token_hash ?? null;
}

type SessionRow = {
  id: string;
  account_id: string;
  expires_at: string;
  revoked_at: string | null;
  variables: string | null;
};
