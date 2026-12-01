import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { createAgentToken, listAgentCredentials, removeAgentToken, updateAgentRemark } from "./controller.ts";

export default defineRouteModule("admin-agent", {
  routes: [
    defineRoute("POST admin.admin-agent.create", { handler: createAgentToken }),
    defineRoute("GET admin.admin-agent.list", { handler: listAgentCredentials }),
    defineRoute("PATCH admin.admin-agent.update", { handler: updateAgentRemark }),
    defineRoute("DELETE admin.admin-agent.delete", { handler: removeAgentToken }),
  ],
});
