import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { createSiteFile, deleteSiteFile, listSiteFiles, resolveSiteFiles, updateSiteFile } from "./controller.ts";

export default defineRouteModule("cms-file", {
  routes: [
    defineRoute("GET admin.cms-file.list", { handler: listSiteFiles }),
    defineRoute("POST admin.cms-file.resolve", { handler: resolveSiteFiles }),
    defineRoute("POST admin.cms-file.create", { handler: createSiteFile }),
    defineRoute("PATCH admin.cms-file.update", { handler: updateSiteFile }),
    defineRoute("DELETE admin.cms-file.delete", { handler: deleteSiteFile }),
  ],
});
