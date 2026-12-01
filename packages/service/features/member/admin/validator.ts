import { defineValidator } from "../../../common/route/validator.ts";

const sessionStates = ["active", "revoked", "expired"] as const;
const accountStatuses = ["active", "inactive"] as const;

export const memberAdminValidator = defineValidator((s) => ({
  activity: s.object({
    from: s.single(s.string().date()),
    to: s.single(s.string().date()),
    timezone: s.single(s.string().trim().min(1).max(64)).default("UTC"),
  }),
  accounts: s.object({
    page: s.single(s.coerce.integer().min(1)).default(1),
    pageSize: s.single(s.coerce.integer().min(1).max(100)).default(10),
    keyword: s.single(s.string().trim().min(1).max(200)).optional(),
    status: s.single(s.enum(accountStatuses)).optional(),
  }),
  sessions: s.object({
    page: s.single(s.coerce.integer().min(1)).default(1),
    pageSize: s.single(s.coerce.integer().min(1).max(100)).default(10),
    keyword: s.single(s.string().trim().min(1).max(200)).optional(),
    state: s.single(s.enum(sessionStates)).optional(),
    accountId: s.single(s.string().uuid()).optional(),
  }),
  revoke: s.object({
    id: s.string().uuid(),
  }),
  status: s.object({
    id: s.string().uuid(),
    status: s.enum(accountStatuses),
  }),
}));
