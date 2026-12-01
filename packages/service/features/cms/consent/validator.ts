import { defineValidator } from "../../../common/route/validator.ts";

export const consentValidator = defineValidator((s) => ({
  read: s.object({
    siteId: s.single(s.string().trim().min(1).max(64)).optional(),
  }),
  update: s.object({
    siteId: s.string().trim().min(1).max(64).optional(),
    expectedRevision: s.integer().min(1).optional(),
    consent: s.unknown().nullable(),
  }),
}));
