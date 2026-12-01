import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { readConsent, updateConsent } from "./controller.ts";

export default defineRouteModule("cms-consent", {
  routes: [
    defineRoute("GET admin.cms-consent.read", { handler: readConsent }),
    defineRoute("PATCH admin.cms-consent.update", { handler: updateConsent }),
  ],
});
