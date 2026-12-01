import { isSmtpAddress } from "../../../common/email/service.ts";
import { defineValidator } from "../../../common/route/validator.ts";

export const adminProfileValidator = defineValidator((s) => {
  const email = s.string().trim().max(254).email().check(isSmtpAddress);
  const password = s.string().min(1).max(256);
  return {
    update: s.object({
      name: s.string().trim().min(1).max(128).optional(),
      account: s.string().trim().min(1).max(64).optional(),
    }),
    email: s.object({
      email,
      verificationTicket: s.string().trim().min(1).max(180),
      currentVerificationTicket: s.string().trim().min(1).max(180).optional(),
      currentPassword: password.optional(),
    }),
    password: s.object({ currentPassword: password, password }),
    ops: s.object({ enabled: s.boolean() }),
    passwordRequest: s.object({ email }),
    passwordCode: s.object({
      email,
      verificationTicket: s.string().trim().min(1).max(180),
    }),
    passwordReset: s.union([
      s.object({
        credential: s.string().trim().min(1).max(180),
        password,
      }),
      s.object({
        email,
        verificationTicket: s.string().trim().min(1).max(180),
        password,
      }),
    ]),
  };
});
