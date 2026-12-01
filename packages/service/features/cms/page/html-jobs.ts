import { s, type Infer } from "@platform/schema/index.ts";
import { defineBackgroundContribution, defineJob, defineJobModules } from "../../../common/queue/service.ts";

const targetFields = { url: s.string().max(2048), locale: s.string().min(1).max(32) };
const targetPayload = s.object({ ...targetFields, generation: s.string().max(64).optional() });
const payload = s.object({ ...targetFields, version: s.string().min(64).max(64), preparedTranslation: s.string().max(64).optional(),
  pagination: s.object({ page: s.integer().min(2).max(10_000), last: s.integer().min(2).max(10_000) }).optional() });
export type WarmPayload = Infer<typeof payload>;
export type Target = Infer<typeof targetPayload>;

export const staticInventoryShards = 6;

export const warmPageHtmlJob = defineJob({
  key: "cms.page-html.warm", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 2, replaySafety: "idempotent", payload,
});

export const flushPageHtmlPublicationJob = defineJob({
  key: "cms.page-html.flush", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 2, replaySafety: "idempotent", payload: targetPayload,
});

export const flushSiteHtmlPublicationJob = defineJob({
  key: "cms.site-html.flush", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 2, replaySafety: "idempotent",
  payload: s.object({ moduleId: s.string().uuid().optional(), afterUrl: s.string().max(2048).optional(),
    shard: s.integer().min(0).max(staticInventoryShards - 1).optional() }),
});

export const archiveHomepagePayloadJob = defineJob({
  key: "cms.homepage-payload.archive", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 2, replaySafety: "idempotent", payload,
});

export const pageHtmlBackground = {
  background: defineBackgroundContribution({ jobs: defineJobModules({
    definitions: [warmPageHtmlJob, flushPageHtmlPublicationJob],
    loadHandlers: () => import("../background.ts"),
  }) }),
};

export const siteHtmlBackground = {
  background: defineBackgroundContribution({ jobs: defineJobModules({
    definitions: [flushSiteHtmlPublicationJob],
    loadHandlers: () => import("../background.ts"),
  }) }),
};

export const homepagePayloadBackground = {
  background: defineBackgroundContribution({ jobs: defineJobModules({
    definitions: [archiveHomepagePayloadJob],
    loadHandlers: () => import("../background.ts"),
  }) }),
};
