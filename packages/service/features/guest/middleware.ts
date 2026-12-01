import { defineRouteMiddleware } from "../../common/route/middleware.ts";
import { guestRealm } from "./realm.ts";

export const guestAuthMiddleware = defineRouteMiddleware(async (ctx, next) => {
  const { continueWithAuth } = await import("../../common/auth/middleware.ts");
  return continueWithAuth(ctx, next, guestRealm);
});
