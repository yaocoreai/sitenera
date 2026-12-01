import type { Database } from "@platform/capability/contracts.ts";
import type { AuthUser, AuthVariables } from "./policy.ts";

export type AuthSessionClient = Readonly<{
  deviceId: string;
  deviceName: string | null;
  clientType: string;
  ipAddress: string | null;
  userAgent: string | null;
}>;

export type AuthSessionDraft = Readonly<{
  sessionId: string;
  tokenHash: string;
  expiresAt: string;
  now: string;
  variables: string | null;
}>;

export type AuthSessionRecord = Readonly<{
  id: string;
  accountId: string;
  expiresAt: string;
  revokedAt: string | null;
  variables: string | null;
}>;

export type AuthSessionLookup =
  | Readonly<{ tokenHash: string }>
  | Readonly<{ sessionId: string; accountId: string }>
  | Readonly<{ sessionId: string }>;

export type AuthRealm = Readonly<{
  audience: string;
  loadUser(database: Database, accountId: string): Promise<AuthUser | null>;
  insertSession(
    database: Database,
    input: Readonly<{ accountId: string; draft: AuthSessionDraft; client: AuthSessionClient }>,
  ): Promise<void>;
  findSession(database: Database, lookup: AuthSessionLookup): Promise<AuthSessionRecord | null>;
  saveAccess(database: Database, sessionId: string, accessHash: string, now: string): Promise<boolean>;
  accessHash(database: Database, sessionId: string): Promise<string | null>;
}>;
