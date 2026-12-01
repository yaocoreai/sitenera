import { defineValidator } from "../../../common/route/validator.ts";

export const merchantValidator = defineValidator((s) => ({
  save: s.object({
    moduleId: s.string().uuid(),
    content: s.unknown(),
  }),
  remove: s.object({
    moduleId: s.single(s.string().uuid()),
  }),
  export: s.object({
    moduleId: s.single(s.string().uuid()),
    domainId: s.single(s.string().uuid()),
    locale: s.single(s.string().trim().min(1).max(35)),
  }),
}));
