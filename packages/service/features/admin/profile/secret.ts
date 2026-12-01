import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../../common/app/context.ts";
import { AuthConflict, AuthRejected } from "../../../common/auth/errors.ts";
import { isDatabaseConstraintError } from "../../../common/database/error.ts";
import { normalizeEmail } from "../../../common/auth/normalize.ts";
import {
  authPasswordResetMaxAgeSeconds,
  authPasswordResetPurpose,
  type AuthPrincipal,
} from "../../../common/auth/policy.ts";
import { authNow } from "../../../common/auth/time.ts";
import { createPasswordResetToken } from "../../../common/auth/token.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import { enqueueCacheKey } from "../../../common/cache/service.ts";
import { ChallengeInputError } from "../../../common/challenge/service.ts";
import { adminPasswordResetScene } from "../../../common/challenge/service.ts";
import { emailPurposes } from "../../../common/email/contracts.ts";
import { findGuestAccountsByEmail } from "../../guest/service.ts";
import { applyAccountLink, planAccountLink } from "../../member/service.ts";
import { findAdminAccountsByEmail } from "../service.ts";
import { AdminCredentialError, requireAdminCurrentPassword } from "../current-password.ts";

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
  const database = await app.database();
  const account = await findAccount(database, principal.accountId);
  if (!account || account.status !== "active") throw new AuthRejected();
  const email = normalizeEmail(input.email);
  const currentEmail = normalizeEmail(account.email);
  if (!email) throw new ChallengeInputError("Enter an email address");
  if (email === currentEmail) throw new ChallengeInputError("Enter a different email address");
  if (!currentEmail) await requireAdminCurrentPassword(app, account.id, account.password_hash, input.currentPassword);
  const db = orm(database);
  const taken = await db
    .table("admin_accounts")
    .select("id")
    .where("email", email)
    .where("id", "<>", account.id)
    .first<{ id: string }>();
  if (taken) throw new AuthConflict();
  const linkPlan = await planAccountLink(database, "admin", account.id, email, {
    guest: findGuestAccountsByEmail,
    admin: findAdminAccountsByEmail,
  });
  const challenge = await app.challenge();
  if (currentEmail) {
    if (!input.currentVerificationTicket) {
      throw new ChallengeInputError("Verify the current email first");
    }
    await challenge.consumeTicket(
      { scene: "admin-email", method: "email", subject: currentEmail },
      input.currentVerificationTicket,
    );
  }
  await challenge.consumeTicket(
    { scene: "admin-email", method: "email", subject: email },
    input.verificationTicket,
  );
  const now = authNow();
  try {
    const accountUpdate = db
      .table("admin_accounts")
      .where("id", account.id)
      .where("status", "active")
      .where("password_hash", account.password_hash);
    const written = await (account.email === null ? accountUpdate.whereNull("email") : accountUpdate.where("email", account.email))
      .update({ email, updated_at: now })
      .run();
    if (written.rowsWritten !== 1) throw new AdminCredentialError("changed");
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique")) throw new AuthConflict();
    throw error;
  }
  await forgetCurrentPasswordReset(app, account.id);
  await applyAccountLink(database, "admin", account.id, linkPlan);
  const updated = await findAccount(database, account.id);
  if (!updated) throw new AuthRejected();
  return updated;
}

export async function changeAdminPassword(
  app: AppContext,
  principal: AuthPrincipal,
  { currentPassword, password }: Readonly<{ currentPassword: string; password: string }>,
) {
  const database = await app.database();
  const account = await findAccount(database, principal.accountId);
  if (!account || account.status !== "active") throw new AuthRejected();
  await requireAdminCurrentPassword(app, account.id, account.password_hash, currentPassword);
  const now = authNow();
  const passwordHash = await (await app.crypto()).hashPassword(password);
  const db = orm(database);
  const written = await db
    .table("admin_accounts")
    .where("id", account.id)
    .where("status", "active")
    .where("password_hash", account.password_hash)
    .update({ password_hash: passwordHash, updated_at: now })
    .run();
  if (written.rowsWritten !== 1) throw new AdminCredentialError("changed");
  await revokeOtherSessions(app, account.id, principal.sessionId, now);
  await forgetCurrentPasswordReset(app, account.id);
  const updated = await findAccount(database, account.id);
  if (!updated) throw new AuthRejected();
  return updated;
}

export async function requestAdminPasswordReset(app: AppContext, emailInput: string, origin?: string) {
  const email = normalizeEmail(emailInput);
  if (!email) return;
  const database = await app.database();
  const db = orm(database);
  const account = await db
    .table("admin_accounts")
    .select("id", "status", "password_hash", "email")
    .where("email", email)
    .first<{ id: string; status: string; password_hash: string; email: string | null }>();
  if (!account || account.status !== "active") return;
  const credential = createPasswordResetToken();
  const tokenHash = await (await app.crypto()).digest(credential, authPasswordResetPurpose);
  const message = passwordResetMessage(credential, origin);
  await (await app.email()).send({
    purpose: emailPurposes.adminPasswordReset,
    to: { email },
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
  await replacePasswordReset(
    await app.cache(),
    account.id,
    tokenHash,
    { passwordHash: account.password_hash, email: account.email },
    async () => {
      const db = orm(database);
      const fresh = await db
        .table("admin_accounts")
        .select("status", "password_hash", "email")
        .where("id", account.id)
        .first<{ status: string; password_hash: string; email: string | null }>();
      return Boolean(
        fresh
        && fresh.status === "active"
        && fresh.password_hash === account.password_hash
        && fresh.email === account.email
      );
    },
  );
}

export async function resetAdminPasswordWithTicket(
  app: AppContext,
  emailInput: string,
  verificationTicket: string,
  password: string,
) {
  const email = normalizeEmail(emailInput);
  if (!email) throw new AuthRejected();
  await (await app.challenge()).consumeTicket(
    { scene: adminPasswordResetScene, method: "email", subject: email },
    verificationTicket,
  );
  const database = await app.database();
  const db = orm(database);
  const account = await db
    .table("admin_accounts")
    .select("id", "status")
    .where("email", email)
    .first<{ id: string; status: string }>();
  if (!account || account.status !== "active") throw new AuthRejected();
  const now = authNow();
  const passwordHash = await (await app.crypto()).hashPassword(password);
  const written = await db
    .table("admin_accounts")
    .where("id", account.id)
    .where("email", email)
    .where("status", "active")
    .update({ password_hash: passwordHash, updated_at: now })
    .run();
  if (!written.rowsWritten) throw new AuthRejected();
  await forgetCurrentPasswordReset(app, account.id);
  await revokeOtherSessions(app, account.id, null, now);
}

export async function resetAdminPassword(app: AppContext, credential: string, password: string) {
  const database = await app.database();
  const tokenHash = await (await app.crypto()).digest(credential.trim(), authPasswordResetPurpose);
  const cache = await app.cache();
  const tokenKey = passwordResetCacheKey(tokenHash);
  const raw = await cache.get(tokenKey);
  const record = readResetRecord(raw);
  if (!record || !raw) throw new AuthRejected();
  const account = await findAccount(database, record.accountId);
  if (!account || account.status !== "active") throw new AuthRejected();
  if (account.password_hash !== record.passwordHash || account.email !== record.email) {
    await forgetResetRecord(cache, tokenHash, account.id);
    throw new AuthRejected();
  }
  const passwordHash = await (await app.crypto()).hashPassword(password);
  const consumed = await enqueueCacheKey(cache, tokenKey, async () => {
    const current = await cache.get(tokenKey);
    if (current !== raw) return "lost" as const;
    const fresh = await findAccount(database, record.accountId);
    if (!fresh || fresh.status !== "active") return "inactive" as const;
    if (fresh.password_hash !== record.passwordHash || fresh.email !== record.email) {
      await cache.delete(tokenKey);
      return "stale" as const;
    }
    await cache.delete(tokenKey);
    return "ready" as const;
  });
  if (consumed === "stale") {
    await forgetResetRecord(cache, tokenHash, account.id);
    throw new AuthRejected();
  }
  if (consumed !== "ready") throw new AuthRejected();
  const now = authNow();
  const emailSql = record.email === null ? "email is null" : "email = ?";
  let written: { rowsWritten?: number };
  try {
    const db = orm(database);
    written = await db
      .table("admin_accounts")
      .updateRaw("password_hash = ?, updated_at = ?")
      .whereRaw(`id = ? and password_hash = ? and status = 'active' and ${emailSql}`)
      .statement(
        passwordHash,
        now,
        account.id,
        record.passwordHash,
        ...(record.email === null ? [] : [record.email]),
      )
      .run();
  } catch (error) {
    await restoreResetTokenIfCurrent(cache, account.id, tokenHash, raw);
    throw error;
  }
  if (!written.rowsWritten) {
    const accountKey = passwordResetAccountCacheKey(account.id);
    await enqueueCacheKey(cache, accountKey, async () => {
      const fresh = await findAccount(database, account.id);
      const stampMatches = Boolean(
        fresh
        && fresh.password_hash === record.passwordHash
        && fresh.email === record.email
      );
      const pointer = await cache.get(accountKey);
      if (fresh && fresh.status !== "active" && stampMatches && pointer === tokenHash) {
        await cache.put(tokenKey, raw, { expirationTtl: authPasswordResetMaxAgeSeconds });
        return;
      }
      if (pointer === tokenHash) await cache.delete(accountKey);
    }).catch(() => undefined);
    throw new AuthRejected();
  }
  try {
    await revokeOtherSessions(app, account.id, null, now);
  } finally {
    const accountKey = passwordResetAccountCacheKey(account.id);
    await enqueueCacheKey(cache, accountKey, async () => {
      if ((await cache.get(accountKey)) === tokenHash) await cache.delete(accountKey);
    }).catch(() => undefined);
  }
}

async function revokeOtherSessions(
  app: AppContext,
  accountId: string,
  keepSessionId: string | null,
  now: string,
) {
  const database = await app.database();
  const kept = keepSessionId ?? "";
  const db = orm(database);
  const others = await db
    .table("admin_sessions")
    .select("access_token_hash")
    .where("account_id", accountId)
    .where("id", "<>", kept)
    .whereNull("revoked_at")
    .getResult<{ access_token_hash: string | null }>();
  await db
    .table("admin_sessions")
    .where("account_id", accountId)
    .where("id", "<>", kept)
    .whereNull("revoked_at")
    .update({ revoked_at: now, updated_at: now })
    .run();
  await (await app.auth()).forgetAccess(
    "admin",
    (others.results ?? []).flatMap((row) => row.access_token_hash ? [row.access_token_hash] : []),
  );
}

async function findAccount(
  database: Awaited<ReturnType<AppContext["database"]>>,
  accountId: string,
) {
  const db = orm(database);
  return db.table("admin_accounts").where("id", accountId)
    .first<CredentialAccount>();
}

async function restoreResetTokenIfCurrent(
  cache: Cache,
  accountId: string,
  tokenHash: string,
  raw: string,
) {
  const accountKey = passwordResetAccountCacheKey(accountId);
  const tokenKey = passwordResetCacheKey(tokenHash);
  await enqueueCacheKey(cache, accountKey, async () => {
    if ((await cache.get(accountKey)) !== tokenHash) return;
    await cache.put(tokenKey, raw, { expirationTtl: authPasswordResetMaxAgeSeconds });
  }).catch(() => undefined);
}

async function forgetCurrentPasswordReset(app: AppContext, accountId: string) {
  const cache = await app.cache();
  const accountKey = passwordResetAccountCacheKey(accountId);
  await enqueueCacheKey(cache, accountKey, async () => {
    const current = await cache.get(accountKey);
    if (current) await cache.delete(passwordResetCacheKey(current));
    await cache.delete(accountKey);
  }).catch(() => undefined);
}

async function forgetResetRecord(cache: Cache, tokenHash: string, accountId: string) {
  await cache.delete(passwordResetCacheKey(tokenHash)).catch(() => undefined);
  const accountKey = passwordResetAccountCacheKey(accountId);
  await enqueueCacheKey(cache, accountKey, async () => {
    if ((await cache.get(accountKey)) === tokenHash) await cache.delete(accountKey);
  }).catch(() => undefined);
}

function readResetRecord(raw: string | null) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { accountId?: unknown; passwordHash?: unknown; email?: unknown };
    if (typeof parsed.accountId !== "string" || typeof parsed.passwordHash !== "string") return null;
    if (parsed.email !== null && typeof parsed.email !== "string") return null;
    return {
      accountId: parsed.accountId,
      passwordHash: parsed.passwordHash,
      email: parsed.email ?? null,
    };
  } catch {
    return null;
  }
}

async function replacePasswordReset(
  cache: Cache,
  accountId: string,
  tokenHash: string,
  stamp: Readonly<{ passwordHash: string; email: string | null }>,
  stillCurrent: () => Promise<boolean>,
) {
  const accountKey = passwordResetAccountCacheKey(accountId);
  const tokenKey = passwordResetCacheKey(tokenHash);
  const value = JSON.stringify({
    accountId,
    passwordHash: stamp.passwordHash,
    email: stamp.email,
  });
  await enqueueCacheKey(cache, accountKey, async () => {
    if (!(await stillCurrent())) return;
    const previous = await cache.get(accountKey);
    await cache.put(tokenKey, value, { expirationTtl: authPasswordResetMaxAgeSeconds });
    try {
      await cache.put(accountKey, tokenHash, { expirationTtl: authPasswordResetMaxAgeSeconds });
    } catch (error) {
      await cache.delete(tokenKey).catch(() => undefined);
      throw error;
    }
    if (previous && previous !== tokenHash) {
      await cache.delete(passwordResetCacheKey(previous)).catch(() => undefined);
    }
  });
}

function passwordResetCacheKey(tokenHash: string) {
  return `auth.admin.password-reset.${tokenHash}`;
}

function passwordResetAccountCacheKey(accountId: string) {
  return `auth.admin.password-reset.account.${accountId}`;
}

function passwordResetMessage(credential: string, origin?: string) {
  const link = passwordResetLink(credential, origin);
  const text = `Choose a new password with the credential in this link.\n\n${link}`;
  const escaped = escapeHtml(link);
  const htmlLink = origin ? `<a href="${escaped}">${escaped}</a>` : `<code>${escaped}</code>`;
  return {
    subject: "Reset your password",
    text,
    html: `<p>Choose a new password with the credential in this link.</p><p>${htmlLink}</p>`,
  };
}

function passwordResetLink(credential: string, origin?: string) {
  if (!origin) return `credential=${encodeURIComponent(credential)}`;
  const url = new URL("/admin/password/reset", origin);
  url.searchParams.set("credential", credential);
  return url.toString();
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
