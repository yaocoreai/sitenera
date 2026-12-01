import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  readGuestAccounts,
  readGuestActivityRoute,
  readGuestSessions,
  revokeGuestAccountRoute,
  revokeGuestSessionRoute,
} from "./controller.ts";

export default defineRouteModule("guest", {
  routes: [
    defineRoute("GET admin.guest.activity", { handler: readGuestActivityRoute }),
    defineRoute("GET admin.guest.accounts", { handler: readGuestAccounts }),
    defineRoute("GET admin.guest.sessions", { handler: readGuestSessions }),
    defineRoute("POST admin.guest.revoke-session", { handler: revokeGuestSessionRoute }),
    defineRoute("POST admin.guest.revoke-account", { handler: revokeGuestAccountRoute }),
  ],
});
