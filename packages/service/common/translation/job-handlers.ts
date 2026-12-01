import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { AI } from "../ai/contracts.ts";
import { defineJobHandler } from "../queue/service.ts";
import { defineBackgroundHandlers } from "../queue/service.ts";
import type { Queue } from "../queue/model/contracts.ts";
import type { Translation } from "./contracts.ts";
import { translationSyncGroupJob, translationTranslateKeyJob } from "./jobs.ts";
import { runSyncGroup, runTranslateKey } from "./run.ts";

export const handlers = defineBackgroundHandlers([
  defineJobHandler(translationTranslateKeyJob, {
    required: ["database", "cache", "translation", "queue", "ai"],
    create(capabilities) {
      const dependencies = {
        database: capabilities.get("database") as Database,
        cache: capabilities.get("cache") as Cache,
        translation: capabilities.get("translation") as Translation,
        queue: capabilities.get("queue") as Queue,
        ai: capabilities.get("ai") as AI,
      };
      return async (payload, context) => runTranslateKey(dependencies, payload, context.signal);
    },
  }),
  defineJobHandler(translationSyncGroupJob, {
    required: ["database", "queue", "cache"],
    create(capabilities) {
      const dependencies = {
        database: capabilities.get("database") as Database,
        queue: capabilities.get("queue") as Queue,
        cache: capabilities.get("cache") as Cache,
      };
      return async (payload) => runSyncGroup(dependencies, payload);
    },
  }),
]);
