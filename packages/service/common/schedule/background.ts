import type { Database } from "@platform/capability/contracts.ts";
import { defineBackgroundContribution, defineScheduleHandler } from "../queue/service.ts";
import { defineSchedule } from "./definition.ts";

const repairClocks = defineSchedule({
  key: "schedule.repair-clocks",
  cron: "43 * * * *",
  replaySafety: "idempotent",
});

export const background = defineBackgroundContribution({
  schedules: [{
    definition: repairClocks,
    async loadHandler() {
      const { repairUnreadableClocks } = await import("./clock-repair.ts");
      return defineScheduleHandler(repairClocks, {
        required: ["database"],
        create(capabilities) {
          const database = capabilities.get("database") as Database;
          return async (_trigger, context) => {
            for (let pass = 0; pass < 10 && !context.signal.aborted; pass++) {
              if (!(await repairUnreadableClocks(database, context.triggeredAt, 100))) break;
            }
          };
        },
      });
    },
  }],
});
