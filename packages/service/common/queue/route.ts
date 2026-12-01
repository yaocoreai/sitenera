import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  cancelAdminQueueJobs,
  listAdminQueueJobs,
  readAdminQueueJob,
  readAdminQueueRegistry,
  readAdminQueueRuntime,
  replayAdminQueueJobs,
} from "./admin.ts";

export default defineRouteModule("queue", {
  routes: [
    defineRoute("GET admin.queue.registry-read", { handler: readAdminQueueRegistry }),
    defineRoute("GET admin.queue.runtime-read", { handler: readAdminQueueRuntime }),
    defineRoute("GET admin.queue.job-list", { handler: listAdminQueueJobs }),
    defineRoute("GET admin.queue.job-read", { handler: readAdminQueueJob }),
    defineRoute("POST admin.queue.job-replay", { handler: replayAdminQueueJobs }),
    defineRoute("POST admin.queue.job-cancel", { handler: cancelAdminQueueJobs }),
  ],
});
