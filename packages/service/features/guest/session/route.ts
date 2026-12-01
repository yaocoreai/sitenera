import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { createGuest, deleteGuest, readGuest, refreshGuest } from "./controller.ts";

export default defineRouteModule("guest-session", {
  routes: [
    defineRoute("POST public.guest-session.create", { handler: createGuest }),
    defineRoute("POST public.guest-session.refresh", { handler: refreshGuest }),
    defineRoute("GET public.guest-session.read", {
      middlewares: ["guest-auth"],
      handler: readGuest,
    }),
    defineRoute("DELETE public.guest-session.delete", {
      middlewares: ["guest-auth"],
      handler: deleteGuest,
    }),
  ],
});
