import { defineRoute } from "../../../common/route/definition.ts";
import { defineRouteModule } from "../../../common/route/module.ts";
import { checkAdminAssistantGuide } from "./guides.ts";
import { submitAdminAssistantBrowserTool } from "./browser-tools.ts";
import { callAdminAssistantBridge } from "./bridge.ts";
import { createAssistantBridgeChallenge, issueAssistantBridgeTicket } from "./bridge-tickets.ts";
import { verifyAssistantCurrentPassword } from "./verify-password.ts";

export default defineRouteModule("admin-assistant", {
  routes: [
    defineRoute("POST public.admin-assistant.guide-check", { handler: checkAdminAssistantGuide }),
    defineRoute("POST admin.admin-assistant.tool-result", { handler: submitAdminAssistantBrowserTool }),
    defineRoute("POST admin.admin-assistant.tool", { handler: callAdminAssistantBridge }),
    defineRoute("POST admin.admin-assistant.challenge", { handler: createAssistantBridgeChallenge }),
    defineRoute("POST admin.admin-assistant.ticket", { handler: issueAssistantBridgeTicket }),
    defineRoute("POST admin.admin-assistant.verify-password", { handler: verifyAssistantCurrentPassword }),
  ],
});
