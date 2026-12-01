import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../../common/app/context.ts";
import { AuthRejected } from "../../../common/auth/errors.ts";
import type { AuthPrincipal } from "../../../common/auth/policy.ts";
import { authNow } from "../../../common/auth/time.ts";
import {
  changeMemberEmail as writeMemberEmail,
  changeMemberPassword as writeMemberPassword,
  requestMemberPasswordReset as sendMemberPasswordReset,
  resetMemberPassword as applyMemberPasswordReset,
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

export type MemberProfilePatch = {
  name?: string;
};

export async function readMemberProfile(app: AppContext, principal: AuthPrincipal) {
  const account = await findCredentialById(await app.database(), principal.accountId);
  if (!account || account.status !== "active") return null;
  return profileView(account);
}

export async function updateMemberProfile(
  app: AppContext,
  principal: AuthPrincipal,
  patch: MemberProfilePatch,
) {
  const database = await app.database();
  const account = await findCredentialById(database, principal.accountId);
  if (!account || account.status !== "active") throw new AuthRejected();
  if (patch.name !== undefined) {
    const now = authNow();
    const db = orm(database);
    await db
      .table("member_accounts")
      .where("id", account.id)
      .update({ name: patch.name.trim(), updated_at: now })
      .run();
  }
  const updated = await findCredentialById(database, account.id);
  if (!updated) throw new AuthRejected();
  return profileView(updated);
}

export async function changeMemberEmail(
  app: AppContext,
  principal: AuthPrincipal,
  input: Readonly<{ email: string; verificationTicket: string }>,
) {
  return profileView(await writeMemberEmail(app, principal, input));
}

export async function changeMemberPassword(
  app: AppContext,
  principal: AuthPrincipal,
  password: string,
) {
  return profileView(await writeMemberPassword(app, principal, password));
}

export async function requestMemberPasswordReset(app: AppContext, email: string, origin?: string) {
  await sendMemberPasswordReset(app, email, origin);
}

export async function resetMemberPassword(app: AppContext, credential: string, password: string) {
  await applyMemberPasswordReset(app, credential, password);
}

async function findCredentialById(
  database: Awaited<ReturnType<AppContext["database"]>>,
  accountId: string,
) {
  const db = orm(database);
  return db.table("member_accounts").where("id", accountId)
    .first<CredentialAccount>();
}

function profileView(account: CredentialAccount) {
  return {
    id: account.id,
    account: account.account,
    name: account.name,
    ...(account.email ? { email: account.email } : {}),
    status: account.status,
    ...(account.last_login_at ? { lastLoginAt: account.last_login_at } : {}),
    createdAt: account.created_at,
    updatedAt: account.updated_at,
  };
}
