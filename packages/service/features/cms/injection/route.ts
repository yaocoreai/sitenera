import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { createInjection, deleteInjection, getInjection, listInjections, updateInjection } from "./controller.ts";

export default defineRouteModule("cms-injection", {
  routes: [
    defineRoute("GET admin.cms-injection.list", { handler: listInjections }),
    defineRoute("GET admin.cms-injection.get", { handler: getInjection }),
    defineRoute("POST admin.cms-injection.create", { handler: createInjection }),
    defineRoute("PATCH admin.cms-injection.update", { handler: updateInjection }),
    defineRoute("DELETE admin.cms-injection.delete", { handler: deleteInjection }),
  ],
});
