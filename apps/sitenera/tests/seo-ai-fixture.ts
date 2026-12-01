import { testDouble } from "./test-double.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { AI } from "@service/common/ai/contracts.ts";
import { seoGenerateAgent } from "@service/features/cms/seo/agent.ts";

export function aiOf(ready: boolean, calls: string[], reply?: (prompt: string) => JsonValue | Promise<JsonValue>): AI {
  return testDouble<AI>({
    async describe() {
      return {
        stats: {
          agents: 1,
          enabledAgents: ready ? 1 : 0,
          tools: 0,
          providers: 1,
          configuredProviders: ready ? 1 : 0,
          overriddenAgents: 0,
          overriddenTools: 0,
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        },
        agents: [{
          key: seoGenerateAgent,
          instructions: "",
          provider: "default",
          modelId: "test",
          tools: [],
          allowedTools: [],
          maxSteps: 1,
          output: "json",
          enabled: ready,
          configured: ready,
          temperature: null,
          maxOutputTokens: null,
          overridden: false,
          usage: { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          defaults: {
            instructions: "",
            provider: "default",
            modelId: "test",
            tools: [],
            maxSteps: 1,
            enabled: true,
            temperature: null,
            maxOutputTokens: null,
          },
        }],
        tools: [],
        providers: [{
          key: "default",
          protocol: "openai",
          baseUrl: "",
          enabled: ready,
          configured: ready,
          apiKeySet: ready,
          overridden: false,
          defaults: { protocol: "openai", baseUrl: "", enabled: true },
        }],
      };
    },
    async run(input) {
      const prompt = input.prompt ?? "";
      calls.push(prompt);
      if (!reply) throw new Error("SEO model failed");
      return { text: prompt, json: await reply(prompt), model: "test", finishReason: "stop", usage: {}, steps: [] };
    },
  });
}

export function generated(prompt: string): JsonValue {
  const body = JSON.parse(prompt) as { locales: string[] };
  return {
    locales: body.locales.map((locale) => ({
      locale,
      title: `Title ${locale}`,
      description: "  hello   world  ",
      keywords: " a, b ",
    })),
  };
}
