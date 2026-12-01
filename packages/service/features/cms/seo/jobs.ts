import { s, type Infer } from "@platform/schema/index.ts";
import { defineJob } from "../../../common/queue/service.ts";
import { defineSchedule } from "../../../common/schedule/service.ts";

const pageId = s.string().trim().min(36).max(36);
const attemptId = s.string().trim().min(36).max(36);

export const cmsSeoSyncLocalesPayload = s.object({
  cursor: pageId.optional(),
});

export const cmsSeoFillPagePayload = s.object({
  pageId,
  attemptId,
});

export type CmsSeoSyncLocalesPayload = Infer<typeof cmsSeoSyncLocalesPayload>;
export type CmsSeoFillPagePayload = Infer<typeof cmsSeoFillPagePayload>;

export const cmsSeoSyncLocalesJob = defineJob({
  key: "cms.seo.sync-locales",
  revision: 1,
  delivery: "direct",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 3,
  replaySafety: "idempotent",
  payload: cmsSeoSyncLocalesPayload,
});

export const cmsSeoFillPageJob = defineJob({
  key: "cms.seo.fill-page",
  revision: 1,
  delivery: "direct",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 1,
  replaySafety: "idempotent",
  payload: cmsSeoFillPagePayload,
});

export const cmsSeoReconcileSchedule = defineSchedule({
  key: "cms.seo.reconcile",
  revision: 1,
  cron: "*/5 * * * *",
  replaySafety: "idempotent",
});
