import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  createAdminSession,
  deleteAdminSession,
  listAdminSessions,
  readAdminSession,
  refreshAdmin,
  revokeAdminSession,
} from "./controller.ts";

export default defineRouteModule("admin-session", {
  routes: [
    defineRoute("POST public.admin-session.create", { handler: createAdminSession }),
    defineRoute("POST public.admin-session.refresh", { handler: refreshAdmin }),
    defineRoute("GET public.admin-session.read", {
      middlewares: ["admin-auth"],
      handler: readAdminSession,
    }),
    defineRoute("DELETE public.admin-session.delete", {
      middlewares: ["admin-auth"],
      handler: deleteAdminSession,
    }),
    defineRoute("GET admin.admin-session.list", { handler: listAdminSessions }),
    defineRoute("POST admin.admin-session.revoke", { handler: revokeAdminSession }),
  ],
});
