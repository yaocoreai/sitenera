import { defineRouteMiddleware } from "../../../common/route/middleware.ts";
import { readAgentPrincipal } from "./service.ts";

export const agentAuthMiddleware = defineRouteMiddleware(async (ctx, next) => {
  const token = readBearer(ctx.headers.get("authorization"));
  if (!token?.startsWith("agt-")) return next();
  const principal = await readAgentPrincipal(ctx.app, token);
  if (!principal) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  else ctx.state.auth = principal;
  return next();
});

function readBearer(header: string | null) {
  if (!header) return undefined;
  return /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1];
}
