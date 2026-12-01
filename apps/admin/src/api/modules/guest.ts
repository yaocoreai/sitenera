import { requestService } from "../http/function";

export type GuestSessionState = "active" | "revoked" | "expired";

export type GuestAccountRow = Readonly<{
  id: string;
  email: string | null;
  name: string | null;
  createdAt: string;
  updatedAt: string;
}>;

export type GuestSessionRow = Readonly<{
  id: string;
  accountId: string;
  accountEmail: string | null;
  accountName: string | null;
  deviceName: string | null;
  clientType: string;
  ipAddress: string | null;
  userAgent: string | null;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  state: GuestSessionState;
}>;

export type GuestSessionSummary = Readonly<{ active: number; revoked: number; expired: number }>;

export type GuestActivityRank = Readonly<{ key: string; label: string; count: number }>;

export type GuestActivityReport = Readonly<{
  from: string;
  to: string;
  timezone: string;
  totals: Readonly<{ accounts: number; sessions: number; seen: number; revoked: number }>;
  series: readonly Readonly<{ day: string; accounts: number; sessions: number }>[];
  clients: readonly GuestActivityRank[];
  sessionStates: GuestSessionSummary;
}>;

export type GuestAccountPage = Readonly<{
  items: GuestAccountRow[];
  total: number;
  page: number;
  pageSize: number;
}>;

export type GuestSessionPage = Readonly<{
  items: GuestSessionRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: GuestSessionSummary;
}>;

export const guestApi = {
  activity: (input: Readonly<{ from: string; to: string; timezone: string }>) =>
    requestService<GuestActivityReport>("GET", "admin/guest/activity", input),
  accounts: (input: Readonly<{ page: number; pageSize: number; keyword?: string }>) =>
    requestService<GuestAccountPage>("GET", "admin/guest/accounts", input),
  sessions: (input: Readonly<{ page: number; pageSize: number; keyword?: string; state?: GuestSessionState; accountId?: string }>) =>
    requestService<GuestSessionPage>("GET", "admin/guest/sessions", input),
  revokeSession: (input: Readonly<{ id: string }>) =>
    requestService<{ id: string }>("POST", "admin/guest/revoke-session", input),
  revokeAccount: (input: Readonly<{ id: string }>) =>
    requestService<{ id: string; revoked: number }>("POST", "admin/guest/revoke-account", input),
};
