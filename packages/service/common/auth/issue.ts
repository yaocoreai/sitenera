import type { Database } from "@platform/capability/contracts.ts";
import { AuthRejected } from "./errors.ts";
import type { AuthRealm, AuthSessionClient } from "./realm.ts";
import type { AuthAccessDraft, AuthService } from "./service.ts";
import type { AuthVariables } from "./policy.ts";

export async function openSession(
  auth: AuthService,
  realm: AuthRealm,
  database: Database,
  input: Readonly<{
    accountId: string;
    token: string;
    client: AuthSessionClient;
    variables?: AuthVariables;
  }>,
) {
  const user = await realm.loadUser(database, input.accountId);
  if (!user) throw new AuthRejected();
  const draft = await auth.prepareSession(input.token, input.variables);
  await realm.insertSession(database, { accountId: input.accountId, draft, client: input.client });
  const opened = auth.principal(realm.audience, {
    id: draft.sessionId,
    accountId: input.accountId,
    expiresAt: draft.expiresAt,
    revokedAt: null,
    variables: draft.variables,
  }, user);
  if (!opened) throw new AuthRejected();
  return opened;
}

export async function readPrincipal(
  auth: AuthService,
  realm: AuthRealm,
  database: Database,
  lookup: Readonly<{ token: string } | { sessionId: string; accountId: string }>,
) {
  const session = "token" in lookup
    ? await realm.findSession(database, { tokenHash: await auth.digestRefresh(lookup.token) })
    : await realm.findSession(database, lookup);
  if (!session) return null;
  return auth.principal(realm.audience, session, await realm.loadUser(database, session.accountId));
}

export async function issueAccess(
  auth: AuthService,
  realm: AuthRealm,
  database: Database,
  sessionId: string,
): Promise<AuthAccessDraft | null> {
  const session = await realm.findSession(database, { sessionId });
  if (!session) return null;
  const user = await realm.loadUser(database, session.accountId);
  const principal = auth.principal(realm.audience, session, user);
  if (!principal) return null;
  const access = await auth.prepareAccess();
  const saved = await realm.saveAccess(database, session.id, access.accessHash, access.now);
  if (!saved) return null;
  await auth.rememberAccess(realm.audience, access.accessHash, principal);
  return access;
}

export async function clearAccess(
  auth: AuthService,
  realm: AuthRealm,
  database: Database,
  sessionId: string,
) {
  const hash = await realm.accessHash(database, sessionId);
  if (hash) await auth.forgetAccess(realm.audience, [hash]);
}
