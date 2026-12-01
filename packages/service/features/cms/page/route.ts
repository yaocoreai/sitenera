import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { getPublicPage, previewDocumentRefs } from "./controller.ts";

export default defineRouteModule("cms-page", {
  routes: [
    defineRoute("GET public.cms-page.get", { handler: getPublicPage }),
    defineRoute("POST public.cms-page.preview-refs", { handler: previewDocumentRefs }),
  ],
});
