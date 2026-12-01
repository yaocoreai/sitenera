import type { AI } from "../ai/contracts.ts";
import { AIAgentDisabledError, AINotConfiguredError, AIProviderDisabledError } from "../ai/service.ts";
import { translationAgent } from "./agent.ts";

export async function assertTranslationAvailable(ai: Pick<AI, "describe">) {
  const catalog = await ai.describe();
  const agent = catalog.agents.find((item) => item.key === translationAgent);
  if (!agent?.enabled) throw new AIAgentDisabledError(translationAgent);
  const provider = catalog.providers.find((item) => item.key === agent.provider);
  if (provider && !provider.enabled) throw new AIProviderDisabledError(provider.key);
  if (!agent.configured) throw new AINotConfiguredError("Translation AI is not configured");
}

export function uiTranslationErrorMessage(error: AINotConfiguredError | AIAgentDisabledError | AIProviderDisabledError) {
  if (error instanceof AIAgentDisabledError) return "Translation AI is disabled";
  if (error instanceof AIProviderDisabledError) return "Translation AI provider is disabled";
  return "Translation AI is not configured";
}
