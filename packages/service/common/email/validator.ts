import { defineValidator } from "../route/validator.ts";
import { emailAccountSchema, isSmtpAddress } from "./account.ts";

const singleLine = /^[^\r\n]+$/;

export const emailValidator = defineValidator((schema) => ({
  update: emailAccountSchema,
  test: schema.object({
    to: schema.string().trim().max(254).email().check(isSmtpAddress),
    subject: schema.string().trim().min(1).max(998).pattern(singleLine),
    text: schema.string().trim().min(1).max(10_000),
  }),
}));
