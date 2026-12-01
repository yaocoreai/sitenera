import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { createRedirect, deleteRedirect, listRedirects, updateRedirect } from "./controller.ts";

export default defineRouteModule("cms-redirect", {
  routes: [
    defineRoute("GET admin.cms-redirect.list", { handler: listRedirects }),
    defineRoute("POST admin.cms-redirect.create", { handler: createRedirect }),
    defineRoute("PATCH admin.cms-redirect.update", { handler: updateRedirect }),
    defineRoute("DELETE admin.cms-redirect.delete", { handler: deleteRedirect }),
  ],
});
