import { defineScheduleHandler } from "../queue/service.ts";
import { defineBackgroundHandlers } from "../queue/service.ts";
import type { Queue } from "../queue/model/contracts.ts";
import {
  scheduleStoragePhysicalDeleteSweep,
  scheduleStorageUploadCleanup,
  storagePhysicalDeleteSweepSchedule,
  storageUploadCleanupSchedule,
} from "./cleanup-jobs.ts";

export const handlers = defineBackgroundHandlers([
  defineScheduleHandler(storageUploadCleanupSchedule, {
    required: ["queue"],
    create(capabilities) {
      const queue = capabilities.get("queue") as Queue;
      return async (trigger, context) => {
        await scheduleStorageUploadCleanup(queue, context.requestId, trigger.scheduledAt);
      };
    },
  }),
  defineScheduleHandler(storagePhysicalDeleteSweepSchedule, {
    required: ["queue"],
    create(capabilities) {
      const queue = capabilities.get("queue") as Queue;
      return async (_trigger, context) => {
        await scheduleStoragePhysicalDeleteSweep(queue, context.requestId);
      };
    },
  }),
]);
