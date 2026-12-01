import { defineValidator } from "../route/validator.ts";

const replayStatuses = ["failed", "consume_failed", "unknown_outcome"] as const;

export const scheduleValidator = defineValidator((s) => {
  const runId = s
    .string()
    .trim()
    .min(1)
    .max(255)
    .pattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
  const key = s.string().trim().min(1).max(512);
  return {
    list: s.object({
      scheduleKey: s.single(key).optional(),
      status: s.single(s.string().trim().min(1).max(32)).optional(),
      cursor: s.single(s.string().trim().min(1).max(512)).optional(),
      limit: s.single(s.coerce.integer().min(1).max(100)).default(20),
    }),
    read: s.object({
      runId: s.single(runId),
    }),
    clock: s.object({ scheduleKey: key, enabled: s.boolean() }),
    trigger: s.object({
      scheduleKey: key,
      scheduledAt: s.string().trim().min(1).max(64).optional(),
    }),
    replay: s.object({
      statuses: s.array(s.enum(replayStatuses)).min(1).unique(),
      runId: runId.optional(),
      runIds: s.array(runId).min(1).max(20).unique().optional(),
      scheduleKey: key.optional(),
    }),
  };
});
