import type { Database } from "@platform/capability/contracts.ts";
import { defineJobHandler } from "../queue/service.ts";
import { defineBackgroundHandlers } from "../queue/service.ts";
import type { Queue } from "../queue/model/contracts.ts";
import type { Storage } from "./contracts.ts";
import {
  cleanupExpiredStorageUploadSessions,
  cleanupStorageUploadSession,
  storageCleanupExpiredUploadSessionsJob,
  storageCleanupUploadSessionJob,
  storageSweepPhysicalDeletesJob,
  sweepStoragePhysicalDeletes,
} from "./cleanup-jobs.ts";

export const handlers = defineBackgroundHandlers([
  defineJobHandler(storageCleanupUploadSessionJob, {
    required: ["database", "storage"],
    create(capabilities) {
      const jobs = {
        database: capabilities.get("database") as Database,
        storage: capabilities.get("storage") as Storage,
      };
      return async (payload) => cleanupStorageUploadSession(payload, jobs);
    },
  }),
  defineJobHandler(storageCleanupExpiredUploadSessionsJob, {
    required: ["database", "storage", "queue"],
    create(capabilities) {
      const jobs = {
        database: capabilities.get("database") as Database,
        storage: capabilities.get("storage") as Storage,
        queue: capabilities.get("queue") as Queue,
      };
      return async (payload, context) =>
        cleanupExpiredStorageUploadSessions(payload, jobs, context.requestId);
    },
  }),
  defineJobHandler(storageSweepPhysicalDeletesJob, {
    required: ["database", "storage", "queue"],
    create(capabilities) {
      const jobs = {
        database: capabilities.get("database") as Database,
        storage: capabilities.get("storage") as Storage,
        queue: capabilities.get("queue") as Queue,
      };
      return async (payload, context) => sweepStoragePhysicalDeletes(payload, jobs, context.requestId);
    },
  }),
]);
