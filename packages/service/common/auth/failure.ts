import { ChallengeTicketError } from "../challenge/service.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { RequestContext } from "../route/controller.ts";
import { AuthConflict, AuthNotFound, AuthRejected } from "./errors.ts";

export function failAuth(ctx: RequestContext, error: unknown): never {
  if (error instanceof AuthRejected || error instanceof ChallengeTicketError) {
    ctx.fail(401, "auth_credentials_invalid", "Authentication failed");
  }
  if (error instanceof AuthConflict || isDatabaseConstraintError(error, "unique")) {
    ctx.fail(409, "auth_contact_conflict", "Contact is already used");
  }
  if (error instanceof AuthNotFound) {
    ctx.fail(404, "auth_session_not_found", "Session was not found");
  }
  throw error;
}
