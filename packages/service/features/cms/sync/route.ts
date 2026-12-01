import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { syncTheme } from "./controller.ts";

export default defineRouteModule("cms-sync", {
  routes: [
    defineRoute("POST admin.cms-sync.sync", { handler: syncTheme }),
  ],
});
