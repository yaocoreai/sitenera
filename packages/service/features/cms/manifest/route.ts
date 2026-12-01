import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { createManifest, deleteManifest, listManifests, updateManifest } from "./controller.ts";

export default defineRouteModule("cms-manifest", {
  routes: [
    defineRoute("GET admin.cms-manifest.list", { handler: listManifests }),
    defineRoute("POST admin.cms-manifest.create", { handler: createManifest }),
    defineRoute("PATCH admin.cms-manifest.update", { handler: updateManifest }),
    defineRoute("DELETE admin.cms-manifest.delete", { handler: deleteManifest }),
  ],
});
