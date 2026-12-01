import { defineValidator } from "../../../common/route/validator.ts";

export const adminAgentValidator = defineValidator((s) => ({
  create: s.object({
    name: s.string().trim().min(1).max(64),
    currentPassword: s.string().min(1).max(256),
  }),
  update: s.object({
    id: s.string().trim().min(1).max(36),
    remark: s.string().trim().max(200),
  }),
  delete: s.object({
    id: s.string().trim().min(1).max(36),
  }),
}));
