import { s } from "@platform/schema/index.ts";
import { defineBackgroundContribution } from "../../common/queue/service.ts";
import { defineJob, defineJobHandler, defineJobModules, defineScheduledJobHandler } from "../../common/queue/service.ts";
import { defineBackgroundHandlers } from "../../common/queue/service.ts";
import { defineScheduleModules } from "../../common/queue/service.ts";
import { defineSchedule } from "../../common/schedule/service.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import { chatActivityRollupClock, closeChatActivityPeriods } from "./rollup.ts";
import { removeExpiredChatPreviews } from "./preview.ts";

export const chatActivityRollupSchedule = defineSchedule({
  key: "chat.activity.rollup",
  revision: 2,
  cron: "15 * * * *",
  replaySafety: "idempotent",
});

const rollupJob = defineJob({
  key: "chat.activity.close-periods",
  revision: 1,
  delivery: "persistent",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 5,
  replaySafety: "idempotent",
  payload: s.object({ scheduledAt: s.string().datetime() }),
});

export const handlers = defineBackgroundHandlers([
  defineScheduledJobHandler(chatActivityRollupSchedule, rollupJob, scheduledAt => ({ scheduledAt })),
  defineJobHandler(rollupJob, {
    required: ["database", "telemetry"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const telemetry = capabilities.get("telemetry") as TelemetryEngine;
      return async ({ scheduledAt }) => {
        const now = chatActivityRollupClock(scheduledAt);
        await removeExpiredChatPreviews(database, now);
        await closeChatActivityPeriods(database, telemetry, now);
      };
    },
  }),
]);

export const chatScheduleModules = defineScheduleModules({
  definitions: [chatActivityRollupSchedule],
  loadHandlers: () => import("./background.ts"),
});

export const background = defineBackgroundContribution({
  jobs: defineJobModules({ definitions: [rollupJob], loadHandlers: () => import("./background.ts") }),
  schedules: chatScheduleModules,
});
