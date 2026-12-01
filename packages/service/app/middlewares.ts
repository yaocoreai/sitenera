import {
  defineRouteMiddlewares,
  defineRouteScopeMiddlewares,
} from "../common/route/middleware.ts";
import { adminAuthMiddleware } from "../features/admin/middleware.ts";
import { agentAuthMiddleware } from "../features/admin/agent/middleware.ts";
import { guestAuthMiddleware } from "../features/guest/middleware.ts";
import { memberAuthMiddleware } from "../features/member/middleware.ts";

export const appMiddlewares = defineRouteMiddlewares({
  "agent-auth": agentAuthMiddleware,
  "admin-auth": adminAuthMiddleware,
  "guest-auth": guestAuthMiddleware,
  "member-auth": memberAuthMiddleware,
});

export const appScopeMiddlewares = defineRouteScopeMiddlewares(appMiddlewares, {
  global: [],
  public: [],
  admin: ["agent-auth", "admin-auth"],
  guest: ["guest-auth"],
  member: ["member-auth"],
});
