import { s, type Infer } from "@platform/schema/index.ts";
import { defineJob } from "../../common/queue/service.ts";

const cmsTranslationApplyRecordPayload = s.object({
  key: s.string().trim().min(1).max(628),
  locale: s.string().trim().min(1).max(32),
  revision: s.integer().min(1),
  claimId: s.string().uuid().optional(),
  removed: s.boolean().optional(),
});

export type CmsTranslationApplyRecordPayload = Infer<typeof cmsTranslationApplyRecordPayload>;

export const cmsTranslationApplyRecordJob = defineJob({
  key: "cms.translation.apply-record",
  revision: 2,
  delivery: "direct",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 3,
  replaySafety: "idempotent",
  payload: cmsTranslationApplyRecordPayload,
});

export const warmTranslatedHomepagesJob = defineJob({
  key: "cms.translation.warm-homepages", revision: 1, delivery: "direct", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 2, replaySafety: "idempotent",
  payload: s.object({ generation: s.string().uuid(), locales: s.array(s.string().min(1).max(32)).min(1) }),
});

export const publishTranslationReleaseJob = defineJob({
  key: "cms.translation.publish-release", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 8, replaySafety: "idempotent",
  payload: s.object({ locale: s.string().min(1).max(32), generation: s.string().min(44).max(44) }),
});
