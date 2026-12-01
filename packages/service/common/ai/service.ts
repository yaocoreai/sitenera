import type { AnySchema, JsonValue } from "@platform/schema/index.ts";
import {
  aiToolCallName,
  boundedText,
  boundedSteps,
  type AI,
  type AIApp,
  type AIContext,
  type AIProviderProbeInput,
  type AIProviderPromptInput,
  type AIRunHook,
  type AIToolTestInput,
  type AIFinishReason,
  type AIRunInput,
  type AIRunResult,
  type AITextMessage,
  type AIUsage,
  type AIToolContext,
  type AIToolDefinition,
  type AIToolExecutor,
  canonicalProviderBaseUrl,
  defaultProviderBaseUrl,
  providerSecret,
  type AIProtocol,
} from "./contracts.ts";
import { AIAgentDisabledError, AIError, AIInvalidJsonError, AIMaxStepsError, AINotConfiguredError, AIProviderDisabledError } from "./errors.ts";

export { AIAgentDisabledError, AIError, AIInvalidJsonError, AINotConfiguredError, AIProviderDisabledError };
export { providerConfigKey } from "./override.ts";
export { defineAIModule, defineAIRegistry } from "./registry.ts";
export { commonAIToolKeys, commonAITools } from "./tools/index.ts";
import { probeAIProvider } from "./probe.ts";
import { readJsonText } from "./json-text.ts";
import { toJsonSchema } from "./json-schema.ts";
import { describeAI, listAITools, saveAgent, saveProvider, saveTool } from "./catalog.ts";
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
  type AIConfigStore,
  type AIResolvedAgent,
  type AIResolvedProvider,
} from "./override.ts";
import type { AIGenerateTool, AILanguageProviderFactory } from "./providers/vercel-ai-sdk.ts";
import type { AIRegistry } from "./registry.ts";
import type { AIUsageStore } from "./usage.ts";

const textLimit = 1_000_000;
const messageLimit = 100;
const contextLimit = 100_000;

export type AIServiceDependencies = Readonly<{
  app: AIApp;
  registry: AIRegistry;
  getConfig(): Promise<AIConfigStore>;
  providers: AILanguageProviderFactory;
  usage?: AIUsageStore;
}>;

const unrecordedUsage: AIUsageStore = {
  async record() {},
  async list() {
    return new Map();
  },
};

function usageOf(dependencies: AIServiceDependencies): AIUsageStore {
  return dependencies.usage ?? unrecordedUsage;
}

async function described(dependencies: AIServiceDependencies) {
  const [config, usage] = await Promise.all([
    dependencies.getConfig(),
    usageOf(dependencies).list(),
  ]);
  return describeAI(dependencies.registry, config, usage);
}

type PreparedTool = Readonly<{
  key: string;
  description: string;
  input: AnySchema;
  jsonSchema: Readonly<Record<string, unknown>>;
  execute: AIToolExecutor;
}>;

type NormalizedRun = Readonly<{
  onProgress?: AIRunInput["onProgress"];
  recordUsage: boolean;
  agent: string;
  modelId?: string;
  prompt?: string;
  messages?: readonly AITextMessage[];
  instructions?: string;
  tools?: readonly string[];
  requiredTools?: readonly string[];
  minimumSteps?: number;
  finalAnswerInstructions?: string;
  answerAfterTool?: AIRunInput["answerAfterTool"];
  context?: AIContext;
  readReference?: AIRunInput["readReference"];
  readClientTool?: AIRunInput["readClientTool"];
  callRoute?: AIRunInput["callRoute"];
  signal?: AbortSignal;
}>;

type PreparedGeneration = Readonly<{
  agent: AIResolvedAgent;
  provider: AIResolvedProvider & Readonly<{ apiKey: string; baseUrl: string }>;
  tools: readonly AIGenerateTool[];
  request: NormalizedRun;
}>;

export function createAIService(dependencies: AIServiceDependencies): AI {
  const modules = new Map<string, Promise<ReadonlyMap<string, PreparedTool>>>();
  const hooks = new Map<string, Promise<AIRunHook>>();
  const app = guardAIApp(dependencies.app);
  return {
    async run(input) {
      const startedAt = new Date().toISOString();
      const request = normalizeRun(input);
      let result: AIRunResult | undefined;
      let failure: unknown;
      try {
        result = await execute(dependencies, modules, app, request);
      } catch (error) {
        failure = error;
      }
      const finishedAt = new Date().toISOString();
      try {
        await runHooks(dependencies, hooks, app, {
          agent: request.agent,
          ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
          ...(request.messages ? { messages: request.messages } : {}),
          ...(request.context ? { context: request.context } : {}),
          ...(result ? { result } : {}),
          ...(failure !== undefined ? { error: failure } : {}),
          startedAt,
          finishedAt,
        });
      } catch (error) {
        if (failure === undefined) throw error;
        const message = error instanceof Error ? error.message : "AI run hook failed";
        throw new AIError(message, { cause: failure });
      }
      if (failure !== undefined) throw failure;
      return result!;
    },
    async *stream(input) {
      const startedAt = new Date().toISOString();
      const request = normalizeRun(input);
      let text = "";
      let finishReason: AIFinishReason = "stop";
      let usage: AIUsage = {};
      let model = "";
      let completed = false;
      let failure: unknown;
      try {
        const prepared = await prepareGeneration(dependencies, modules, app, request);
        model = prepared.provider.modelId;
        const language = dependencies.providers.create(prepared.provider);
        if (!language.streamText) throw new AIError(`AI provider cannot stream: ${prepared.provider.key}`);
        const names = new Map(prepared.tools.map((tool) => [tool.name, tool.key]));
        for await (const event of language.streamText({
          system: systemPrompt(prepared.agent.instructions, request.instructions),
          ...(request.prompt !== undefined ? { prompt: request.prompt } : { messages: request.messages }),
          tools: prepared.tools,
          maxSteps: prepared.agent.maxSteps,
          ...(request.finalAnswerInstructions ? { finalAnswerInstructions: request.finalAnswerInstructions } : {}),
          ...(request.answerAfterTool ? { answerAfterTool: request.answerAfterTool } : {}),
          ...(prepared.agent.temperature !== undefined ? { temperature: prepared.agent.temperature } : {}),
          ...(prepared.agent.maxOutputTokens !== undefined ? { maxOutputTokens: prepared.agent.maxOutputTokens } : {}),
          ...(request.signal ? { signal: request.signal } : {}),
        })) {
          if (event.type === "text") {
            text += event.text;
            yield event;
          } else if (event.type === "reasoning") {
            yield event;
          } else if (event.type === "tool-start") {
            yield { type: "tool-start", key: names.get(event.name) ?? event.name };
          } else if (event.type === "tool-end") {
            yield { type: "tool-end", key: names.get(event.name) ?? event.name, output: event.output };
          } else {
            text = event.text || text;
            finishReason = event.finishReason;
            usage = event.usage;
            model = event.model || model;
            completed = true;
          }
        }
      } catch (error) {
        failure = error;
      }
      const finishedAt = new Date().toISOString();
      if (failure === undefined && completed && request.recordUsage) {
        try {
          await usageOf(dependencies).record(request.agent, usage, finishedAt);
        } catch (error) {
          failure = error;
        }
      }
      const result: AIRunResult | undefined = failure === undefined
        ? { text, model, finishReason, usage, steps: [] }
        : undefined;
      try {
        await runHooks(dependencies, hooks, app, {
          agent: request.agent,
          ...(request.prompt !== undefined ? { prompt: request.prompt } : {}),
          ...(request.messages ? { messages: request.messages } : {}),
          ...(request.context ? { context: request.context } : {}),
          ...(result ? { result } : {}),
          ...(failure !== undefined ? { error: failure } : {}),
          startedAt,
          finishedAt,
        });
      } catch (error) {
        if (failure === undefined) failure = error;
      }
      if (failure !== undefined) throw failure;
      yield { type: "done", text, finishReason };
    },
    describe() {
      return described(dependencies);
    },
    listTools() {
      return dependencies.getConfig().then((config) => listAITools(dependencies.registry, config));
    },
    async updateAgent(input, actor) {
      const config = await dependencies.getConfig();
      await saveAgent(dependencies.registry, config, input, actor);
      return described(dependencies);
    },
    async updateProvider(input, actor) {
      const config = await dependencies.getConfig();
      await saveProvider(dependencies.registry, config, input, actor);
      return described(dependencies);
    },
    async updateTool(input, actor) {
      const config = await dependencies.getConfig();
      await saveTool(dependencies.registry, config, input, actor);
      return described(dependencies);
    },
    async testProvider(input) {
      return probeRegisteredProvider(dependencies, input);
    },
    async promptProvider(input) {
      return promptRegisteredProvider(dependencies, input);
    },
    async testTool(input) {
      return testRegisteredTool(dependencies, modules, app, input);
    },
    async testToolWithModel(input) {
      return testRegisteredToolWithModel(dependencies, modules, app, input);
    },
  };
}

async function probeRegisteredProvider(
  dependencies: AIServiceDependencies,
  input: AIProviderProbeInput,
) {
  const code = dependencies.registry.providers.get(input.key);
  if (!code) throw new AIError(`AI provider is not registered: ${input.key}`);
  const config = await dependencies.getConfig();
  const stored = await readPrivateConfig(config, providerConfigKey(code.key));
  const override = stored === undefined ? undefined : parseAIProviderOverride(code, stored);
  const saved = mergeProvider(code, override, "probe");
  const rawBaseUrl = input.baseUrl.trim()
    ? input.baseUrl
    : (input.protocol === code.protocol ? code.baseUrl : undefined) ?? defaultProviderBaseUrl(input.protocol);
  const baseUrl = rawBaseUrl ? providerProbeUrl(input.protocol, rawBaseUrl) : undefined;
  const apiKey = input.apiKey.trim() ? providerProbeKey(input.apiKey) : saved.apiKey;
  if (!apiKey || !baseUrl) throw new AINotConfiguredError(`AI provider is not configured: ${code.key}`);
  return probeAIProvider({
    protocol: input.protocol,
    baseUrl,
    apiKey,
    ...(input.signal ? { signal: input.signal } : {}),
  });
}

async function promptRegisteredProvider(
  dependencies: AIServiceDependencies,
  input: AIProviderPromptInput,
) {
  const code = dependencies.registry.providers.get(input.key);
  if (!code) throw new AIError(`AI provider is not registered: ${input.key}`);
  let prompt: string;
  let modelId: string;
  try {
    prompt = boundedText(input.input, "AI prompt", textLimit);
    modelId = boundedText(input.modelId, "AI model", 240);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid AI prompt";
    throw new AIError(message, { cause: error });
  }
  const config = await dependencies.getConfig();
  const stored = await readPrivateConfig(config, providerConfigKey(code.key));
  const provider = mergeProvider(
    code,
    stored === undefined ? undefined : parseAIProviderOverride(code, stored),
    modelId,
  );
  requireRunnableProvider(provider);
  const generated = await dependencies.providers.create(provider).generateText({
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    system: "",
    prompt,
    tools: [],
    maxSteps: 1,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { output: generated.text };
}

async function testRegisteredTool(
  dependencies: AIServiceDependencies,
  modules: Map<string, Promise<ReadonlyMap<string, PreparedTool>>>,
  app: AIApp,
  input: AIToolTestInput,
) {
  let text: string;
  try {
    text = boundedText(input.input, "AI tool input", textLimit);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid AI tool input";
    throw new AIError(message, { cause: error });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    throw new AIError("AI tool input must be JSON", { cause: error });
  }
  const tool = await loadTool(dependencies, modules, app, input.key);
  const result = await invokeTool(tool, payload, {
    agent: "admin",
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { output: JSON.stringify(result, null, 2) };
}

async function testRegisteredToolWithModel(
  dependencies: AIServiceDependencies,
  modules: Map<string, Promise<ReadonlyMap<string, PreparedTool>>>,
  app: AIApp,
  input: AIToolTestInput & { provider: string; modelId: string },
) {
  const text = boundedText(input.input, "AI tool input", textLimit);
  const modelId = boundedText(input.modelId, "AI model", 240);
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    throw new AIError("AI tool input must be JSON", { cause: error });
  }
  const code = dependencies.registry.providers.get(input.provider);
  if (!code) throw new AIError(`AI provider is not registered: ${input.provider}`);
  const config = await dependencies.getConfig();
  const saved = await readPrivateConfig(config, providerConfigKey(code.key));
  const provider = mergeProvider(code, saved === undefined ? undefined : parseAIProviderOverride(code, saved), modelId);
  requireRunnableProvider(provider);
  const tool = await loadTool(dependencies, modules, app, input.key);
  const stored = await readPrivateConfig(config, toolConfigKey(tool.key));
  const override = stored === undefined ? undefined : parseAIToolOverride(tool.key, stored);
  const generated = await dependencies.providers.create(provider).generateText({
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    system: "Call the supplied tool with the JSON input provided by the user, then report the result.",
    prompt: `Call the ${aiToolCallName(tool.key)} tool now with this JSON input: ${JSON.stringify(payload)}`,
    tools: [{
      key: tool.key,
      name: aiToolCallName(tool.key),
      description: override?.description ?? tool.description,
      inputSchema: tool.jsonSchema,
      execute: (value, context) => invokeTool(tool, value, { agent: "admin", ...(context.signal ? { signal: context.signal } : {}) }),
    }],
    maxSteps: 2,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { output: generated.text, steps: generated.steps ?? [] };
}

function providerProbeKey(value: string): string {
  try {
    return providerSecret(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid AI provider apiKey";
    throw new AIError(message, { cause: error });
  }
}

function providerProbeUrl(protocol: AIProtocol, value: string): string {
  try {
    return canonicalProviderBaseUrl(protocol, value);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid AI provider baseUrl";
    throw new AIError(message, { cause: error });
  }
}

export function guardAIApp<T extends object>(app: T): T {
  return new Proxy(app, {
    get(target, property, receiver) {
      if (property === "ai") {
        return () => Promise.reject(new AIError("AI tools cannot call app.ai()"));
      }
      return Reflect.get(target, property, receiver);
    },
  });
}

function requireRunnableProvider(
  provider: AIResolvedProvider,
): asserts provider is AIResolvedProvider & Readonly<{ apiKey: string; baseUrl: string }> {
  if (!provider.enabled) throw new AIProviderDisabledError(provider.key);
  if (!providerIsConfigured(provider)) {
    throw new AINotConfiguredError(`AI provider is not configured: ${provider.key}`);
  }
}

async function prepareGeneration(
  dependencies: AIServiceDependencies,
  modules: Map<string, Promise<ReadonlyMap<string, PreparedTool>>>,
  app: AIApp,
  request: NormalizedRun,
): Promise<PreparedGeneration> {
  const code = dependencies.registry.agents.get(request.agent);
  if (!code) throw new AIError(`AI agent is not registered: ${request.agent}`);
  const config = await dependencies.getConfig();
  const providerKeys = new Set(dependencies.registry.providers.keys());
  const agentOverride = await readPrivateConfig(config, agentConfigKey(code.key));
  const agent = mergeAgent(
    code,
    agentOverride === undefined ? undefined : parseAIAgentOverride(code, providerKeys, new Set(dependencies.registry.toolOwners.keys()), agentOverride),
  );
  if (!agent.enabled) throw new AIAgentDisabledError(agent.key);
  const providerCode = dependencies.registry.providers.get(agent.provider);
  if (!providerCode) throw new AIError(`AI provider is not registered: ${agent.provider}`);
  const providerOverride = await readPrivateConfig(config, providerConfigKey(providerCode.key));
  const provider = mergeProvider(
    providerCode,
    providerOverride === undefined ? undefined : parseAIProviderOverride(providerCode, providerOverride),
    request.modelId ?? agent.modelId,
  );
  requireRunnableProvider(provider);
  const requiredTools = request.requiredTools ?? [];
  if (requiredTools.some((key) => !code.tools.includes(key) || (request.tools && !request.tools.includes(key)))) {
    throw new AIError(`Required AI tools must be built in and allowed for this request: ${agent.key}`);
  }
  const tools = await wireTools(dependencies, modules, app, agent, request, config);
  const maxSteps = Math.max(agent.maxSteps, requiredTools.length ? 2 : 1, request.minimumSteps ?? 1);
  return {
    agent: maxSteps === agent.maxSteps ? agent : { ...agent, maxSteps },
    provider,
    tools,
    request,
  };
}

async function execute(
  dependencies: AIServiceDependencies,
  modules: Map<string, Promise<ReadonlyMap<string, PreparedTool>>>,
  app: AIApp,
  request: NormalizedRun,
): Promise<AIRunResult> {
  const prepared = await prepareGeneration(dependencies, modules, app, request);
  const { agent, provider, tools } = prepared;
  const generated = await dependencies.providers.create(provider).generateText({
    ...(request.onProgress ? { onProgress: request.onProgress } : {}),
    system: systemPrompt(agent.instructions, request.instructions),
    ...(request.prompt !== undefined ? { prompt: request.prompt } : { messages: request.messages }),
    tools,
    maxSteps: agent.maxSteps,
    ...(request.finalAnswerInstructions ? { finalAnswerInstructions: request.finalAnswerInstructions } : {}),
    ...(request.answerAfterTool ? { answerAfterTool: request.answerAfterTool } : {}),
    ...(agent.temperature !== undefined ? { temperature: agent.temperature } : {}),
    ...(agent.maxOutputTokens !== undefined ? { maxOutputTokens: agent.maxOutputTokens } : {}),
    ...(request.signal ? { signal: request.signal } : {}),
  });
  if (request.recordUsage) await usageOf(dependencies).record(agent.key, generated.usage, new Date().toISOString());
  if (generated.finishReason === "tool-calls") {
    throw new AIMaxStepsError(agent.key, generated.steps ?? []);
  }
  return {
    text: generated.text,
    ...(agent.output === "json" ? { json: parseJson(generated.text, agent.key) } : {}),
    model: generated.model,
    finishReason: generated.finishReason,
    usage: generated.usage,
    steps: generated.steps ?? [],
  };
}

async function wireTools(
  dependencies: AIServiceDependencies,
  modules: Map<string, Promise<ReadonlyMap<string, PreparedTool>>>,
  app: AIApp,
  agent: AIResolvedAgent,
  request: NormalizedRun,
  config: AIConfigStore,
): Promise<readonly AIGenerateTool[]> {
  const names = new Set<string>();
  const tools: AIGenerateTool[] = [];
  const allowed = request.tools === undefined ? undefined : new Set(request.tools);
  const readClientTool = request.readClientTool;
  for (const key of new Set([...agent.tools, ...(request.requiredTools ?? [])])) {
    if (allowed && !allowed.has(key)) continue;
    const tool = await loadTool(dependencies, modules, app, key);
    const name = aiToolCallName(tool.key);
    if (names.has(name)) throw new AIError(`AI tool call name collides: ${tool.key}`);
    names.add(name);
    const stored = await readPrivateConfig(config, toolConfigKey(tool.key));
    const override = stored === undefined ? undefined : parseAIToolOverride(tool.key, stored);
    tools.push({
      key: tool.key,
      name,
      description: override?.description ?? tool.description,
      inputSchema: tool.jsonSchema,
      execute: (input, context) => invokeTool(tool, input, {
        agent: agent.key,
        ...(context.signal ? { signal: context.signal } : {}),
        ...(request.context ? { context: request.context } : {}),
        ...(request.callRoute ? { callRoute: request.callRoute } : {}),
        ...(request.readReference ? { readReference: request.readReference } : {}),
        ...(readClientTool ? {
          readClientTool: (kind, action) => readClientTool(kind, action, context.toolCallId),
        } : {}),
      }),
    });
  }
  return tools;
}

async function loadTool(
  dependencies: AIServiceDependencies,
  modules: Map<string, Promise<ReadonlyMap<string, PreparedTool>>>,
  app: AIApp,
  key: string,
): Promise<PreparedTool> {
  const moduleKey = dependencies.registry.toolOwners.get(key);
  if (!moduleKey) throw new AIError(`AI tool is not registered: ${key}`);
  const loaded = await loadModule(dependencies, modules, app, moduleKey);
  const tool = loaded.get(key);
  if (!tool) throw new AIError(`AI tool is not registered: ${key}`);
  return tool;
}

function loadModule(
  dependencies: AIServiceDependencies,
  modules: Map<string, Promise<ReadonlyMap<string, PreparedTool>>>,
  app: AIApp,
  moduleKey: string,
): Promise<ReadonlyMap<string, PreparedTool>> {
  const existing = modules.get(moduleKey);
  if (existing) return existing;
  const module = dependencies.registry.toolModules.find((item) => item.key === moduleKey);
  if (!module) throw new AIError(`AI tool module is not registered: ${moduleKey}`);
  const pending = module.load().then(async (source) => {
    const exported = new Set(source.tools.map((tool) => tool.key));
    for (const key of module.toolKeys) {
      if (!exported.has(key)) throw new AIError(`AI tool module is missing tool: ${module.key} -> ${key}`);
    }
    const prepared = new Map<string, PreparedTool>();
    for (const tool of source.tools) {
      if (!module.toolKeys.includes(tool.key)) {
        throw new AIError(`AI tool module exported an undeclared tool: ${module.key} -> ${tool.key}`);
      }
      prepared.set(tool.key, await prepareTool(tool, app));
    }
    return prepared;
  });
  modules.set(moduleKey, pending);
  pending.catch(() => {
    if (modules.get(moduleKey) === pending) modules.delete(moduleKey);
  });
  return pending;
}

export async function prepareTool(tool: AIToolDefinition, app: AIApp): Promise<PreparedTool> {
  const execute = await tool.create(app);
  if (typeof execute !== "function") throw new AIError(`Invalid AI tool create: ${tool.key}`);
  return {
    key: tool.key,
    description: tool.description,
    input: tool.input,
    jsonSchema: toJsonSchema(tool.input),
    execute,
  };
}

export async function invokeTool(tool: PreparedTool, input: unknown, context: AIToolContext): Promise<JsonValue> {
  if (context.signal?.aborted) throw context.signal.reason ?? new AIError("AI tool was aborted");
  try {
    const parsed = tool.input.parse(input);
    return asJsonValue(await tool.execute(parsed, context));
  } catch (error) {
    if (context.signal?.aborted) throw error;
    return { error: error instanceof Error ? error.message : "AI tool failed" };
  }
}

function asJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("AI tool returned a non-finite number");
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => asJsonValue(item));
  if (typeof value === "object") {
    const result: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) throw new TypeError("AI tool returned undefined");
      result[key] = asJsonValue(item);
    }
    return result;
  }
  throw new TypeError("AI tool returned a non-JSON value");
}

async function runHooks(
  dependencies: AIServiceDependencies,
  hooks: Map<string, Promise<AIRunHook>>,
  app: AIApp,
  turn: Parameters<AIRunHook>[0],
) {
  for (const hook of dependencies.registry.hooks) {
    if (!hook.agents.includes(turn.agent)) continue;
    await loadHook(hooks, app, hook).then((handler) => handler(turn));
  }
}

function loadHook(
  hooks: Map<string, Promise<AIRunHook>>,
  app: AIApp,
  hook: AIRegistry["hooks"][number],
): Promise<AIRunHook> {
  const existing = hooks.get(hook.key);
  if (existing) return existing;
  const pending = Promise.resolve(hook.create(app)).then((handler) => {
    if (typeof handler !== "function") throw new AIError(`Invalid AI hook create: ${hook.key}`);
    return handler;
  });
  hooks.set(hook.key, pending);
  pending.catch(() => {
    if (hooks.get(hook.key) === pending) hooks.delete(hook.key);
  });
  return pending;
}

function parseJson(text: string, agent: string): JsonValue {
  try {
    return readJsonText(text);
  } catch (error) {
    throw new AIInvalidJsonError(`AI agent returned invalid JSON: ${agent}`, { cause: error });
  }
}

function systemPrompt(base: string, extra?: string) {
  const added = extra?.trim();
  if (!added) return base;
  return `${base}\n\n${added}`;
}

function normalizeRun(input: AIRunInput): NormalizedRun {
  if (!input || typeof input !== "object") throw new AIError("AI run input is required");
  const agent = boundedText(input.agent, "AI agent", 512);
  const prompt = input.prompt === undefined ? undefined : boundedText(input.prompt, "AI prompt", textLimit);
  const messages = input.messages === undefined ? undefined : normalizeMessages(input.messages);
  if (Boolean(prompt) === Boolean(messages?.length)) {
    throw new AIError("AI run requires exactly one prompt or non-empty messages array");
  }
  return {
    agent,
    recordUsage: input.recordUsage !== false,
    ...(input.modelId === undefined ? {} : { modelId: boundedText(input.modelId, "AI model", 240) }),
    ...(prompt !== undefined ? { prompt } : {}),
    ...(messages ? { messages } : {}),
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
    ...(input.instructions === undefined ? {} : { instructions: normalizeInstructions(input.instructions) }),
    ...(input.tools === undefined ? {} : { tools: normalizeToolFilter(input.tools) }),
    ...(input.requiredTools === undefined ? {} : { requiredTools: normalizeToolFilter(input.requiredTools) }),
    ...(input.minimumSteps === undefined ? {} : { minimumSteps: boundedSteps(input.minimumSteps) }),
    ...(input.finalAnswerInstructions === undefined ? {} : { finalAnswerInstructions: normalizeInstructions(input.finalAnswerInstructions) }),
    ...(input.answerAfterTool ? { answerAfterTool: input.answerAfterTool } : {}),
    ...(input.context === undefined ? {} : { context: normalizeContext(input.context) }),
    ...(input.readReference ? { readReference: input.readReference } : {}),
    ...(input.readClientTool ? { readClientTool: input.readClientTool } : {}),
    ...(input.callRoute ? { callRoute: input.callRoute } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  };
}

function normalizeInstructions(value: string) {
  if (typeof value !== "string") throw new AIError("AI instructions must be a string");
  const text = value.trim();
  if (text.length > textLimit) throw new AIError("AI instructions are too large");
  return text;
}

function normalizeToolFilter(tools: readonly string[]): readonly string[] {
  if (!Array.isArray(tools) || tools.length > 32) throw new AIError("AI tools must be an array of at most 32 keys");
  const keys: string[] = [];
  for (const key of tools) {
    if (typeof key !== "string" || !key.trim() || key.trim().length > 512) throw new AIError("AI tool key is invalid");
    keys.push(key.trim());
  }
  return Object.freeze(keys);
}

function normalizeMessages(messages: readonly AITextMessage[]): readonly AITextMessage[] {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > messageLimit) {
    throw new AIError("AI messages must contain between 1 and 100 items");
  }
  return Object.freeze(messages.map((message, index) => {
    if (!message || (message.role !== "user" && message.role !== "assistant")) {
      throw new AIError(`Invalid AI message role at index ${index}`);
    }
    return Object.freeze({
      role: message.role,
      content: boundedText(message.content, `AI message content at index ${index}`, textLimit),
    });
  }));
}

function normalizeContext(value: AIContext): AIContext {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AIError("AI context must be an object");
  }
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(value);
  } catch (error) {
    throw new AIError("AI context must be JSON", { cause: error });
  }
  if (typeof encoded !== "string") throw new AIError("AI context must be JSON");
  if (encoded.length > contextLimit) throw new AIError("AI context is too large");
  const parsed: unknown = JSON.parse(encoded);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AIError("AI context must be an object");
  }
  return parsed as AIContext;
}
