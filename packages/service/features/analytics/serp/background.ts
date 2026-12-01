import { dispatchMinute } from "./cadence.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { ObjectStorage } from "@platform/storage/contracts.ts";
import type { Config } from "../../../common/config/contracts.ts";
import type { CryptoService } from "../../../common/crypto/contracts.ts";
import type { Queue } from "../../../common/queue/model/contracts.ts";
import { defineJobHandler, defineScheduledJobHandler } from "../../../common/queue/service.ts";
import { defineSchedule } from "../../../common/schedule/service.ts";
import { engines } from "./provider.ts";
import { dispatchJob, sampleJob } from "./jobs.ts";
import { dispatchSamples, runSample } from "./work.ts";

export const serpSchedules = engines.map(engine => defineSchedule({
  key: "analytics.serp-" + engine, revision: 1, cron: dispatchMinute[engine] + " 9 * * *", replaySafety: "idempotent",
}));
export const serpHandlers = [
  ...serpSchedules.map((schedule, i) => defineScheduledJobHandler(schedule, dispatchJob, at => ({
    day: at.slice(0, 10), engine: engines[i]!, after: "",
  }))),
  defineJobHandler(dispatchJob, { required: ["database", "config", "queue"], create(caps) {
    return input => dispatchSamples(caps.get("database") as Database, caps.get("config") as Config, caps.get("queue") as Queue, input);
  }}),
  defineJobHandler(sampleJob, { required: ["database", "config", "crypto", "storage"], create(caps) {
    return ({ id, channelId, scheduled }, ctx) => runSample(caps.get("database") as Database, caps.get("config") as Config, caps.get("crypto") as CryptoService,
      caps.get("storage") as ObjectStorage, id, ctx.signal, channelId, scheduled);
  }}),
];
