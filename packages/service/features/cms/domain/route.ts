import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { createDomain, deleteDomain, listDomains, reorderDomains, submitIndexNow, updateDomain } from "./controller.ts";

export default defineRouteModule("cms-domain", {
  routes: [
    defineRoute("GET admin.cms-domain.list", { handler: listDomains }),
    defineRoute("POST admin.cms-domain.create", { handler: createDomain }),
    defineRoute("PATCH admin.cms-domain.update", { handler: updateDomain }),
    defineRoute("POST admin.cms-domain.reorder", { handler: reorderDomains }),
    defineRoute("POST admin.cms-domain.indexnow", { handler: submitIndexNow }),
    defineRoute("DELETE admin.cms-domain.delete", { handler: deleteDomain }),
  ],
});
