import { orm } from "@platform/database/builder.ts";
import type { AppContext } from "../../../common/app/context.ts";
import { AuthNotFound } from "../../../common/auth/errors.ts";
import type { AuthPrincipal } from "../../../common/auth/policy.ts";
import { authNow } from "../../../common/auth/time.ts";
import { verifyAdminAccountPassword } from "../current-password.ts";
import { adminRealm } from "../realm.ts";
import { adminAgentRevocationTable } from "../tables.ts";

const agentTokenPurpose = "admin.agent";
const agentIndexKey = "admin.agent.index";

type AgentCredential = Readonly<{
  id: string;
  accountId: string;
  name: string;
  remark: string;
  createdAt: string;
}>;

type AgentIndexItem = AgentCredential & Readonly<{ tokenHash: string }>;

export async function issueVerifiedAgentToken(
  app: AppContext,
  principal: AuthPrincipal,
  { name, currentPassword }: Readonly<{ name: string; currentPassword: string }>,
) {
  await verifyAdminAccountPassword(app, principal.accountId, currentPassword);
  return issueAgentToken(app, principal, name);
}

export async function issueAgentToken(app: AppContext, principal: AuthPrincipal, name: string) {
  const token = createAgentToken();
  const cache = await app.cache();
  const tokenHash = await digestAgentToken(app, token);
  const credential: AgentCredential = {
    id: globalThis.crypto.randomUUID(),
    accountId: principal.accountId,
    name,
    remark: "",
    createdAt: authNow(),
  };
  await cache.put(tokenKey(tokenHash), JSON.stringify(credential));
  const index = await readIndex(cache);
  index.push({ ...credential, tokenHash });
  await cache.put(agentIndexKey, JSON.stringify(index));
  return { token, credential };
}

export async function listAgentTokens(app: AppContext) {
  const cache = await app.cache();
  const index = await readIndex(cache);
  return index.map(publishedCredential);
}

export async function updateAgentTokenRemark(app: AppContext, id: string, remark: string) {
  const cache = await app.cache();
  const index = await readIndex(cache);
  const current = index.find((item) => item.id === id);
  if (!current) throw new AuthNotFound();
  const next: AgentIndexItem = { ...current, remark };
  const nextIndex = index.map((item) => (item.id === id ? next : item));
  await cache.put(agentIndexKey, JSON.stringify(nextIndex));
  return publishedCredential(next);
}

export async function deleteAgentToken(app: AppContext, id: string) {
  const cache = await app.cache();
  const index = await readIndex(cache);
  const current = index.find((item) => item.id === id);
  if (!current) throw new AuthNotFound();
  await (await app.database()).prepare(
    `INSERT INTO ${adminAgentRevocationTable.name} (credential_id, revoked_at) VALUES (?, ?) ON CONFLICT (credential_id) DO NOTHING`,
  ).bind(current.id, authNow()).run();
  await cache.delete(tokenKey(current.tokenHash));
  await cache.put(agentIndexKey, JSON.stringify(index.filter((item) => item.id !== id)));
}

export async function readAgentPrincipal(app: AppContext, token: string): Promise<AuthPrincipal | null> {
  return readAgentPrincipalByHash(app, await digestAgentToken(app, token));
}

export async function digestAgentToken(app: AppContext, token: string) {
  return (await app.crypto()).digest(token, agentTokenPurpose);
}

export async function readAgentPrincipalByHash(app: AppContext, tokenHash: string): Promise<AuthPrincipal | null> {
  const cache = await app.cache();
  const raw = await cache.get(tokenKey(tokenHash));
  if (!raw) return null;
  const credential = JSON.parse(raw) as AgentCredential;
  const database = await app.database();
  const revoked = await orm(database).table(adminAgentRevocationTable.name)
    .where("credential_id", credential.id).select("credential_id").first();
  if (revoked) return null;
  const user = await adminRealm.loadUser(database, credential.accountId);
  if (!user) return null;
  return {
    audience: adminRealm.audience,
    sessionId: credential.id,
    accountId: credential.accountId,
    expiresAt: credential.createdAt,
    user,
    variables: {},
  };
}

async function readIndex(cache: Awaited<ReturnType<AppContext["cache"]>>) {
  const raw = await cache.get(agentIndexKey);
  if (!raw) return [] as AgentIndexItem[];
  const parsed = JSON.parse(raw) as AgentIndexItem[];
  return parsed.map((item) => ({ ...item, remark: item.remark ?? "" }));
}

function publishedCredential(item: AgentIndexItem): AgentCredential {
  const { tokenHash: _tokenHash, ...credential } = item;
  return { ...credential, remark: credential.remark ?? "" };
}

function tokenKey(tokenHash: string) {
  return `admin.agent.token.${tokenHash}`;
}

function createAgentToken() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const secret = btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `agt-${globalThis.crypto.randomUUID()}-${secret}`;
}
