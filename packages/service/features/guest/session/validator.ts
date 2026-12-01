import { defineValidator } from "../../../common/route/validator.ts";
import { authVariablesFit } from "../../../common/auth/policy.ts";

export const guestSessionValidator = defineValidator((s) => ({
  create: s.object({
    deviceId: s.string().trim().min(1).max(96).optional(),
    deviceName: s.string().trim().max(128).nullable().optional(),
    clientType: s.string().trim().min(1).max(32).optional(),
    variables: s.record(s.string(), s.json()).check(authVariablesFit).optional(),
  }),
  refresh: s.object({
    refreshToken: s.string().trim().min(1).max(180).optional(),
  }),
}));
