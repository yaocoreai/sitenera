import { AuthConflict } from "../../../common/auth/errors.ts";
import { failAuth } from "../../../common/auth/failure.ts";
import { requirePrincipal } from "../../../common/auth/principal.ts";
import { ChallengeInputError, ChallengeRateLimitError, ChallengeTicketError } from "../../../common/challenge/service.ts";
import { challengeClientKey } from "../../../common/challenge/service.ts";
import { adminRealm } from "../realm.ts";
import { failAdminCredentialChange } from "../current-password.ts";
import {
  changeAdminEmail as saveAdminEmail,
  changeAdminOpsAccess as saveAdminOpsAccess,
  generateAdminOpsKey as issueAdminOpsKey,
  changeAdminPassword as saveAdminPassword,
  issueAdminPasswordCode,
  readAdminProfile as loadAdminProfile,
  requestAdminPasswordReset,
  resetAdminPassword,
  resetAdminPasswordWithTicket,
  updateAdminProfile as saveAdminProfile,
} from "./service.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { adminProfileValidator } from "./validator.ts";

export async function readAdminProfile(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  try {
    const profile = await loadAdminProfile(ctx.app, principal);
    if (!profile) ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
    return ctx.json(profile);
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function updateAdminProfile(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  const body = ctx.parse(adminProfileValidator.update, ctx.body ?? {}, "body");
  try {
    return ctx.json(await saveAdminProfile(ctx.app, principal, body));
  } catch (error) {
    if (error instanceof AuthConflict) {
      ctx.fail(409, "auth_account_conflict", error.message || "This login account is already used");
    }
    failAuth(ctx, error);
  }
}

export async function changeAdminEmail(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  const body = ctx.parse(adminProfileValidator.email, ctx.body, "body");
  try {
    return ctx.json(await saveAdminEmail(ctx.app, principal, body));
  } catch (error) {
    if (error instanceof ChallengeTicketError || error instanceof ChallengeInputError) {
      ctx.fail(400, "challenge_invalid", error.message || "Verification failed");
    }
    failAdminCredentialChange(ctx, error);
  }
}

export async function changeAdminPassword(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  const body = ctx.parse(adminProfileValidator.password, ctx.body, "body");
  try {
    return ctx.json(await saveAdminPassword(ctx.app, principal, body));
  } catch (error) {
    failAdminCredentialChange(ctx, error);
  }
}

export async function changeAdminOpsAccess(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  const body = ctx.parse(adminProfileValidator.ops, ctx.body, "body");
  try {
    return ctx.json(await saveAdminOpsAccess(ctx.app, principal, body.enabled));
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function generateAdminOpsKey(ctx: RequestContext) {
  const principal = requirePrincipal(ctx, adminRealm);
  try {
    return ctx.json(await issueAdminOpsKey(ctx.app, principal));
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function requestAdminPasswordCode(ctx: RequestContext) {
  const body = ctx.parse(adminProfileValidator.passwordCode, ctx.body, "body");
  try {
    return ctx.json(await issueAdminPasswordCode(
      ctx.app,
      body.email,
      body.verificationTicket,
      challengeClientKey(ctx),
    ));
  } catch (error) {
    if (error instanceof ChallengeRateLimitError) {
      ctx.header("retry-after", String(error.retryAfterSeconds));
      ctx.fail(429, "challenge_rate_limited", error.message, {
        retryAfterSeconds: error.retryAfterSeconds,
      });
    }
    failAuth(ctx, error);
  }
}

export async function requestAdminPassword(ctx: RequestContext) {
  const body = ctx.parse(adminProfileValidator.passwordRequest, ctx.body, "body");
  try {
    await requestAdminPasswordReset(
      ctx.app,
      body.email,
      passwordResetOrigin(ctx.headers.get("origin"), ctx.app.configuration.allowedOrigins),
    );
    return ctx.json({ accepted: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

export async function resetAdminPasswordRoute(ctx: RequestContext) {
  const body = ctx.parse(adminProfileValidator.passwordReset, ctx.body, "body");
  try {
    if ("verificationTicket" in body) {
      await resetAdminPasswordWithTicket(ctx.app, body.email, body.verificationTicket, body.password);
    } else {
      await resetAdminPassword(ctx.app, body.credential, body.password);
    }
    return ctx.json({ updated: true });
  } catch (error) {
    failAuth(ctx, error);
  }
}

function passwordResetOrigin(origin: string | null, allowed: readonly string[]) {
  if (!origin || !allowed.includes(origin)) return undefined;
  return origin;
}
