import { defineRouteMiddleware } from "../../common/route/middleware.ts";
import { adminRealm } from "./realm.ts";

export { requireOpsBridge } from "./ops-access.ts";

export const adminAuthMiddleware = defineRouteMiddleware(async (ctx, next) => {
  if (ctx.state.auth?.audience === adminRealm.audience) return next();
  const { continueWithAuth } = await import("../../common/auth/middleware.ts");
  return continueWithAuth(ctx, next, adminRealm);
});
