import type { AppContext } from "../../common/app/context.ts";
import { orm } from "@platform/database/builder.ts";
import { AuthRejected } from "../../common/auth/errors.ts";
import { failAuth } from "../../common/auth/failure.ts";
import type { RequestContext } from "../../common/route/controller.ts";
import { adminAccountTable } from "./tables.ts";

export class AdminCredentialError extends Error {
  readonly reason: "required" | "rate_limited" | "invalid" | "changed";

  constructor(reason: AdminCredentialError["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

export async function requireAdminCurrentPassword(
  app: AppContext,
  accountId: string,
  passwordHash: string,
  currentPassword: string | undefined,
) {
  if (!currentPassword) throw new AdminCredentialError("required");
  if (!await (await app.coordination()).claim(`admin:current-password:${accountId}`, 1_000)) {
    throw new AdminCredentialError("rate_limited");
  }
  if (!await (await app.crypto()).verifyPassword(currentPassword, passwordHash)) {
    throw new AdminCredentialError("invalid");
  }
}

export async function verifyAdminAccountPassword(app: AppContext, accountId: string, currentPassword: string) {
  const account = await orm(await app.database()).table(adminAccountTable.name)
    .where("id", accountId).where("status", "active")
    .select("password_hash").first<{ password_hash: string }>();
  if (!account) throw new AuthRejected();
  await requireAdminCurrentPassword(app, accountId, account.password_hash, currentPassword);
}

export function failAdminCredentialChange(ctx: RequestContext, error: unknown): never {
  if (error instanceof AdminCredentialError) {
    switch (error.reason) {
      case "required":
        ctx.fail(403, "admin_current_password_required", "Enter your current password.");
      case "invalid":
        ctx.fail(403, "admin_current_password_invalid", "The current password is incorrect.");
      case "rate_limited":
        ctx.header("retry-after", "1");
        ctx.fail(429, "admin_password_check_rate_limited", "Wait a moment before trying again.", { retryAfterSeconds: 1 });
      case "changed":
        ctx.fail(409, "admin_credentials_changed", "Administrator credentials changed. Try again.");
    }
  }
  failAuth(ctx, error);
}
