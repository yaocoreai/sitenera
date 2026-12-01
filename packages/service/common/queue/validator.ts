import { defineValidator } from "../route/validator.ts";

const replayStatuses = [
  "dispatch_failed",
  "consume_failed",
  "dead_letter",
  "unknown_outcome",
] as const;

export const queueValidator = defineValidator((s) => {
  const jobId = s
    .string()
    .trim()
    .min(1)
    .max(255)
    .pattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
  const key = s.string().trim().min(1).max(512);
  return {
    list: s.object({
      queueKey: s.single(key).optional(),
      jobKey: s.single(key).optional(),
      status: s.single(s.string().trim().min(1).max(32)).optional(),
      view: s.single(s.enum(["verification"] as const)).optional(),
      createdFrom: s.single(s.string().datetime()).optional(),
      cursor: s.single(s.string().trim().min(1).max(512)).optional(),
      limit: s.single(s.coerce.integer().min(1).max(100)).default(20),
    }),
    read: s.object({
      jobId: s.single(jobId),
    }),
    replay: s.object({
      statuses: s.array(s.enum(replayStatuses)).min(1).unique(),
      jobId: jobId.optional(),
      queueKey: key.optional(),
      jobKey: key.optional(),
    }),
    cancel: s.object({
      jobIds: s.array(jobId).min(1).max(100).unique(),
    }),
  };
});
