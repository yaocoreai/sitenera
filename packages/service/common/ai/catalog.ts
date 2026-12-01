import type { JsonValue } from "@platform/schema/index.ts";
import type {
  AIAgentDefinition,
  AIAgentUpdate,
  AIAgentUsage,
  AICatalog,
  AICatalogAgent,
  AICatalogProvider,
  AICatalogTool,
  AIProtocol,
  AIProviderDefinition,
  AIProviderUpdate,
  AIToolDefinition,
  AIToolListItem,
  AIToolUpdate,
} from "./contracts.ts";
import { canonicalProviderBaseUrl, defaultProviderBaseUrl, emptyAIAgentUsage } from "./contracts.ts";
import { AIError } from "./errors.ts";
import { toJsonSchema } from "./json-schema.ts";
import {
  agentConfigKey,
  mergeAgent,
  mergeProvider,
  parseAIAgentOverride,
  parseAIProviderOverride,
  parseAIToolOverride,
  providerConfigKey,
  providerIsConfigured,
  readPrivateConfig,
  toolConfigKey,
  type AIAgentOverride,
  type AIConfigStore,
  type AIProviderOverride,
} from "./override.ts";
import type { AIRegistry } from "./registry.ts";

export async function listAITools(registry: AIRegistry, config: AIConfigStore): Promise<readonly AIToolListItem[]> {
  const tools = await loadToolDefinitions(registry);
  const listed = await Promise.all([...tools.values()].map(async (tool) => {
    const stored = await readOverride(config, toolConfigKey(tool.key), (value) => parseAIToolOverride(tool.key, value));
    return Object.freeze({
      key: tool.key,
      description: stored?.description ?? tool.description,
    });
  }));
  listed.sort((left, right) => left.key.localeCompare(right.key));
  return Object.freeze(listed);
}

export async function describeAI(
  registry: AIRegistry,
  config: AIConfigStore,
  usage: ReadonlyMap<string, AIAgentUsage> = new Map(),
): Promise<AICatalog> {
  const tools = await loadToolDefinitions(registry);
  const providerKeys = new Set(registry.providers.keys());
  const registeredTools = new Set(registry.toolOwners.keys());
  const agents = await Promise.all([...registry.agents.values()].map((agent) => describeAgent(
    registry,
    config,
    agent,
    providerKeys,
    registeredTools,
    usage.get(agent.key) ?? emptyAIAgentUsage,
  )));
  agents.sort((left, right) => left.key.localeCompare(right.key));
  const providers = await Promise.all([...registry.providers.values()].map((provider) => describeProvider(config, provider)));
  providers.sort((left, right) => left.key.localeCompare(right.key));
  const listed = await Promise.all([...tools.values()].map((tool) => describeTool(config, tool, agents)));
  listed.sort((left, right) => left.key.localeCompare(right.key));
  return Object.freeze({
    stats: Object.freeze({
      agents: agents.length,
      enabledAgents: agents.filter((agent) => agent.enabled).length,
      tools: listed.length,
      providers: providers.length,
      configuredProviders: providers.filter((provider) => provider.configured).length,
      overriddenAgents: agents.filter((agent) => agent.overridden).length,
      overriddenTools: listed.filter((tool) => tool.overridden).length,
      calls: agents.reduce((total, agent) => total + agent.usage.calls, 0),
      inputTokens: agents.reduce((total, agent) => total + agent.usage.inputTokens, 0),
      outputTokens: agents.reduce((total, agent) => total + agent.usage.outputTokens, 0),
      totalTokens: agents.reduce((total, agent) => total + agent.usage.totalTokens, 0),
    }),
    agents: Object.freeze(agents),
    tools: Object.freeze(listed),
    providers: Object.freeze(providers),
  });
}

export async function saveAgent(
  registry: AIRegistry,
  config: AIConfigStore,
  input: AIAgentUpdate,
  actor?: string,
): Promise<void> {
  const code = registry.agents.get(input.key);
  if (!code) throw new AIError(`AI agent is not registered: ${input.key}`);
  const override = parseAIAgentOverride(code, new Set(registry.providers.keys()), new Set(registry.toolOwners.keys()), diffAgent(code, input));
  await writeOverride(config, agentConfigKey(code.key), override, actor);
}

export async function saveProvider(
  registry: AIRegistry,
  config: AIConfigStore,
  input: AIProviderUpdate,
  actor?: string,
): Promise<void> {
  const code = registry.providers.get(input.key);
  if (!code) throw new AIError(`AI provider is not registered: ${input.key}`);
  const previous = await readOverride(config, providerConfigKey(code.key), (value) => parseAIProviderOverride(code, value));
  let override: AIProviderOverride;
  try {
    override = parseAIProviderOverride(code, diffProvider(code, previous, input));
  } catch (error) {
    if (error instanceof AIError) throw error;
    const message = error instanceof Error ? error.message : "Invalid AI provider configuration";
    throw new AIError(message, { cause: error });
  }
  await writeOverride(config, providerConfigKey(code.key), override, actor);
}

export async function saveTool(
  registry: AIRegistry,
  config: AIConfigStore,
  input: AIToolUpdate,
  actor?: string,
): Promise<void> {
  const tools = await loadToolDefinitions(registry);
  const code = tools.get(input.key);
  if (!code) throw new AIError(`AI tool is not registered: ${input.key}`);
  const description = input.description.trim();
  const override = description === code.description
    ? {}
    : parseAIToolOverride(code.key, { description });
  await writeOverride(config, toolConfigKey(code.key), override, actor);
}

async function describeAgent(
  registry: AIRegistry,
  config: AIConfigStore,
  code: AIAgentDefinition,
  providers: ReadonlySet<string>,
  registeredTools: ReadonlySet<string>,
  usage: AIAgentUsage,
): Promise<AICatalogAgent> {
  const stored = await readOverride(config, agentConfigKey(code.key), (value) => parseAIAgentOverride(code, providers, registeredTools, value));
  const merged = mergeAgent(code, stored);
  const providerCode = registry.providers.get(merged.provider);
  const providerOverride = providerCode
    ? await readOverride(config, providerConfigKey(providerCode.key), (value) => parseAIProviderOverride(providerCode, value))
    : undefined;
  const provider = providerCode
    ? mergeProvider(providerCode, providerOverride, merged.modelId)
    : undefined;
  return Object.freeze({
    key: code.key,
    instructions: merged.instructions,
    provider: merged.provider,
    modelId: merged.modelId,
    tools: Object.freeze([...merged.tools]),
    allowedTools: Object.freeze([...registeredTools].sort((left, right) => left.localeCompare(right))),
    maxSteps: merged.maxSteps,
    output: code.output,
    enabled: merged.enabled,
    configured: provider ? providerIsConfigured(provider) : false,
    temperature: merged.temperature ?? null,
    maxOutputTokens: merged.maxOutputTokens ?? null,
    overridden: stored !== undefined,
    usage,
    defaults: Object.freeze({
      instructions: code.instructions,
      provider: code.provider,
      modelId: code.modelId,
      tools: Object.freeze([...code.tools]),
      maxSteps: code.maxSteps,
      enabled: true as const,
      temperature: null,
      maxOutputTokens: null,
    }),
  });
}

async function describeProvider(config: AIConfigStore, code: AIProviderDefinition): Promise<AICatalogProvider> {
  const stored = await readOverride(config, providerConfigKey(code.key), (value) => parseAIProviderOverride(code, value));
  const merged = mergeProvider(code, stored, "catalog");
  return Object.freeze({
    key: code.key,
    protocol: merged.protocol,
    baseUrl: merged.baseUrl ?? "",
    enabled: merged.enabled,
    configured: providerIsConfigured(merged),
    apiKeySet: Boolean(merged.apiKey),
    overridden: stored !== undefined,
    defaults: Object.freeze({
      protocol: code.protocol,
      baseUrl: codeDefaultBaseUrl(code),
      enabled: code.enabled,
    }),
  });
}

function codeDefaultBaseUrl(code: AIProviderDefinition): string {
  const raw = code.baseUrl ?? defaultProviderBaseUrl(code.protocol);
  return raw ? canonicalProviderBaseUrl(code.protocol, raw) : "";
}

async function describeTool(
  config: AIConfigStore,
  code: AIToolDefinition,
  agents: readonly AICatalogAgent[],
): Promise<AICatalogTool> {
  const stored = await readOverride(config, toolConfigKey(code.key), (value) => parseAIToolOverride(code.key, value));
  return Object.freeze({
    key: code.key,
    description: stored?.description ?? code.description,
    codeDescription: code.description,
    inputSchema: asJson(toJsonSchema(code.input)),
    declaredBy: Object.freeze(agents.filter((agent) => agent.defaults.tools.includes(code.key)).map((agent) => agent.key)),
    enabledOn: Object.freeze(agents.filter((agent) => agent.tools.includes(code.key)).map((agent) => agent.key)),
    overridden: stored !== undefined,
  });
}

async function loadToolDefinitions(registry: AIRegistry): Promise<Map<string, AIToolDefinition>> {
  const tools = new Map<string, AIToolDefinition>();
  for (const module of registry.toolModules) {
    const source = await module.load();
    for (const tool of source.tools) {
      if (!module.toolKeys.includes(tool.key)) {
        throw new AIError(`AI tool module exported an undeclared tool: ${module.key} -> ${tool.key}`);
      }
      tools.set(tool.key, tool);
    }
    for (const key of module.toolKeys) {
      if (!tools.has(key)) throw new AIError(`AI tool module is missing tool: ${module.key} -> ${key}`);
    }
  }
  return tools;
}

function diffAgent(code: AIAgentDefinition, input: AIAgentUpdate): AIAgentOverride {
  const instructions = input.instructions.trim();
  const provider = input.provider.trim();
  const modelId = input.modelId.trim();
  const tools = input.tools.map((tool) => tool.trim());
  return {
    ...(instructions !== code.instructions ? { instructions } : {}),
    ...(provider !== code.provider ? { provider } : {}),
    ...(modelId !== code.modelId ? { modelId } : {}),
    ...(sameList(tools, code.tools) ? {} : { tools }),
    ...(input.maxSteps !== code.maxSteps ? { maxSteps: input.maxSteps } : {}),
    ...(input.enabled ? {} : { enabled: false }),
    ...(input.temperature === null ? {} : { temperature: input.temperature }),
    ...(input.maxOutputTokens === null ? {} : { maxOutputTokens: input.maxOutputTokens }),
  };
}

function diffProvider(
  code: AIProviderDefinition,
  previous: AIProviderOverride | undefined,
  input: AIProviderUpdate,
): AIProviderOverride {
  const baseUrl = desiredBaseUrl(code, input.protocol, input.baseUrl);
  const submittedKey = input.apiKey.trim();
  const apiKey = submittedKey
    ? submittedKey === code.apiKey ? undefined : submittedKey
    : input.clearApiKey ? undefined : previous?.apiKey;
  return {
    ...(input.protocol !== code.protocol ? { protocol: input.protocol } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(input.enabled !== code.enabled ? { enabled: input.enabled } : {}),
  };
}

function desiredBaseUrl(code: AIProviderDefinition, protocol: AIProtocol, submitted: string): string | undefined {
  const trimmed = submitted.trim();
  if (!trimmed) return undefined;
  const normalized = canonicalProviderBaseUrl(protocol, trimmed);
  const codeBase = protocol === code.protocol && code.baseUrl
    ? canonicalProviderBaseUrl(protocol, code.baseUrl)
    : undefined;
  if (codeBase && normalized === codeBase) return undefined;
  const official = defaultProviderBaseUrl(protocol);
  if (!codeBase && official && normalized === official) return undefined;
  return normalized;
}

async function readOverride<T>(
  config: AIConfigStore,
  key: string,
  parse: (value: JsonValue) => T,
): Promise<T | undefined> {
  const value = await readPrivateConfig(config, key);
  return value === undefined ? undefined : parse(value);
}

async function writeOverride(
  config: AIConfigStore,
  key: string,
  value: object,
  actor?: string,
): Promise<void> {
  if (Object.keys(value).length === 0) {
    await config.delete(key, actor);
    return;
  }
  await config.set(key, { value, visibility: "private" }, actor);
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function asJson(value: Record<string, unknown>): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
