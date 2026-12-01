import { defineRoute } from "../../common/route/definition.ts";
import { defineRouteModule } from "../../common/route/module.ts";
import { createInstallAdmin, issueInstallSettingTicketRoute, readInstall } from "./controller.ts";

export default defineRouteModule("install", {
  routes: [
    defineRoute("GET public.install.status", { handler: readInstall }),
    defineRoute("POST public.install.setting-ticket", { handler: issueInstallSettingTicketRoute }),
    defineRoute("POST public.install.setup", { handler: createInstallAdmin }),
  ],
});
