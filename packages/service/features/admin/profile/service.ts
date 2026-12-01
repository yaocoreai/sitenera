import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../../common/app/context.ts";
import { AuthConflict, AuthRejected } from "../../../common/auth/errors.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import { normalizeAccount, normalizeEmail } from "../../../common/auth/normalize.ts";
import { authAccessMaxAgeSeconds, type AuthPrincipal } from "../../../common/auth/policy.ts";
import { authNow } from "../../../common/auth/time.ts";
import { adminPasswordResetScene } from "../../../common/challenge/service.ts";
import { generateOpsAccessKey, readOpsAccess, writeOpsAccess } from "../ops-access.ts";
import type { OpsAccessView } from "../../../common/bridge/service.ts";
import { adminRealm } from "../realm.ts";
import { adminSessionTable } from "../tables.ts";
import {
  changeAdminEmail as writeAdminEmail,
  changeAdminPassword as writeAdminPassword,
  requestAdminPasswordReset as sendAdminPasswordReset,
  resetAdminPassword as applyAdminPasswordReset,
  resetAdminPasswordWithTicket as applyAdminPasswordResetWithTicket,
} from "./secret.ts";

type CredentialAccount = {
  id: string;
  account: string;
  email: string | null;
  name: string;
  password_hash: string;
  status: string;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
};

export type AdminProfilePatch = {
  name?: string;
  account?: string;
};

export async function readAdminProfile(app: AppContext, principal: AuthPrincipal) {
  const account = await findCredentialById(await app.database(), principal.accountId);
  if (!account || account.status !== "active") return null;
  return presentProfile(app, account);
}

export async function updateAdminProfile(
  app: AppContext,
  principal: AuthPrincipal,
  patch: AdminProfilePatch,
) {
  const database = await app.database();
  const account = await findCredentialById(database, principal.accountId);
  if (!account || account.status !== "active") throw new AuthRejected();
  const nextName = patch.name?.trim();
  const nextAccount = patch.account === undefined ? undefined : normalizeAccount(patch.account);
  if (nextAccount !== undefined && !nextAccount) throw new AuthConflict("Enter the login account");
  const accountChanged = nextAccount !== undefined && nextAccount !== account.account;
  if (accountChanged) {
    const db = orm(database);
    const taken = await db
      .table("admin_accounts")
      .select("id")
      .where("account", nextAccount)
      .where("id", "<>", account.id)
      .first<{ id: string }>();
    if (taken) throw new AuthConflict("This login account is already used");
  }
  if (nextName !== undefined || accountChanged) {
    const now = authNow();
    try {
      if (nextName !== undefined && accountChanged) {
        const db = orm(database);
        await db
          .table("admin_accounts")
          .where("id", account.id)
          .update({ account: nextAccount, name: nextName, updated_at: now })
          .run();
      } else if (accountChanged) {
        const db = orm(database);
        await db
          .table("admin_accounts")
          .where("id", account.id)
          .update({ account: nextAccount, updated_at: now })
          .run();
      } else {
        const db = orm(database);
        await db
          .table("admin_accounts")
          .where("id", account.id)
          .update({ name: nextName, updated_at: now })
          .run();
      }
    } catch (error) {
      if (accountChanged && isDatabaseConstraintError(error, "unique")) {
        throw new AuthConflict("This login account is already used");
      }
      throw error;
    }
  }
  const updated = await findCredentialById(database, account.id);
  if (!updated) throw new AuthRejected();
  if (
    accountChanged
    || (nextName !== undefined && nextName !== account.name)
  ) {
    await refreshStoredAdminAccess(app, account.id).catch(() => undefined);
  }
  return presentProfile(app, updated);
}

export async function changeAdminEmail(
  app: AppContext,
  principal: AuthPrincipal,
  input: Readonly<{
    email: string;
    verificationTicket: string;
    currentVerificationTicket?: string;
    currentPassword?: string;
  }>,
) {
  const profile = await presentProfile(app, await writeAdminEmail(app, principal, input));
  await refreshStoredAdminAccess(app, principal.accountId).catch(() => undefined);
  return profile;
}

export async function changeAdminPassword(
  app: AppContext,
  principal: AuthPrincipal,
  input: Readonly<{ currentPassword: string; password: string }>,
) {
  return presentProfile(app, await writeAdminPassword(app, principal, input));
}

export async function changeAdminOpsAccess(
  app: AppContext,
  principal: AuthPrincipal,
  enabled: boolean,
) {
  const account = await findCredentialById(await app.database(), principal.accountId);
  if (!account || account.status !== "active") throw new AuthRejected();
  const opsAccess = await writeOpsAccess(app, enabled, principal.accountId);
  return profileView(account, opsAccess);
}

export async function generateAdminOpsKey(app: AppContext, principal: AuthPrincipal) {
  const account = await findCredentialById(await app.database(), principal.accountId);
  if (!account || account.status !== "active") throw new AuthRejected();
  const issued = await generateOpsAccessKey(app, principal.accountId);
  return { ...profileView(account, issued), opsKey: issued.key };
}

export async function requestAdminPasswordReset(app: AppContext, email: string, origin?: string) {
  await sendAdminPasswordReset(app, email, origin);
}

export async function issueAdminPasswordCode(
  app: AppContext,
  emailInput: string,
  verificationTicket: string,
  clientKey: string,
) {
  const email = normalizeEmail(emailInput);
  const challenge = await app.challenge();
  await challenge.consumeTicket(
    { scene: adminPasswordResetScene, method: "slider" },
    verificationTicket,
  );
  if (!email) return acceptedPasswordCode(emailInput);
  const account = await orm(await app.database())
    .table("admin_accounts")
    .select("id")
    .where("email", email)
    .where("status", "active")
    .first<{ id: string }>();
  if (!account) return acceptedPasswordCode(email);
  const issued = await challenge.issue({
    scene: adminPasswordResetScene,
    method: "email",
    operationId: globalThis.crypto.randomUUID(),
    email,
    clientKey,
  });
  if (issued.method !== "email") return { accepted: true as const };
  return {
    accepted: true as const,
    challengeId: issued.challengeId,
    retryAfterSeconds: issued.retryAfterSeconds,
    expiresAt: issued.expiresAt,
    emailMasked: issued.emailMasked,
  };
}

export async function resetAdminPassword(app: AppContext, credential: string, password: string) {
  await applyAdminPasswordReset(app, credential, password);
}

export async function resetAdminPasswordWithTicket(
  app: AppContext,
  email: string,
  verificationTicket: string,
  password: string,
) {
  await applyAdminPasswordResetWithTicket(app, email, verificationTicket, password);
}

function acceptedPasswordCode(email: string) {
  return {
    accepted: true as const,
    challengeId: globalThis.crypto.randomUUID(),
    retryAfterSeconds: 120,
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    emailMasked: maskPasswordCodeEmail(email),
  };
}

function maskPasswordCodeEmail(value: string) {
  const [local, domain] = value.split("@");
  if (!local || !domain) return "***";
  return `${local.slice(0, 1)}***@${domain}`;
}

async function refreshStoredAdminAccess(app: AppContext, accountId: string) {
  const database = await app.database();
  const user = await adminRealm.loadUser(database, accountId);
  if (!user) return;
  const db = orm(database);
  const rows = await db
    .table(fromExpression(adminSessionTable.name))
    .selectRaw("id, account_id, expires_at, revoked_at, variables, access_token_hash, last_seen_at")
    .whereRaw("account_id = ? and revoked_at is null and access_token_hash is not null")
    .statement(accountId)
    .all<{
      id: string;
      account_id: string;
      expires_at: string;
      revoked_at: string | null;
      variables: string | null;
      access_token_hash: string | null;
      last_seen_at: string;
    }>();
  const auth = await app.auth();
  const now = Date.parse(authNow());
  for (const row of rows.results ?? []) {
    if (!row.access_token_hash) continue;
    const issuedAt = Date.parse(row.last_seen_at);
    if (!Number.isFinite(issuedAt)) continue;
    const remaining = authAccessMaxAgeSeconds - Math.floor((now - issuedAt) / 1000);
    if (remaining <= 0) continue;
    const next = auth.principal(adminRealm.audience, {
      id: row.id,
      accountId: row.account_id,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      variables: row.variables,
    }, user);
    if (!next) continue;
    await auth.rememberAccess(adminRealm.audience, row.access_token_hash, next, remaining);
  }
}

async function findCredentialById(
  database: Awaited<ReturnType<AppContext["database"]>>,
  accountId: string,
) {
  const db = orm(database);
  return db.table("admin_accounts").where("id", accountId)
    .first<CredentialAccount>();
}

async function presentProfile(app: AppContext, account: CredentialAccount) {
  return profileView(account, await readOpsAccess(app));
}

function profileView(account: CredentialAccount, ops: OpsAccessView) {
  return {
    id: account.id,
    account: account.account,
    name: account.name,
    ...(account.email ? { email: account.email } : {}),
    status: account.status,
    opsAccess: ops.enabled,
    ...(ops.hint ? { opsKeyHint: ops.hint } : {}),
    ...(account.last_login_at ? { lastLoginAt: account.last_login_at } : {}),
    createdAt: account.created_at,
    updatedAt: account.updated_at,
  };
}
