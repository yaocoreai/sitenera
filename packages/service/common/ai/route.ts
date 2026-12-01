import type { RequestContext } from "../route/controller.ts";
import { defineRoute } from "../route/definition.ts";
import { defineRouteModule } from "../route/module.ts";
import {
  chatWithAdminAssistant,
  promptAdminAIProvider,
  readAdminAI,
  testAdminAIAgent,
  type PrepareAgentTest,
  testAdminAIProvider,
  testAdminAITool,
  updateAdminAIAgent,
  updateAdminAIProvider,
  updateAdminAITool,
} from "./admin.ts";

export function createAIRoutes(
  prepare: PrepareAgentTest,
  assistantAgent: string,
  assistantTools: readonly string[],
  guideOrigin: (ctx: RequestContext) => string | undefined,
  createBrowserToolReader: NonNullable<Parameters<typeof chatWithAdminAssistant>[4]>,
  prepareReference: NonNullable<Parameters<typeof chatWithAdminAssistant>[5]>,
  createApiCaller: NonNullable<Parameters<typeof chatWithAdminAssistant>[6]>,
) {
  const handlers = {
    testAdminAIAgent(ctx: RequestContext) { return testAdminAIAgent(ctx, prepare); },
    chatWithAdminAssistant(ctx: RequestContext) {
      return chatWithAdminAssistant(ctx, assistantAgent, assistantTools, guideOrigin, createBrowserToolReader, prepareReference, createApiCaller);
    },
  };
  return defineRouteModule("ai", {
    routes: [
      defineRoute("GET admin.ai.overview", { handler: readAdminAI }),
      defineRoute("PATCH admin.ai.agent-update", { handler: updateAdminAIAgent }),
      defineRoute("PATCH admin.ai.provider-update", { handler: updateAdminAIProvider }),
      defineRoute("POST admin.ai.provider-test", { handler: testAdminAIProvider }),
      defineRoute("POST admin.ai.provider-prompt", { handler: promptAdminAIProvider }),
      defineRoute("POST admin.ai.agent-test", { handler: handlers.testAdminAIAgent }),
      defineRoute("POST admin.ai.assistant-chat", { handler: handlers.chatWithAdminAssistant }),
      defineRoute("POST admin.ai.tool-test", { handler: testAdminAITool }),
      defineRoute("PATCH admin.ai.tool-update", { handler: updateAdminAITool }),
    ],
  });
}
