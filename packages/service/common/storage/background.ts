import { defineBackgroundContribution } from "../queue/service.ts";
import {
  storageCleanupJobModules,
  storageUploadCleanupScheduleModules,
} from "./cleanup-jobs.ts";

export const background = defineBackgroundContribution({
  jobs: storageCleanupJobModules,
  schedules: storageUploadCleanupScheduleModules,
});
