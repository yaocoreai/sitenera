import { s, type JsonValue } from "@platform/schema/index.ts";
import type { Config } from "../config/contracts.ts";
import type { AIAgentDefinition, AIProtocol, AIProviderDefinition } from "./contracts.ts";
import {
  aiProtocols,
  boundedSteps,
  boundedText,
  canonicalProviderBaseUrl,
  defaultProviderBaseUrl,
  normalizeProviderUrl,
  providerSecret,
} from "./contracts.ts";
import { AIError } from "./errors.ts";

export type AIConfigStore = Pick<Config, "get" | "set" | "delete">;

export type AIAgentOverride = Readonly<{
  instructions?: string;
  provider?: string;
  modelId?: string;
  tools?: readonly string[];
  temperature?: number;
  maxOutputTokens?: number;
  maxSteps?: number;
  enabled?: boolean;
}>;

export type AIProviderOverride = Readonly<{
  protocol?: AIProtocol;
  baseUrl?: string;
  apiKey?: string;
  enabled?: boolean;
}>;

export type AIToolOverride = Readonly<{
  description?: string;
}>;

export type AIResolvedAgent = Readonly<{
  key: string;
  instructions: string;
  provider: string;
  modelId: string;
  tools: readonly string[];
  maxSteps: number;
  output: AIAgentDefinition["output"];
  enabled: boolean;
  temperature?: number;
  maxOutputTokens?: number;
}>;

export type AIResolvedProvider = Readonly<{
  key: string;
  protocol: AIProtocol;
  baseUrl?: string;
  apiKey?: string;
  enabled: boolean;
  modelId: string;
}>;

const agentOverrideSchema = s.object({
  instructions: s.string().trim().min(1).max(100_000).optional(),
  provider: s.string().trim().min(1).max(512).optional(),
  modelId: s.string().trim().min(1).max(240).optional(),
  tools: s.array(s.string().trim().min(1).max(512)).max(32).optional(),
  temperature: s.number().min(0).max(2).optional(),
  maxOutputTokens: s.integer().min(1).max(1_000_000).optional(),
  maxSteps: s.integer().min(1).optional(),
  enabled: s.boolean().optional(),
}).strip();

const providerOverrideSchema = s.object({
  protocol: s.enum(aiProtocols).optional(),
  baseUrl: s.string().trim().min(1).max(2_048).optional(),
  apiKey: s.string().trim().min(1).max(4_096).pattern(/^[^\r\n]+$/).optional(),
  enabled: s.boolean().optional(),
}).strip();

export function agentConfigKey(agent: string): string {
  return `ai.agent.${agent}`;
}

export function providerConfigKey(provider: string): string {
  return `ai.provider.${provider}`;
}

export function toolConfigKey(tool: string): string {
  return `ai.tool.${tool}`;
}

const toolOverrideSchema = s.object({
  description: s.string().trim().min(1).max(1_000).optional(),
}).strip();

export function parseAIAgentOverride(
  agent: AIAgentDefinition,
  providers: ReadonlySet<string>,
  registeredTools: ReadonlySet<string>,
  value: unknown,
): AIAgentOverride {
  let parsed: ReturnType<typeof agentOverrideSchema.parse>;
  try {
    parsed = agentOverrideSchema.parse(value);
  } catch (error) {
    throw new AIError(`Invalid AI agent configuration: ${agent.key}`, { cause: error });
  }
  const tools = parsed.tools === undefined ? undefined : Object.freeze([...parsed.tools]);
  if (tools) {
    if (new Set(tools).size !== tools.length) {
      throw new AIError(`Invalid AI agent tools: ${agent.key}`);
    }
    for (const key of tools) {
      if (!registeredTools.has(key)) throw new AIError(`AI agent tool is not registered: ${agent.key} -> ${key}`);
    }
  }
  if (parsed.provider !== undefined && !providers.has(parsed.provider)) {
    throw new AIError(`AI agent provider is not registered: ${agent.key} -> ${parsed.provider}`);
  }
  if (parsed.maxSteps !== undefined) {
    try {
      boundedSteps(parsed.maxSteps);
    } catch (error) {
      throw new AIError(`Invalid AI agent maxSteps: ${agent.key}`, { cause: error });
    }
  }
  return Object.freeze({
    ...(parsed.instructions !== undefined ? { instructions: parsed.instructions } : {}),
    ...(parsed.provider !== undefined ? { provider: parsed.provider } : {}),
    ...(parsed.modelId !== undefined ? { modelId: parsed.modelId } : {}),
    ...(tools ? { tools } : {}),
    ...(parsed.temperature !== undefined ? { temperature: parsed.temperature } : {}),
    ...(parsed.maxOutputTokens !== undefined ? { maxOutputTokens: parsed.maxOutputTokens } : {}),
    ...(parsed.maxSteps !== undefined ? { maxSteps: parsed.maxSteps } : {}),
    ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
  });
}

export function parseAIToolOverride(tool: string, value: unknown): AIToolOverride {
  let parsed: ReturnType<typeof toolOverrideSchema.parse>;
  try {
    parsed = toolOverrideSchema.parse(value);
  } catch (error) {
    throw new AIError(`Invalid AI tool configuration: ${tool}`, { cause: error });
  }
  return Object.freeze({
    ...(parsed.description !== undefined ? { description: parsed.description } : {}),
  });
}

export function parseAIProviderOverride(provider: AIProviderDefinition, value: unknown): AIProviderOverride {
  let parsed: ReturnType<typeof providerOverrideSchema.parse>;
  try {
    parsed = providerOverrideSchema.parse(value);
  } catch (error) {
    throw new AIError(`Invalid AI provider configuration: ${provider.key}`, { cause: error });
  }
  let baseUrl: string | undefined;
  let apiKey: string | undefined;
  try {
    baseUrl = parsed.baseUrl === undefined ? undefined : normalizeProviderUrl(parsed.baseUrl);
    apiKey = parsed.apiKey === undefined ? undefined : providerSecret(parsed.apiKey);
  } catch (error) {
    if (error instanceof AIError) throw error;
    const message = error instanceof Error ? error.message : `Invalid AI provider configuration: ${provider.key}`;
    throw new AIError(message, { cause: error });
  }
  return Object.freeze({
    ...(parsed.protocol !== undefined ? { protocol: parsed.protocol } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
  });
}

export function mergeAgent(
  agent: AIAgentDefinition,
  override: AIAgentOverride | undefined,
): AIResolvedAgent {
  return Object.freeze({
    key: agent.key,
    instructions: override?.instructions ?? agent.instructions,
    provider: override?.provider ?? agent.provider,
    modelId: override?.modelId ?? agent.modelId,
    tools: override?.tools ?? agent.tools,
    maxSteps: override?.maxSteps ?? agent.maxSteps,
    output: agent.output,
    enabled: override?.enabled ?? true,
    ...(override?.temperature !== undefined ? { temperature: override.temperature } : {}),
    ...(override?.maxOutputTokens !== undefined ? { maxOutputTokens: override.maxOutputTokens } : {}),
  });
}

export function mergeProvider(
  provider: AIProviderDefinition,
  override: AIProviderOverride | undefined,
  modelId: string,
): AIResolvedProvider {
  const protocol = override?.protocol ?? provider.protocol;
  const rawBaseUrl = override?.baseUrl ?? provider.baseUrl ?? defaultProviderBaseUrl(protocol);
  const baseUrl = rawBaseUrl ? canonicalProviderBaseUrl(protocol, rawBaseUrl) : undefined;
  const apiKey = override?.apiKey ?? provider.apiKey;
  return Object.freeze({
    key: provider.key,
    protocol,
    ...(baseUrl ? { baseUrl } : {}),
    ...(apiKey !== undefined ? { apiKey } : {}),
    enabled: override?.enabled ?? provider.enabled,
    modelId: boundedText(modelId, "AI model", 240),
  });
}

export function providerIsConfigured(
  provider: AIResolvedProvider,
): provider is AIResolvedProvider & Readonly<{ apiKey: string; baseUrl: string }> {
  return Boolean(provider.enabled && provider.apiKey && provider.baseUrl);
}

export async function readPrivateConfig(config: AIConfigStore, key: string): Promise<JsonValue | undefined> {
  const record = await config.get(key);
  if (!record) return undefined;
  if (record.visibility !== "private") throw new AIError(`AI configuration must be private: ${key}`);
  return record.value;
}
