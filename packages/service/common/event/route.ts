import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  listAdminEventDeliveries,
  readAdminEventDelivery,
  readAdminEventRegistry,
  readAdminEventRuntime,
  replayAdminEventDeliveries,
} from "./admin.ts";

export default defineRouteModule("event", {
  routes: [
    defineRoute("GET admin.event.registry-read", { handler: readAdminEventRegistry }),
    defineRoute("GET admin.event.runtime-read", { handler: readAdminEventRuntime }),
    defineRoute("GET admin.event.delivery-list", { handler: listAdminEventDeliveries }),
    defineRoute("GET admin.event.delivery-read", { handler: readAdminEventDelivery }),
    defineRoute("POST admin.event.delivery-replay", { handler: replayAdminEventDeliveries }),
  ],
});
