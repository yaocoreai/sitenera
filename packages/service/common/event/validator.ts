import { defineValidator } from "../route/validator.ts";

const replayStatuses = [
  "dispatch_failed",
  "consume_failed",
  "dead_letter",
  "unknown_outcome",
] as const;

export const eventValidator = defineValidator((s) => {
  const id = s
    .string()
    .trim()
    .min(1)
    .max(255)
    .pattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
  const key = s.string().trim().min(1).max(512);
  return {
    list: s.object({
      eventKey: s.single(key).optional(),
      subscriberKey: s.single(key).optional(),
      eventId: s.single(id).optional(),
      status: s.single(s.string().trim().min(1).max(32)).optional(),
      cursor: s.single(s.string().trim().min(1).max(512)).optional(),
      limit: s.single(s.coerce.integer().min(1).max(100)).default(20),
    }),
    read: s.object({
      deliveryId: s.single(id),
    }),
    replay: s.object({
      statuses: s.array(s.enum(replayStatuses)).min(1).unique(),
      deliveryId: id.optional(),
      deliveryIds: s.array(id).min(1).max(100).unique().optional(),
      eventId: id.optional(),
      eventKey: key.optional(),
      subscriberKey: key.optional(),
    }),
  };
});
