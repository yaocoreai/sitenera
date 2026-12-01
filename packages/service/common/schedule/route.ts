import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  listAdminScheduleRuns,
  readAdminScheduleRegistry,
  readAdminScheduleRun,
  readAdminScheduleRuntime,
  replayAdminScheduleRuns,
  triggerAdminScheduleRun,
  updateAdminScheduleClock,
} from "./admin.ts";

export default defineRouteModule("schedule", {
  routes: [
    defineRoute("GET admin.schedule.registry-read", { handler: readAdminScheduleRegistry }),
    defineRoute("GET admin.schedule.runtime-read", { handler: readAdminScheduleRuntime }),
    defineRoute("GET admin.schedule.run-list", { handler: listAdminScheduleRuns }),
    defineRoute("GET admin.schedule.run-read", { handler: readAdminScheduleRun }),
    defineRoute("POST admin.schedule.clock-update", { handler: updateAdminScheduleClock }),
    defineRoute("POST admin.schedule.run-trigger", { handler: triggerAdminScheduleRun }),
    defineRoute("POST admin.schedule.run-replay", { handler: replayAdminScheduleRuns }),
  ],
});
