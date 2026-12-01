import { requestService } from "../http/function";

export type MemberAccountStatus = "active" | "inactive";
export type MemberSessionState = "active" | "revoked" | "expired";

export type MemberAccountRow = Readonly<{
  id: string;
  account: string;
  email: string | null;
  name: string;
  status: MemberAccountStatus;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}>;

export type MemberSessionRow = Readonly<{
  id: string;
  accountId: string;
  accountLogin: string;
  accountEmail: string | null;
  accountName: string;
  deviceName: string | null;
  clientType: string;
  ipAddress: string | null;
  userAgent: string | null;
  lastSeenAt: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  state: MemberSessionState;
}>;

export type MemberAccountSummary = Readonly<{ active: number; inactive: number }>;
export type MemberSessionSummary = Readonly<{ active: number; revoked: number; expired: number }>;
export type MemberActivityRank = Readonly<{ key: string; label: string; count: number }>;

export type MemberActivityReport = Readonly<{
  from: string;
  to: string;
  timezone: string;
  totals: Readonly<{ accounts: number; sessions: number; seen: number; revoked: number }>;
  series: readonly Readonly<{ day: string; accounts: number; sessions: number }>[];
  clients: readonly MemberActivityRank[];
  accountStates: MemberAccountSummary;
  sessionStates: MemberSessionSummary;
}>;

export type MemberAccountPage = Readonly<{
  items: MemberAccountRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: MemberAccountSummary;
}>;

export type MemberSessionPage = Readonly<{
  items: MemberSessionRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: MemberSessionSummary;
}>;

export const memberApi = {
  activity: (input: Readonly<{ from: string; to: string; timezone: string }>) =>
    requestService<MemberActivityReport>("GET", "admin/member/activity", input),
  accounts: (input: Readonly<{ page: number; pageSize: number; keyword?: string; status?: MemberAccountStatus }>) =>
    requestService<MemberAccountPage>("GET", "admin/member/accounts", input),
  sessions: (input: Readonly<{ page: number; pageSize: number; keyword?: string; state?: MemberSessionState; accountId?: string }>) =>
    requestService<MemberSessionPage>("GET", "admin/member/sessions", input),
  revokeSession: (input: Readonly<{ id: string }>) =>
    requestService<{ id: string }>("POST", "admin/member/revoke-session", input),
  setStatus: (input: Readonly<{ id: string; status: MemberAccountStatus }>) =>
    requestService<{ id: string; status: MemberAccountStatus }>("PATCH", "admin/member/status", input),
};
