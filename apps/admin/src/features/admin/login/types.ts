import type { AdminSession } from "@admin/api/modules/session";

export type AuthSession = AdminSession;
export type AuthUser = AdminSession["user"];
export type AuthRuntimeSession = AdminSession["session"];
