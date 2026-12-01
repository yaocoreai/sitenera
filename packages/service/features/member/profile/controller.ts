import { failAuth } from "../../../common/auth/failure.ts";
import { requirePrincipal } from "../../../common/auth/principal.ts";
import { memberRealm } from "../realm.ts";
import {
  changeMemberEmail as saveMemberEmail,
  changeMemberPassword as saveMemberPassword,
  readMemberProfile as loadMemberProfile,
  requestMemberPasswordReset,
  resetMemberPassword,
  updateMemberProfile as saveMemberProfile,
} from "./service.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { memberProfileValidator } from "./validator.ts";

export async function readMemberProfile(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, memberRealm);
  try {
    const profile = await loadMemberProfile(ctx.app, principal);
    if (!profile) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
    return ctx.json(profile);
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function updateMemberProfile(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, memberRealm);
  const body = ctx.parse(memberProfileValidator.update, ctx.body ?? {}, "body");
  try {
    return ctx.json(await saveMemberProfile(ctx.app, principal, body));
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function changeMemberEmail(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, memberRealm);
  const body = ctx.parse(memberProfileValidator.email, ctx.body, "body");
  try {
    return ctx.json(await saveMemberEmail(ctx.app, principal, body));
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function changeMemberPassword(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, memberRealm);
  const body = ctx.parse(memberProfileValidator.password, ctx.body, "body");
  try {
    return ctx.json(await saveMemberPassword(ctx.app, principal, body.password));
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function requestMemberPassword(ctx: RequestContext) {
  const body = ctx.parse(memberProfileValidator.passwordRequest, ctx.body, "body");
  try {
    await requestMemberPasswordReset(
      ctx.app,
      body.email,
      passwordResetOrigin(ctx.headers.get("origin"), ctx.app.configuration.allowedOrigins),
    );
    return ctx.json({ accepted: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function resetMemberPasswordRoute(ctx: RequestContext) {
  const body = ctx.parse(memberProfileValidator.passwordReset, ctx.body, "body");
  try {
    await resetMemberPassword(ctx.app, body.credential, body.password);
    return ctx.json({ updated: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

function passwordResetOrigin(origin: string | null, allowed: readonly string[]) {
  if (!origin || !allowed.includes(origin)) return undefined;
  return origin;
}
