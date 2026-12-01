import { defineBackgroundContribution } from "../queue/service.ts";
import { defineJobModules, defineScheduleModules } from "../queue/service.ts";
import { translationSyncGroupJob, translationTranslateKeyJob } from "./jobs.ts";
import { translationReconcileSchedule } from "./schedule.ts";

export const translationJobModules = defineJobModules({
  definitions: [translationTranslateKeyJob, translationSyncGroupJob],
  loadHandlers: () => import("./job-handlers.ts"),
});

export const background = defineBackgroundContribution({
  jobs: translationJobModules,
  schedules: defineScheduleModules({
    definitions: [translationReconcileSchedule],
    loadHandlers: () => import("./recovery.ts"),
  }),
});
