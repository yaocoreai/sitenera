import { defineAIAgent, defineAIProvider } from "../common/ai/contracts.ts";
import { commonAITools, defineAIRegistry } from "../common/ai/service.ts";
import { registerTranslationDocumentProjector, translationAgent, translationInstructions } from "../common/translation/service.ts";
import { adminAssistantAgent, adminAssistantInstructions, adminAssistantToolKeys, adminAssistantTools } from "../features/admin/service.ts";
import { chatAgentTools, chatAITools, chatSupportAgent, chatSupportInstructions } from "../features/chat/service.ts";
import { cmsAITools, projectRichTranslation, seoGenerateAgent, seoGenerateInstructions } from "../features/cms/service.ts";

registerTranslationDocumentProjector(projectRichTranslation);

const defaultModelId = "gpt-6-luna";

export const appAI = defineAIRegistry({
  providers: [
    defineAIProvider({
      key: "default",
      protocol: "openai",
      enabled: true,
    }),
    defineAIProvider({
      key: "openai",
      protocol: "openai",
      enabled: true,
    }),
    defineAIProvider({
      key: "anthropic",
      protocol: "anthropic",
      enabled: true,
    }),
  ],
  agents: [
    defineAIAgent({
      key: translationAgent,
      instructions: translationInstructions,
      provider: "default",
      modelId: defaultModelId,
      tools: [],
      maxSteps: 1,
      output: "json",
    }),
    defineAIAgent({
      key: seoGenerateAgent,
      instructions: seoGenerateInstructions,
      provider: "default",
      modelId: defaultModelId,
      tools: [],
      maxSteps: 1,
      output: "json",
    }),
    defineAIAgent({
      key: chatSupportAgent,
      instructions: chatSupportInstructions,
      provider: "default",
      modelId: defaultModelId,
      tools: [...chatAgentTools],
      maxSteps: 8,
      output: "text",
    }),
    defineAIAgent({
      key: adminAssistantAgent,
      instructions: adminAssistantInstructions,
      provider: "default",
      modelId: defaultModelId,
      tools: [...adminAssistantToolKeys],
      maxSteps: 16,
      output: "text",
    }),
  ],
  toolModules: [commonAITools, cmsAITools, chatAITools, adminAssistantTools],
  hooks: [],
});
