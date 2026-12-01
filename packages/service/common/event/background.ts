import type { Database } from "@platform/capability/contracts.ts";
import { defineBackgroundContribution, defineScheduleHandler } from "../queue/service.ts";
import { defineSchedule } from "../schedule/service.ts";

const reconcile = defineSchedule({
  key: "event.reconcile-terminal",
  cron: "17 * * * *",
  replaySafety: "idempotent",
});

export const background = defineBackgroundContribution({
  schedules: [{
    definition: reconcile,
    async loadHandler() {
      const { reconcileTerminalEventLogs } = await import("./maintenance.ts");
      return defineScheduleHandler(reconcile, {
        required: ["database"],
        create(capabilities) {
          const database = capabilities.get("database") as Database;
          return async (_trigger, context) => {
            const limit = 100;
            for (let pass = 0; pass < 10 && !context.signal.aborted; pass++) {
              if (await reconcileTerminalEventLogs(database, limit) < limit) break;
            }
          };
        },
      });
    },
  }],
});
