import { failAuth } from "../../../common/auth/failure.ts";
import { AuthNotFound } from "../../../common/auth/errors.ts";
import { requirePrincipal } from "../../../common/auth/principal.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { failAdminCredentialChange } from "../current-password.ts";
import { adminRealm } from "../realm.ts";
import { deleteAgentToken, issueVerifiedAgentToken, listAgentTokens, updateAgentTokenRemark } from "./service.ts";
import { adminAgentValidator } from "./validator.ts";

export async function createAgentToken(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  const body = ctx.parse(adminAgentValidator.create, ctx.body, "body");
  if (body.name.length === 0) ctx.fail(400, "invalid_input", "Invalid input");
  try {
    const issued = await issueVerifiedAgentToken(ctx.app, principal, body);
    ctx.header("cache-control", "no-store");
    return ctx.json({ token: issued.token, ...issued.credential });
  } catch (error) {
    failAdminCredentialChange(ctx, error);
  }
}

export async function listAgentCredentials(ctx: RequestContext) {
  requirePrincipal(ctx, adminRealm);
  try {
    return ctx.json({ credentials: await listAgentTokens(ctx.app) });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function updateAgentRemark(ctx: RequestContext) {
  requirePrincipal(ctx, adminRealm);
  const body = ctx.parse(adminAgentValidator.update, ctx.body, "body");
  try {
    return ctx.json(await updateAgentTokenRemark(ctx.app, body.id, body.remark));
  } catch (error) {
    if (error instanceof AuthNotFound) {
      ctx.fail(404, "agent_token_not_found", "Agent token was not found");
    }
    failAuth(ctx, error);
  }
}

export async function removeAgentToken(ctx: RequestContext) {
  requirePrincipal(ctx, adminRealm);
  const body = ctx.parse(adminAgentValidator.delete, ctx.body, "body");
  try {
    await deleteAgentToken(ctx.app, body.id);
    return ctx.json({ deleted: true });
  } catch (error) {
    if (error instanceof AuthNotFound) {
      ctx.fail(404, "agent_token_not_found", "Agent token was not found");
    }
    failAuth(ctx, error);
  }
}
