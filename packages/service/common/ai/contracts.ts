import type { AnySchema, JsonValue } from "@platform/schema/index.ts";
import type { RequestContext } from "../route/controller.ts";
import { assertNamespaceKey } from "../queue/service.ts";
import { AIError } from "./errors.ts";

export const aiProtocols = ["openai", "anthropic", "openai-compatible"] as const;
export type AIProtocol = (typeof aiProtocols)[number];

export const aiOutputs = ["text", "json"] as const;
export type AIOutput = (typeof aiOutputs)[number];

export const aiFinishReasons = [
  "stop",
  "length",
  "content-filter",
  "tool-calls",
  "error",
  "other",
] as const;
export type AIFinishReason = (typeof aiFinishReasons)[number];

export type AITextMessage = Readonly<{
  role: "user" | "assistant";
  content: string;
}>;

export type AIContext = Readonly<Record<string, JsonValue>>;

export type AssistantGuideIssue = "origin_unconfigured" | "guide_404" | "guide_http_error" | "invalid_document" | "guide_request_failed";

export type AITestProgress =
  | { type: "text"; text: string }
  | { type: "tool-start"; name: string; toolCallId?: string }
  | { type: "reference"; index: boolean; currentGuide?: boolean; indexIssue?: AssistantGuideIssue; currentGuideIssue?: AssistantGuideIssue }
  | { type: "client-tool"; name: AIClientTool; callId: string; toolCallId?: string; request?: AIPageToolRequest; expiresAt?: number }
  | { type: "step"; step: AIRunStep };

export type AIClientTool = "page" | "selection" | "context";
export type AIPageToolRequest =
  | { op: "read" }
  | { op: "execute"; scope: string; action: string; args: Readonly<Record<string, JsonValue>> };
export type AIClientToolReader = (kind: AIClientTool, request?: AIPageToolRequest, toolCallId?: string) => Promise<JsonValue>;
export type AIReferenceReader = (key: string) => AIContext | undefined;
export type AITestObserver = (event: AITestProgress) => void;

export type AIAnswerAfterTool = (result: Readonly<{ key: string; input: unknown; output: unknown }>) => boolean;

export type AIRunInput = Readonly<{
  onProgress?: AITestObserver;
  recordUsage?: boolean;
  agent: string;
  modelId?: string;
  prompt?: string;
  messages?: readonly AITextMessage[];
  instructions?: string;
  tools?: readonly string[];
  /** Built-in tools required by this entry point. A run with required tools allows at least one tool step and one reply step. */
  requiredTools?: readonly string[];
  minimumSteps?: number;
  finalAnswerInstructions?: string;
  answerAfterTool?: AIAnswerAfterTool;
  context?: AIContext;
  readReference?: AIReferenceReader;
  readClientTool?: AIClientToolReader;
  callRoute?: RequestContext["callRoute"];
  signal?: AbortSignal;
}>;

export type AIStreamEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly text: string }
  | { readonly type: "tool-start"; readonly key: string }
  | { readonly type: "tool-end"; readonly key: string; readonly output: unknown }
  | { readonly type: "done"; readonly text: string; readonly finishReason: AIFinishReason };

export type AIUsage = Readonly<{
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}>;

export type AIRunStepCall = Readonly<{
  toolCallId?: string;
  key: string;
  name: string;
  input: JsonValue | null;
  output: JsonValue | null;
}>;

export type AIRunStep = Readonly<{
  step: number;
  finishReason: AIFinishReason;
  text: string;
  calls: readonly AIRunStepCall[];
}>;

export type AIRunResult = Readonly<{
  text: string;
  json?: JsonValue;
  model: string;
  finishReason: AIFinishReason;
  usage: AIUsage;
  steps: readonly AIRunStep[];
}>;

export type AICatalogProvider = Readonly<{
  key: string;
  protocol: AIProtocol;
  baseUrl: string;
  enabled: boolean;
  configured: boolean;
  apiKeySet: boolean;
  overridden: boolean;
  defaults: Readonly<{
    protocol: AIProtocol;
    baseUrl: string;
    enabled: boolean;
  }>;
}>;

export type AIAgentUsage = Readonly<{
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}>;

export const emptyAIAgentUsage: AIAgentUsage = Object.freeze({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
});

export type AICatalogAgent = Readonly<{
  key: string;
  instructions: string;
  provider: string;
  modelId: string;
  tools: readonly string[];
  allowedTools: readonly string[];
  maxSteps: number;
  output: AIOutput;
  enabled: boolean;
  configured: boolean;
  temperature: number | null;
  maxOutputTokens: number | null;
  overridden: boolean;
  usage: AIAgentUsage;
  defaults: Readonly<{
    instructions: string;
    provider: string;
    modelId: string;
    tools: readonly string[];
    maxSteps: number;
    enabled: true;
    temperature: null;
    maxOutputTokens: null;
  }>;
}>;

export type AICatalogTool = Readonly<{
  key: string;
  description: string;
  codeDescription: string;
  inputSchema: JsonValue;
  declaredBy: readonly string[];
  enabledOn: readonly string[];
  overridden: boolean;
}>;

/** Compact tool row for option pickers and site overlays. */
export type AIToolListItem = Readonly<{
  key: string;
  description: string;
}>;

export type AICatalog = Readonly<{
  stats: Readonly<{
    agents: number;
    enabledAgents: number;
    tools: number;
    providers: number;
    configuredProviders: number;
    overriddenAgents: number;
    overriddenTools: number;
    calls: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  }>;
  agents: readonly AICatalogAgent[];
  tools: readonly AICatalogTool[];
  providers: readonly AICatalogProvider[];
}>;

export type AIAgentUpdate = Readonly<{
  key: string;
  instructions: string;
  provider: string;
  modelId: string;
  tools: readonly string[];
  maxSteps: number;
  enabled: boolean;
  temperature: number | null;
  maxOutputTokens: number | null;
}>;

export type AIProviderUpdate = Readonly<{
  key: string;
  protocol: AIProtocol;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  clearApiKey: boolean;
}>;

export type AIToolUpdate = Readonly<{
  key: string;
  description: string;
}>;

export type AIProviderProbeInput = Readonly<{
  key: string;
  protocol: AIProtocol;
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
}>;

export type AIProviderProbeResult = Readonly<{
  ok: true;
  status: number;
}>;

export type AIProviderPromptInput = Readonly<{
  onProgress?: AITestObserver;
  key: string;
  modelId: string;
  input: string;
  signal?: AbortSignal;
}>;

export type AIProviderPromptResult = Readonly<{
  output: string;
}>;

export type AIToolTestInput = Readonly<{
  onProgress?: AITestObserver;
  key: string;
  input: string;
  signal?: AbortSignal;
}>;

export type AIToolTestResult = Readonly<{
  output: string;
}>;

export interface AI {
  run(input: AIRunInput): Promise<AIRunResult>;
  stream(input: AIRunInput): AsyncIterable<AIStreamEvent>;
  describe(): Promise<AICatalog>;
  /** Registered tools with descriptions, for option-based configuration UIs. */
  listTools(): Promise<readonly AIToolListItem[]>;
  updateAgent(input: AIAgentUpdate, actor?: string): Promise<AICatalog>;
  updateProvider(input: AIProviderUpdate, actor?: string): Promise<AICatalog>;
  updateTool(input: AIToolUpdate, actor?: string): Promise<AICatalog>;
  testProvider(input: AIProviderProbeInput): Promise<AIProviderProbeResult>;
  promptProvider(input: AIProviderPromptInput): Promise<AIProviderPromptResult>;
  testTool(input: AIToolTestInput): Promise<AIToolTestResult>;
  testToolWithModel(input: AIToolTestInput & { provider: string; modelId: string }): Promise<AIToolTestResult & { steps: readonly AIRunStep[] }>;
}

export type AIToolContext = Readonly<{
  agent: string;
  signal?: AbortSignal;
  context?: AIContext;
  readReference?: AIReferenceReader;
  readClientTool?: AIClientToolReader;
  callRoute?: RequestContext["callRoute"];
}>;

export type AIToolExecutor = (
  input: unknown,
  context: AIToolContext,
) => Promise<unknown>;

export type AIApp = object;

export type AIProviderDefinition = Readonly<{
  key: string;
  protocol: AIProtocol;
  baseUrl?: string;
  apiKey?: string;
  enabled: boolean;
}>;

export type AIAgentDefinition = Readonly<{
  key: string;
  instructions: string;
  provider: string;
  modelId: string;
  tools: readonly string[];
  maxSteps: number;
  output: AIOutput;
}>;

export type AIToolDefinition = Readonly<{
  key: string;
  description: string;
  input: AnySchema;
  create(app: AIApp): AIToolExecutor | Promise<AIToolExecutor>;
}>;

export type AIRunTurn = Readonly<{
  agent: string;
  prompt?: string;
  messages?: readonly AITextMessage[];
  context?: AIContext;
  result?: AIRunResult;
  error?: unknown;
  startedAt: string;
  finishedAt: string;
}>;

export type AIRunHook = (turn: AIRunTurn) => Promise<void>;

export type AIRunHookDefinition = Readonly<{
  key: string;
  agents: readonly string[];
  create(app: AIApp): AIRunHook | Promise<AIRunHook>;
}>;

export type AIToolModuleSource = Readonly<{
  tools: readonly AIToolDefinition[];
}>;

export type AIToolModuleDefinition = Readonly<{
  key: string;
  toolKeys: readonly string[];
  load(): Promise<AIToolModuleSource>;
}>;

const descriptionLimit = 1_000;
const instructionsLimit = 100_000;
const secretLimit = 4_096;
const modelLimit = 240;

export function defineAIProvider(
  definition: Readonly<{
    key: string;
    protocol: AIProtocol;
    baseUrl?: string;
    apiKey?: string;
    enabled?: boolean;
  }>,
): AIProviderDefinition {
  assertNamespaceKey(definition.key, "AI provider key");
  if (!aiProtocols.includes(definition.protocol)) {
    throw new TypeError(`Invalid AI provider protocol: ${definition.protocol}`);
  }
  const baseUrl = optionalProviderUrl(definition.baseUrl);
  if (definition.protocol === "openai-compatible" && !baseUrl) {
    throw new TypeError(`AI provider requires baseUrl: ${definition.key}`);
  }
  return Object.freeze({
    key: definition.key,
    protocol: definition.protocol,
    ...(baseUrl ? { baseUrl } : {}),
    ...(definition.apiKey === undefined ? {} : { apiKey: providerSecret(definition.apiKey) }),
    enabled: definition.enabled ?? true,
  });
}

export function defineAIAgent(
  definition: Readonly<{
    key: string;
    instructions: string;
    provider: string;
    modelId: string;
    tools?: readonly string[];
    maxSteps?: number;
    output: AIOutput;
  }>,
): AIAgentDefinition {
  assertNamespaceKey(definition.key, "AI agent key");
  assertNamespaceKey(definition.provider, "AI provider key");
  if (!aiOutputs.includes(definition.output)) {
    throw new TypeError(`Invalid AI agent output: ${definition.output}`);
  }
  const tools = Object.freeze([...(definition.tools ?? [])]);
  assertToolKeys(tools, definition.key);
  return Object.freeze({
    key: definition.key,
    instructions: boundedText(definition.instructions, "AI agent instructions", instructionsLimit),
    provider: definition.provider,
    modelId: boundedText(definition.modelId, "AI model", modelLimit),
    tools,
    maxSteps: boundedSteps(definition.maxSteps ?? 1),
    output: definition.output,
  });
}

export function defineAITool(
  definition: Readonly<{
    key: string;
    description: string;
    input: AnySchema;
    create(app: AIApp): AIToolExecutor | Promise<AIToolExecutor>;
  }>,
): AIToolDefinition {
  assertNamespaceKey(definition.key, "AI tool key");
  if (definition.input.node.kind !== "object") {
    throw new TypeError(`AI tool input must be an object: ${definition.key}`);
  }
  if (typeof definition.create !== "function") {
    throw new TypeError(`Invalid AI tool create: ${definition.key}`);
  }
  return Object.freeze({
    key: definition.key,
    description: boundedText(definition.description, "AI tool description", descriptionLimit),
    input: definition.input,
    create: definition.create,
  });
}

export function defineAIRunHook(
  definition: Readonly<{
    key: string;
    agents: readonly string[];
    create(app: AIApp): AIRunHook | Promise<AIRunHook>;
  }>,
): AIRunHookDefinition {
  assertNamespaceKey(definition.key, "AI hook key");
  if (!Array.isArray(definition.agents) || definition.agents.length < 1) {
    throw new TypeError(`AI hook requires agents: ${definition.key}`);
  }
  const agents = Object.freeze([...definition.agents]);
  for (const agent of agents) assertNamespaceKey(agent, "AI agent key");
  if (new Set(agents).size !== agents.length) {
    throw new TypeError(`Duplicate AI hook agent: ${definition.key}`);
  }
  if (typeof definition.create !== "function") {
    throw new TypeError(`Invalid AI hook create: ${definition.key}`);
  }
  return Object.freeze({
    key: definition.key,
    agents,
    create: definition.create,
  });
}

export function aiToolCallName(key: string): string {
  const name = key.replaceAll(".", "_");
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name)) {
    throw new AIError(`AI tool key cannot be sent to the model: ${key}`);
  }
  return name;
}

function assertToolKeys(tools: readonly string[], agent: string) {
  if (tools.length > 32) throw new TypeError(`AI agent has too many tools: ${agent}`);
  for (const key of tools) assertNamespaceKey(key, "AI tool key");
  if (new Set(tools).size !== tools.length) {
    throw new TypeError(`Duplicate AI agent tool: ${agent}`);
  }
}

export function boundedText(value: string, label: string, limit: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  const text = value.trim();
  if (text.length > limit) throw new TypeError(`${label} is too large`);
  return text;
}

export function boundedSteps(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError("AI maxSteps must be an integer of at least 1");
  }
  return value;
}

export function providerSecret(value: string): string {
  const secret = boundedText(value, "AI provider apiKey", secretLimit);
  if (/[\r\n]/.test(secret)) throw new TypeError("AI provider apiKey must be a single line");
  if (secret.includes("\u0000")) throw new TypeError("AI provider apiKey contains a character that cannot be sent");
  return secret;
}

export function optionalProviderUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return normalizeProviderUrl(value);
}

export function normalizeProviderUrl(value: string): string {
  const text = boundedText(value, "AI provider baseUrl", 2_048);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new TypeError("Invalid AI provider baseUrl");
  }
  if (
    !["http:", "https:"].includes(url.protocol)
    || url.username
    || url.password
    || url.search
    || url.hash
    || text.includes("?")
    || text.includes("#")
    || /^https?:\/\/[^/?#]*@/i.test(text)
  ) {
    throw new TypeError("Invalid AI provider baseUrl");
  }
  return text.replace(/\/+$/, "");
}

export function canonicalProviderBaseUrl(protocol: AIProtocol, value: string): string {
  const url = normalizeProviderUrl(value);
  if (protocol === "anthropic" && url === "https://api.anthropic.com") {
    return "https://api.anthropic.com/v1";
  }
  return url;
}

export function defaultProviderBaseUrl(protocol: AIProtocol): string | undefined {
  if (protocol === "openai") return "https://api.openai.com/v1";
  if (protocol === "anthropic") return "https://api.anthropic.com/v1";
  return undefined;
}
