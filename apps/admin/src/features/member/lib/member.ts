import { t, msg } from "@admin/common/i18n";
export const MEMBER_ACTIVITY_MENU_NODE_KEY = "member-activity";
export const MEMBER_ACCOUNTS_MENU_NODE_KEY = "member-accounts";
export const MEMBER_SESSIONS_MENU_NODE_KEY = "member-sessions";

export const memberPageSizeOptions = [10, 20, 50, 100] as const;
export const memberAccountStatuses = ["active", "inactive"] as const;
export const memberSessionStates = ["active", "revoked", "expired"] as const;

export function memberStatusLabel(status: string) {
  return status === "inactive" ? "Inactive" : "Active";
}

export function memberSessionStateLabel(state: string) {
  if (state === "revoked") return msg("Revoked");
  if (state === "expired") return msg("Expired");
  return "Active";
}

export function memberAccountsQueryKey(query?: Readonly<{ keyword: string; status: string; page: number; pageSize: number }>) {
  return query
    ? ["member", "accounts", query.keyword, query.status, query.page, query.pageSize] as const
    : ["member", "accounts"] as const;
}

export function memberSessionsQueryKey(query?: Readonly<{ keyword: string; state: string; accountId: string; page: number; pageSize: number }>) {
  return query
    ? ["member", "sessions", query.keyword, query.state, query.accountId, query.page, query.pageSize] as const
    : ["member", "sessions"] as const;
}

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}
