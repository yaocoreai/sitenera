import { t, msg } from "@admin/common/i18n";
export const GUEST_ACTIVITY_MENU_NODE_KEY = "guest-activity";
export const GUEST_ACCOUNTS_MENU_NODE_KEY = "guest-accounts";
export const GUEST_SESSIONS_MENU_NODE_KEY = "guest-sessions";

export const guestPageSizeOptions = [10, 20, 50, 100] as const;
export const guestSessionStates = ["active", "revoked", "expired"] as const;

export function guestSessionStateLabel(state: string) {
  if (state === "revoked") return msg("Revoked");
  if (state === "expired") return msg("Expired");
  return "Active";
}

export function guestAccountsQueryKey(query?: Readonly<{ keyword: string; page: number; pageSize: number }>) {
  return query
    ? ["guest", "accounts", query.keyword, query.page, query.pageSize] as const
    : ["guest", "accounts"] as const;
}

export function guestSessionsQueryKey(query?: Readonly<{ keyword: string; state: string; accountId: string; page: number; pageSize: number }>) {
  return query
    ? ["guest", "sessions", query.keyword, query.state, query.accountId, query.page, query.pageSize] as const
    : ["guest", "sessions"] as const;
}

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}
