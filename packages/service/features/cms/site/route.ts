import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { readSite, readSiteIcon, updateSite } from "./controller.ts";

export default defineRouteModule("cms-site", {
  routes: [
    defineRoute("GET admin.cms-site.read", { handler: readSite }),
    defineRoute("PATCH admin.cms-site.update", { handler: updateSite }),
    defineRoute("GET public.cms-site.icon", { handler: readSiteIcon }),
  ],
});
