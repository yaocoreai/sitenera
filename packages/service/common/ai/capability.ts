import type { BaseAppContext } from "../app/context.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import type { AI } from "./contracts.ts";
import type { AIRegistry } from "./registry.ts";

type AIHost = BaseAppContext & {
  config(): Promise<Config>;
  database(): Promise<Database>;
};

export async function createAI(app: BaseAppContext, registry: AIRegistry): Promise<AI> {
  const [{ createAIService }, { createVercelAIProviderFactory }, { createAIUsageStore }] = await Promise.all([
    import("./service.ts"),
    import("./providers/vercel-ai-sdk.ts"),
    import("./usage.ts"),
  ]);
  const host = app as AIHost;
  return createAIService({
    app,
    registry,
    getConfig: () => host.config(),
    providers: createVercelAIProviderFactory(),
    usage: createAIUsageStore(() => host.database()),
  });
}
