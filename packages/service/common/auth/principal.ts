import type { RequestContext } from "../route/controller.ts";
import type { AuthPrincipal } from "./policy.ts";
import type { AuthRealm } from "./realm.ts";

export function requirePrincipal(ctx: RequestContext, realm: AuthRealm): AuthPrincipal {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== realm.audience) {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
  return auth;
}
