import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../../common/app/context.ts";
import { AuthRejected } from "../../../common/auth/errors.ts";
import { clipText } from "../../../common/auth/normalize.ts";
import {
  authAccessCookieName,
  authRefreshCookieName,
  type AuthPrincipal,
  type AuthVariables,
} from "../../../common/auth/policy.ts";
import { authNow } from "../../../common/auth/time.ts";
import { clearAccess, issueAccess, openSession, readPrincipal } from "../../../common/auth/issue.ts";
import { createRefreshToken, createSessionId } from "../../../common/auth/token.ts";
import { guestRealm } from "../realm.ts";

type SessionClient = {
  deviceId?: string;
  deviceName?: string | null;
  clientType?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  variables?: AuthVariables;
};

export async function createGuestSession(app: AppContext, input: SessionClient) {
  const database = await app.database();
  const now = authNow();
  const accountId = createSessionId();
  const refreshToken = createRefreshToken();
  const client = readClient(input);
  const db = orm(database);
  await db
    .table("guest_accounts")
    .insert({ id: accountId, email: null, name: null, created_at: now, updated_at: now })
    .run();
  const auth = await app.auth();
  const opened = await openSession(auth, guestRealm, database, {
    accountId,
    token: refreshToken,
    client,
    ...(input.variables ? { variables: input.variables } : {}),
  });
  const granted = await issueAccess(auth, guestRealm, database, opened.sessionId);
  if (!granted) throw new AuthRejected();
  return {
    refreshToken,
    accessToken: granted.accessToken,
    accessExpiresAt: granted.accessExpiresAt,
    clientType: client.clientType,
    accessCookieName: authAccessCookieName(app.platform.appName, guestRealm.audience),
    refreshCookieName: authRefreshCookieName(app.platform.appName, guestRealm.audience),
    account: {
      id: opened.user.id,
      name: opened.user.name,
      email: opened.user.email,
    },
    session: { id: opened.sessionId, expiresAt: opened.expiresAt, variables: opened.variables },
  };
}

export async function readGuestSession(app: AppContext, principal: AuthPrincipal) {
  const auth = await app.auth();
  const database = await app.database();
  const current = await readPrincipal(auth, guestRealm, database, {
    sessionId: principal.sessionId,
    accountId: principal.accountId,
  });
  if (!current) return null;
  return {
    account: {
      id: current.user.id,
      name: current.user.name,
      email: current.user.email,
    },
    session: { id: current.sessionId, expiresAt: current.expiresAt, variables: current.variables },
  };
}

export async function logoutGuest(app: AppContext, principal: AuthPrincipal) {
  const now = authNow();
  const auth = await app.auth();
  const database = await app.database();
  const db = orm(database);
  await db
    .table("guest_sessions")
    .where("id", principal.sessionId)
    .where("account_id", principal.accountId)
    .whereNull("revoked_at")
    .update({ revoked_at: now, updated_at: now })
    .run();
  await clearAccess(auth, guestRealm, database, principal.sessionId);
}

export async function refreshGuestSession(app: AppContext, refreshToken: string) {
  const auth = await app.auth();
  const database = await app.database();
  const current = await readPrincipal(auth, guestRealm, database, { token: refreshToken });
  if (!current) return null;
  const db = orm(database);
  const row = await db
    .table("guest_sessions")
    .select("client_type")
    .where("id", current.sessionId)
    .first<{ client_type: string }>();
  const granted = await issueAccess(auth, guestRealm, database, current.sessionId);
  if (!granted || !row) return null;
  return {
    accessToken: granted.accessToken,
    accessExpiresAt: granted.accessExpiresAt,
    clientType: row.client_type,
    accessCookieName: authAccessCookieName(app.platform.appName, guestRealm.audience),
    account: {
      id: current.user.id,
      name: current.user.name,
      email: current.user.email,
    },
    session: { id: current.sessionId, expiresAt: current.expiresAt, variables: current.variables },
  };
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
