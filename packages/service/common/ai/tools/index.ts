import { defineAIModule } from "../registry.ts";
import { clockNowTool } from "./clock.ts";
import { idUuidTool } from "./id.ts";
import { netRequestTool } from "./request.ts";

export const commonAIToolKeys = ["common.net.request", "common.clock.now", "common.id.uuid"] as const;

export const commonAITools = defineAIModule("common", commonAIToolKeys, async () => ({
  tools: [netRequestTool, clockNowTool, idUuidTool],
}));
