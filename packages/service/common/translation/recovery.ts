import type { Cache, Database } from "@platform/capability/contracts.ts";
import { defineScheduleHandler } from "../queue/service.ts";
import { defineBackgroundHandlers } from "../queue/service.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { runTranslationMaintenance } from "./service.ts";
import { translationReconcileSchedule } from "./schedule.ts";

export const handlers = defineBackgroundHandlers([
  defineScheduleHandler(translationReconcileSchedule, {
    required: ["database", "cache", "queue"],
    create(capabilities) {
      const dependencies = {
        database: capabilities.get("database") as Database,
        cache: capabilities.get("cache") as Cache,
        queue: capabilities.get("queue") as Queue,
      };
      return () => runTranslationMaintenance(dependencies);
    },
  }),
]);
