import type { AdminSession } from "@admin/api/modules/session";

import { useAuthStore } from "./auth-store";

export function applyAdminSession(session: AdminSession) {
  useAuthStore.getState().setSession(session);
  return session;
}

export function clearAdminSession() {
  useAuthStore.getState().setAnonymous();
}
