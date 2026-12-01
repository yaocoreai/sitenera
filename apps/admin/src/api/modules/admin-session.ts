import { requestService } from "../http/function";

export type AdminAuthenticationSession = Readonly<{
  id: string;
  adminId: string;
  deviceId: string;
  deviceName?: string;
  clientType: string;
  ipAddress?: string;
  userAgent?: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  variables: Readonly<Record<string, unknown>>;
  current: boolean;
}>;

export type AgentCredential = Readonly<{
  id: string;
  accountId: string;
  name: string;
  remark: string;
  createdAt: string;
}>;

export const adminSessionApi = {
  createAgent: (input: Readonly<{ name: string; currentPassword: string }>) =>
    requestService<AgentCredential & { token: string }>("POST", "admin/admin-agent/create", input),
  listAgents: () =>
    requestService<{ credentials: readonly AgentCredential[] }>("GET", "admin/admin-agent/list"),
  updateAgent: (input: Readonly<{ id: string; remark: string }>) =>
    requestService<AgentCredential>("PATCH", "admin/admin-agent/update", input),
  deleteAgent: (input: Readonly<{ id: string }>) =>
    requestService<{ deleted: true }>("DELETE", "admin/admin-agent/delete", input),
  list: () =>
    requestService<{ sessions: readonly AdminAuthenticationSession[] }>(
      "GET",
      "admin/admin-session/list",
    ),
  revoke: (input: Readonly<{ sessionId: string }>) =>
    requestService<{ revoked: true }>("POST", "admin/admin-session/revoke", input),
};
