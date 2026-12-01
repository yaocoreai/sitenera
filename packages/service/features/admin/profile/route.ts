import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import {
  changeAdminEmail,
  changeAdminPassword,
  changeAdminOpsAccess,
  generateAdminOpsKey,
  readAdminProfile,
  requestAdminPassword,
  requestAdminPasswordCode,
  resetAdminPasswordRoute,
  updateAdminProfile,
} from "./controller.ts";

export default defineRouteModule("admin-profile", {
  routes: [
    defineRoute("GET admin.admin-profile.read", { handler: readAdminProfile }),
    defineRoute("PATCH admin.admin-profile.update", { handler: updateAdminProfile }),
    defineRoute("POST admin.admin-profile.email", { handler: changeAdminEmail }),
    defineRoute("POST admin.admin-profile.password", { handler: changeAdminPassword }),
    defineRoute("POST admin.admin-profile.ops", { handler: changeAdminOpsAccess }),
    defineRoute("POST admin.admin-profile.ops-key", { handler: generateAdminOpsKey }),
    defineRoute("POST public.admin-profile.password-request", { handler: requestAdminPassword }),
    defineRoute("POST public.admin-profile.password-code", { handler: requestAdminPasswordCode }),
    defineRoute("POST public.admin-profile.password-reset", { handler: resetAdminPasswordRoute }),
  ],
});
