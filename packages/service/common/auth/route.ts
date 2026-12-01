import type { AppContext } from "../app/context.ts";
import type { RequestContext } from "../route/controller.ts";
import type { RequestCookies } from "../route/cookie.ts";
import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";

type BrowserSessionCheck = (app: AppContext, cookies: Pick<RequestCookies, "get">) => Promise<boolean>;
type BrowserSessionChecks = Readonly<{ member: BrowserSessionCheck; guest: BrowserSessionCheck }>;

async function readIdentity(ctx: RequestContext, checks: BrowserSessionChecks) {
  ctx.header("cache-control", "private, no-store");
  const [member, guest] = await Promise.all([
    checks.member(ctx.app, ctx.cookie),
    checks.guest(ctx.app, ctx.cookie),
  ]);
  const sessions: { member: boolean; guest: boolean } = { member, guest };
  return ctx.json({ kind: member ? "member" : guest ? "guest" : "anonymous", sessions });
}

export function createIdentityRoutes(checks: BrowserSessionChecks) {
  const handlers = {
    readIdentity(ctx: RequestContext) { return readIdentity(ctx, checks); },
  };
  return defineRouteModule("identity", {
    routes: [
      defineRoute("GET public.identity.read", { handler: handlers.readIdentity }),
    ],
  });
}
