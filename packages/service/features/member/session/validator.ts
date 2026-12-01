import { defineValidator } from "../../../common/route/validator.ts";
import { authVariablesFit } from "../../../common/auth/policy.ts";

export const memberSessionValidator = defineValidator((s) => ({
  create: s.object({
    identifier: s.string().trim().min(1).max(320),
    password: s.string().min(1).max(256),
    verificationTicket: s.string().trim().min(1).max(180),
    deviceId: s.string().trim().min(1).max(96).optional(),
    deviceName: s.string().trim().max(128).nullable().optional(),
    clientType: s.string().trim().min(1).max(32).optional(),
    variables: s.record(s.string(), s.json()).check(authVariablesFit).optional(),
  }),
  refresh: s.object({
    refreshToken: s.string().trim().min(1).max(180).optional(),
  }),
  revoke: s.object({
    sessionId: s.string().trim().min(1).max(36),
  }),
}));
