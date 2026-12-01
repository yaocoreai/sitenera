import { readAdminSession } from "@admin/api/admin-auth";
import type { AuthSession } from "../types";

export async function getSession(): Promise<AuthSession> {
  return readAdminSession();
}

export { applyAdminSession, clearAdminSession } from "@admin/common/auth/session";
