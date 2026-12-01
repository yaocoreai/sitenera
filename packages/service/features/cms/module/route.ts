import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { listModules } from "./controller.ts";

export default defineRouteModule("cms-module", {
  routes: [
    defineRoute("GET admin.cms-module.list", { handler: listModules }),
  ],
});
