import type { RequestContext } from "../../../common/route/controller.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import { failAdminCredentialChange, verifyAdminAccountPassword } from "../current-password.ts";
import { requireAssistantBrowser } from "./bridge-tickets.ts";

const validator = defineValidator((s) => ({
  body: s.object({ currentPassword: s.string().min(1).max(256) }),
}));

export async function verifyAssistantCurrentPassword(ctx: RequestContext) {
  const { auth } = requireAssistantBrowser(ctx);
  const { currentPassword } = ctx.parse(validator.body, ctx.body, "body");
  try {
    await verifyAdminAccountPassword(ctx.app, auth.accountId, currentPassword);
  } catch (error) {
    failAdminCredentialChange(ctx, error);
  }
  return ctx.json({ verified: true });
}
