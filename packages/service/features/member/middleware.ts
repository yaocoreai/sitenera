import { defineRouteMiddleware } from "../../common/route/middleware.ts";
import { memberRealm } from "./realm.ts";

export const memberAuthMiddleware = defineRouteMiddleware(async (ctx, next) => {
  const { continueWithAuth } = await import("../../common/auth/middleware.ts");
  return continueWithAuth(ctx, next, memberRealm);
});
