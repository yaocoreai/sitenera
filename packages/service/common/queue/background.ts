import type { Database } from "@platform/capability/contracts.ts";
import { defineSchedule } from "../schedule/service.ts";
import { defineBackgroundContribution } from "./contribution.ts";
import { defineScheduleHandler } from "./handler.ts";

const cleanup = defineSchedule({
  key: "queue.clean-completed",
  cron: "*/5 * * * *",
  replaySafety: "idempotent",
});

export const background = defineBackgroundContribution({
  schedules: [{
    definition: cleanup,
    async loadHandler() {
      const { cleanCompletedBackgroundRecords } = await import("./retention.ts");
      return defineScheduleHandler(cleanup, {
        required: ["database"],
        create(capabilities) {
          const database = capabilities.get("database") as Database;
          return async (_trigger, context) => {
            const deadline = performance.now() + 15_000;
            while (!context.signal.aborted && performance.now() < deadline) {
              const counts = await cleanCompletedBackgroundRecords(database, 100, context.triggeredAt);
              context.reportCleanup?.(counts);
              if (!counts.hasMore) break;
            }
          };
        },
      });
    },
  }],
});
