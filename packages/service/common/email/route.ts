import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import { readAdminEmail, readAdminEmailUsage, testAdminEmail, updateAdminEmail } from "./controller.ts";

export default defineRouteModule("email", {
  routes: [
    defineRoute("GET admin.email.read", { handler: readAdminEmail }),
    defineRoute("GET admin.email.overview", { handler: readAdminEmailUsage }),
    defineRoute("PATCH admin.email.update", { handler: updateAdminEmail }),
    defineRoute("POST admin.email.test", { handler: testAdminEmail }),
  ],
});
