import { sessionApi, type AdminSession, type AdminSessionCreate } from "@admin/api/modules/session";

export type AdminAuthSession = AdminSession;

export function readAdminSession(): Promise<AdminAuthSession> {
  return sessionApi.read();
}

export function createAdminSession(payload: AdminSessionCreate): Promise<AdminAuthSession> {
  return sessionApi.create(payload);
}

export async function deleteAdminSession(): Promise<void> {
  await sessionApi.delete();
}
