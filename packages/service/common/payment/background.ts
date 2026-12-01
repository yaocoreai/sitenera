import { defineBackgroundContribution } from "../queue/service.ts";
import { defineJobModules } from "../queue/service.ts";
import { paymentReconcileScheduleModules, reconciliationJobs } from "./schedule.ts";
import { paymentEvents, paymentProcessWebhookJob, paymentPublishEventJob } from "./events.ts";

export const background = defineBackgroundContribution({
  events: paymentEvents,
  schedules: paymentReconcileScheduleModules,
  jobs: [
    ...defineJobModules({ definitions: [paymentPublishEventJob, paymentProcessWebhookJob], loadHandlers: () => import("./event-handlers.ts") }),
    ...defineJobModules({ definitions: reconciliationJobs, loadHandlers: () => import("./reconciliation.ts") }),
  ],
});
