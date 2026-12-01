import { isSmtpAddress } from "../../../common/email/service.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const memberProfileValidator = defineValidator((s) => {
  const email = s.string().trim().max(254).email().check(isSmtpAddress);
  const password = s.string().min(1).max(256);
  return {
    update: s.object({
      name: s.string().trim().min(1).max(128).optional(),
    }),
    email: s.object({
      email,
      verificationTicket: s.string().trim().min(1).max(180),
    }),
    password: s.object({ password }),
    passwordRequest: s.object({ email }),
    passwordReset: s.object({
      credential: s.string().trim().min(1).max(180),
      password,
    }),
  };
});
