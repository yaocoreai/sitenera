import { s } from "@platform/schema/index.ts";
import { defineJob } from "../../../common/queue/service.ts";
import { engines } from "./provider.ts";

export const sampleJob = defineJob({
  key: "analytics.serp-sample", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 3, replaySafety: "manual",
  payload: s.object({ scheduled: s.boolean().optional(), id: s.string().min(1), channelId: s.string().uuid().optional() }),
});

export const dispatchJob = defineJob({
  key: "analytics.serp-dispatch", revision: 1, delivery: "persistent", defaultQueueKey: "default",
  payloadVersion: 1, maxAttempts: 5, replaySafety: "idempotent",
  payload: s.object({ day: s.string(), engine: s.enum(engines), after: s.string(), afterChannel: s.string().uuid().optional() }),
});
