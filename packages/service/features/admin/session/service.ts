import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../../common/app/context.ts";
import { hasBrowserSession } from "../../../common/auth/browser-session.ts";
import { AuthNotFound, AuthRejected } from "../../../common/auth/errors.ts";
import { clipText, normalizeAccount, normalizeEmail } from "../../../common/auth/normalize.ts";
import { authAccessCookieName, authRefreshCookieName, type AuthPrincipal, type AuthVariables } from "../../../common/auth/policy.ts";
import { authNow } from "../../../common/auth/time.ts";
import { readAuthVariables } from "../../../common/auth/service.ts";
import { clearAccess, issueAccess, openSession, readPrincipal } from "../../../common/auth/issue.ts";
import { createRefreshToken, createSessionId } from "../../../common/auth/token.ts";
import { adminRealm } from "../realm.ts";

const dummyPasswordHash =
  "pbkdf2-sha256$100000$00112233445566778899aabbccddeeff$85c29a9cd8c0c8c82c75ad48cc06d081e2fb10a094b721682b790146e36a2e2a";

const adminLoginChallenge = { scene: "admin-login", method: "slider" } as const;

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

type SessionRecord = {
  id: string;
  account_id: string;
  device_id: string;
  device_name: string | null;
  client_type: string;
  ip_address: string | null;
  user_agent: string | null;
  last_seen_at: string;
  expires_at: string;
  variables: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

type SessionClient = {
  deviceId?: string;
  deviceName?: string | null;
  clientType?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  variables?: AuthVariables;
};

export async function loginAdmin(
  app: AppContext,
  input: SessionClient & {
    identifier: string;
    password: string;
    verificationTicket: string;
  },
) {
  const database = await app.database();
  const account = await findCredentialAccount(database, input.identifier);
  const crypto = await app.crypto();
  const matched = await crypto.verifyPassword(
    input.password,
    account?.password_hash ?? dummyPasswordHash,
  );
  if (!matched || !account || account.status !== "active") throw new AuthRejected();
  await (await app.challenge()).consumeTicket(adminLoginChallenge, input.verificationTicket);
  return startAdminSession(app, account, input);
}

export function hasLiveAdminSession(
  app: AppContext,
  cookies: { get(name: string): string | undefined },
) {
  return hasBrowserSession(app, adminRealm, cookies);
}

const skipLoginDeviceId = "skip-login";

export async function openSkipLoginSession(app: AppContext, input: SessionClient) {
  const account = await orm(await app.database())
    .table("admin_accounts")
    .where("status", "active")
    .orderBy("created_at")
    .orderBy("id")
    .limit(1)
    .first<CredentialAccount>();
  if (!account) return null;
  return startAdminSession(app, account, {
    ...input,
    deviceId: skipLoginDeviceId,
    deviceName: "Skip login",
  });
}

async function startAdminSession(app: AppContext, account: CredentialAccount, input: SessionClient) {
  const now = authNow();
  const refreshToken = createRefreshToken();
  const client = readClient(input);
  const database = await app.database();
  const auth = await app.auth();
  const opened = await openSession(auth, adminRealm, database, {
    accountId: account.id,
    token: refreshToken,
    client,
    ...(input.variables ? { variables: input.variables } : {}),
  });
  const granted = await issueAccess(auth, adminRealm, database, opened.sessionId);
  if (!granted) throw new AuthRejected();
  const db = orm(database);
  await db
    .table("admin_accounts")
    .where("id", account.id)
    .update({ last_login_at: now, updated_at: now })
    .run();
  return {
    refreshToken,
    accessToken: granted.accessToken,
    accessExpiresAt: granted.accessExpiresAt,
    clientType: client.clientType,
    accessCookieName: authAccessCookieName(app.platform.appName, adminRealm.audience),
    refreshCookieName: authRefreshCookieName(app.platform.appName, adminRealm.audience),
    user: { id: opened.user.id, account: account.account, name: opened.user.name },
    session: {
      id: opened.sessionId,
      account: account.account,
      expiresAt: opened.expiresAt,
      variables: opened.variables,
    },
  };
}

export async function readAdminSession(app: AppContext, principal: AuthPrincipal) {
  const auth = await app.auth();
  const database = await app.database();
  const current = await readPrincipal(auth, adminRealm, database, {
    sessionId: principal.sessionId,
    accountId: principal.accountId,
  });
  if (!current?.user.account) return null;
  return {
    user: { id: current.user.id, account: current.user.account, name: current.user.name },
    session: {
      id: current.sessionId,
      account: current.user.account,
      expiresAt: current.expiresAt,
      variables: current.variables,
    },
  };
}

export async function refreshAdminSession(app: AppContext, refreshToken: string) {
  const auth = await app.auth();
  const database = await app.database();
  const current = await readPrincipal(auth, adminRealm, database, { token: refreshToken });
  if (!current?.user.account) return null;
  const db = orm(database);
  const row = await db
    .table("admin_sessions")
    .select("client_type")
    .where("id", current.sessionId)
    .first<{ client_type: string }>();
  const granted = await issueAccess(auth, adminRealm, database, current.sessionId);
  if (!granted || !row) return null;
  return {
    accessToken: granted.accessToken,
    accessExpiresAt: granted.accessExpiresAt,
    clientType: row.client_type,
    accessCookieName: authAccessCookieName(app.platform.appName, adminRealm.audience),
    user: { id: current.user.id, account: current.user.account, name: current.user.name },
    session: {
      id: current.sessionId,
      account: current.user.account,
      expiresAt: current.expiresAt,
      variables: current.variables,
    },
  };
}

export async function logoutAdmin(app: AppContext, principal: AuthPrincipal) {
  const now = authNow();
  const auth = await app.auth();
  const database = await app.database();
  const db = orm(database);
  await db
    .table("admin_sessions")
    .where("id", principal.sessionId)
    .where("account_id", principal.accountId)
    .whereNull("revoked_at")
    .update({ revoked_at: now, updated_at: now })
    .run();
  await clearAccess(auth, adminRealm, database, principal.sessionId);
}

export async function listAdminSessions(app: AppContext, principal: AuthPrincipal) {
  const now = authNow();
  const result = await orm(await app.database())
    .table("admin_sessions")
    .select(
      "id",
      "account_id",
      "device_id",
      "device_name",
      "client_type",
      "ip_address",
      "user_agent",
      "created_at",
      "last_seen_at",
      "expires_at",
      "variables",
    )
    .where("account_id", principal.accountId)
    .whereNull("revoked_at")
    .where("expires_at", ">", now)
    .orderBy("created_at", "desc")
    .getResult<SessionRecord>();
  return {
    sessions: (result.results ?? []).map((session) => sessionItem(session, principal.sessionId)),
  };
}

export async function revokeAdminSession(app: AppContext, principal: AuthPrincipal, sessionId: string) {
  const database = await app.database();
  const db = orm(database);
  const session = await db
    .table("admin_sessions")
    .select("id")
    .where("id", sessionId)
    .where("account_id", principal.accountId)
    .first<{ id: string }>();
  if (!session) throw new AuthNotFound();
  const now = authNow();
  await clearAccess(await app.auth(), adminRealm, database, sessionId);
  await db
    .table("admin_sessions")
    .where("id", sessionId)
    .whereNull("revoked_at")
    .update({ revoked_at: now, updated_at: now })
    .run();
}

async function findCredentialAccount(
  database: Awaited<ReturnType<AppContext["database"]>>,
  identifier: string,
) {
  const account = normalizeAccount(identifier);
  const db = orm(database);
  const byAccount = await db.table("admin_accounts").where("account", account)
    .first<CredentialAccount>();
  if (byAccount) return byAccount;
  const email = normalizeEmail(identifier);
  if (!email) return null;
  return db.table("admin_accounts").where("email", email).first<CredentialAccount>();
}

function readClient(input: SessionClient) {
  return {
    deviceId: clipText(input.deviceId, 96) ?? createSessionId(),
    deviceName: clipText(input.deviceName, 128),
    clientType: clipText(input.clientType, 32) ?? "web",
    ipAddress: clipText(input.ipAddress, 64),
    userAgent: clipText(input.userAgent, 512),
  };
}

function sessionItem(session: SessionRecord, currentId: string) {
  return {
    id: session.id,
    accountId: session.account_id,
    deviceId: session.device_id,
    ...(session.device_name ? { deviceName: session.device_name } : {}),
    clientType: session.client_type,
    ...(session.ip_address ? { ipAddress: session.ip_address } : {}),
    ...(session.user_agent ? { userAgent: session.user_agent } : {}),
    createdAt: session.created_at,
    lastSeenAt: session.last_seen_at,
    expiresAt: session.expires_at,
    variables: readAuthVariables(session.variables),
    current: session.id === currentId,
  };
}
