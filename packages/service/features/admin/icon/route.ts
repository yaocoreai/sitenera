import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { readAdminIcon, readAdminName } from "./controller.ts";

export default defineRouteModule("admin", {
  routes: [
    defineRoute("GET public.admin.icon", { handler: readAdminIcon }),
    defineRoute("GET public.admin.name", { handler: readAdminName }),
  ],
});
