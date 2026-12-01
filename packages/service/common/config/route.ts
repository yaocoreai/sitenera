import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  deleteAdminConfig,
  getConfig,
  listAdminConfigs,
  readAdminConfig,
  readAdminConfigOverview,
  updateAdminConfig,
} from "./controller.ts";

export default defineRouteModule("config", {
  routes: [
    defineRoute("GET public.config.get", { handler: getConfig }),
    defineRoute("GET admin.config.list", { handler: listAdminConfigs }),
    defineRoute("GET admin.config.overview", { handler: readAdminConfigOverview }),
    defineRoute("GET admin.config.read", { handler: readAdminConfig }),
    defineRoute("PATCH admin.config.update", { handler: updateAdminConfig }),
    defineRoute("DELETE admin.config.delete", { handler: deleteAdminConfig }),
  ],
});
