import { resolveClientIp } from "../geo/service.ts";
import type { RequestContext } from "../route/controller.ts";

export function readAuthClient(ctx: RequestContext) {
  const userAgent = ctx.headers.get("user-agent");
  return {
    ipAddress: resolveClientIp(ctx) ?? null,
    userAgent,
  };
}
