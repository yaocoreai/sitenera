import { serpSchedules, serpHandlers } from "./serp/background.ts";
import { dispatchJob, sampleJob } from "./serp/jobs.ts";
import type { Config } from "../../common/config/contracts.ts";
import { s } from "@platform/schema/index.ts";
import { syncBingReport } from "./bing-performance.ts";
import { syncSearchReport } from "./search-performance.ts";
import type { CryptoService } from "../../common/crypto/contracts.ts";
import { defineBackgroundContribution } from "../../common/queue/service.ts";
import { defineJob, defineJobHandler, defineJobModules, defineScheduledJobHandler } from "../../common/queue/service.ts";
import { defineBackgroundHandlers } from "../../common/queue/service.ts";
import { defineScheduleModules } from "../../common/queue/service.ts";
import { defineSchedule } from "../../common/schedule/service.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import { analyticsRollupClock, closeAnalyticsPeriods } from "./rollup.ts";

export const analyticsRollupSchedule = defineSchedule({
  key: "analytics.rollup",
  revision: 2,
  cron: "15 * * * *",
  replaySafety: "idempotent",
});

export const searchSchedule = defineSchedule({
  key: "analytics.search-performance", revision: 2, cron: "10 9 * * *", replaySafety: "idempotent",
});

export const bingSchedule = defineSchedule({
  key: "analytics.bing-performance", revision: 2, cron: "15 9 * * *", replaySafety: "idempotent",
});

const reportSyncJob = defineJob({
  key: "analytics.sync-search-report",
  revision: 1,
  delivery: "persistent",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 5,
  replaySafety: "idempotent",
  payload: s.object({
    provider: s.enum(["google", "bing"] as const),
    scheduledAt: s.string().datetime(),
  }),
});

const rollupJob = defineJob({
  key: "analytics.close-periods",
  revision: 1,
  delivery: "persistent",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 5,
  replaySafety: "idempotent",
  payload: s.object({ scheduledAt: s.string().datetime() }),
});

export const handlers = defineBackgroundHandlers([
  ...serpHandlers,
  defineScheduledJobHandler(searchSchedule, reportSyncJob, scheduledAt => ({ provider: "google" as const, scheduledAt })),
  defineScheduledJobHandler(bingSchedule, reportSyncJob, scheduledAt => ({ provider: "bing" as const, scheduledAt })),
  defineJobHandler(reportSyncJob, {
    required: ["database", "config", "crypto"],
    create(capabilities) {
      const db = capabilities.get("database") as Database;
      const config = capabilities.get("config") as Config;
      const secrets = capabilities.get("crypto") as CryptoService;
      return ({ provider }, context) => provider === "google"
        ? syncSearchReport(db, config, secrets, context.signal)
        : syncBingReport(db, config, secrets, context.signal);
    },
  }),
  defineScheduledJobHandler(analyticsRollupSchedule, rollupJob, scheduledAt => ({ scheduledAt })),
  defineJobHandler(rollupJob, {
    required: ["database", "telemetry"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const telemetry = capabilities.get("telemetry") as TelemetryEngine;
      return async ({ scheduledAt }) => {
        await closeAnalyticsPeriods(database, telemetry, analyticsRollupClock(scheduledAt));
      };
    },
  }),
]);

export const analyticsScheduleModules = defineScheduleModules({
  definitions: [analyticsRollupSchedule, searchSchedule, bingSchedule, ...serpSchedules],
  loadHandlers: () => import("./background.ts"),
});

export const background = defineBackgroundContribution({
  jobs: defineJobModules({ definitions: [reportSyncJob, rollupJob, dispatchJob, sampleJob], loadHandlers: () => import("./background.ts") }),
  schedules: analyticsScheduleModules,
});
