import { aiToolCallName, type AIClientToolReader, type AIPageToolRequest } from "../../../common/ai/contracts.ts";
import { toJsonSchema } from "../../../common/ai/json-schema.ts";
import { parseAIToolOverride, readPrivateConfig, toolConfigKey } from "../../../common/ai/override.ts";
import { invokeTool, prepareTool } from "../../../common/ai/service.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { adminAssistantAgent } from "./agent.ts";
import { bridgeValidator, consumeAssistantBridgeTicket, requireAssistantBrowser } from "./bridge-tickets.ts";
import { adminAssistantChatToolKeys, adminAssistantTools } from "./tools.ts";

export async function callAdminAssistantBridge(ctx: RequestContext) {
  const browser = requireAssistantBrowser(ctx);
  const body = ctx.body;
  if (!body || typeof body !== "object" || !Object.hasOwn(body, "ticket")) {
    ctx.fail(403, "assistant_ticket_required", "An assistant ticket is required");
  }
  const input = ctx.parse(bridgeValidator.tool, body, "body");
  await consumeAssistantBridgeTicket(ctx, input, browser);
  const request = input.request;
  const { tools } = await adminAssistantTools.load();
  const available = tools.filter(({ key }) => adminAssistantChatToolKeys.some((allowed) => allowed === key));
  if (request.op === "list") {
    const config = await ctx.app.config();
    const catalog = await Promise.all(available.map(async (tool) => {
      const stored = await readPrivateConfig(config, toolConfigKey(tool.key));
      const description = stored === undefined ? tool.description : parseAIToolOverride(tool.key, stored)?.description ?? tool.description;
      return { name: aiToolCallName(tool.key), description, inputSchema: toJsonSchema(tool.input) };
    }));
    return ctx.json({ tools: catalog });
  }
  const tool = available.find(({ key }) => aiToolCallName(key) === request.name);
  if (!tool) ctx.fail(404, "assistant_tool_not_found", "Admin assistant tool not found");

  let browserRequest: AIPageToolRequest | undefined;
  const readClientTool: AIClientToolReader = async (_kind, request) => {
    browserRequest = request;
    return null;
  };
  const result = await invokeTool(await prepareTool(tool, ctx.app), request.args, {
    agent: adminAssistantAgent,
    signal: ctx.signal,
    callRoute: browser.callRoute,
    ...(tool.key === "admin.assistant.context" ? { readClientTool } : {}),
    context: {
      guideOrigin: browser.origin,
      ...(request.guideSlug ? { page: { guideSlug: request.guideSlug } } : {}),
    },
  });
  return ctx.json(browserRequest ? { kind: "browser", request: browserRequest } : { kind: "result", result });
}
