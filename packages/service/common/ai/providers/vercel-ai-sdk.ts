import type { JsonValue } from "@platform/schema/index.ts";
import type { AIAnswerAfterTool, AIFinishReason, AITestObserver, AIRunStep, AIRunStepCall, AIUsage } from "../contracts.ts";
import type { AIResolvedProvider } from "../override.ts";

export type AIGenerateTool = Readonly<{
  key: string;
  name: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  execute(input: unknown, context: Readonly<{ signal?: AbortSignal; toolCallId?: string }>): Promise<unknown>;
}>;

export type AIGenerateInput = Readonly<{
  onProgress?: AITestObserver;
  system: string;
  prompt?: string;
  messages?: readonly { role: "user" | "assistant"; content: string }[];
  tools: readonly AIGenerateTool[];
  maxSteps: number;
  finalAnswerInstructions?: string;
  answerAfterTool?: AIAnswerAfterTool;
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}>;

export type AIGenerateResult = Readonly<{
  text: string;
  model: string;
  finishReason: AIFinishReason;
  usage: AIUsage;
  steps?: readonly AIRunStep[];
}>;

export type AIProviderStreamEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "reasoning"; readonly text: string }
  | { readonly type: "tool-start"; readonly name: string }
  | { readonly type: "tool-end"; readonly name: string; readonly output: unknown }
  | { readonly type: "done"; readonly text: string; readonly finishReason: AIFinishReason; readonly usage: AIUsage; readonly model: string };

export interface AILanguageProvider {
  generateText(input: AIGenerateInput): Promise<AIGenerateResult>;
  streamText?(input: AIGenerateInput): AsyncIterable<AIProviderStreamEvent>;
}

export interface AILanguageProviderFactory {
  create(provider: AIResolvedProvider & Readonly<{ apiKey: string; baseUrl: string }>): AILanguageProvider;
}

export function createVercelAIProviderFactory(): AILanguageProviderFactory {
  return {
    create(provider) {
      return {
        async generateText(input) {
          const [{ generateText, streamText, jsonSchema, stepCountIs, tool }, model] = await Promise.all([
            import("./ai-sdk.ts"),
            createModel(provider),
          ]);
          const tools = input.tools.length
            ? Object.fromEntries(input.tools.map((item) => [
              item.name,
              tool({
                description: item.description,
                inputSchema: jsonSchema(item.inputSchema),
                execute: (toolInput, options) => item.execute(toolInput, { signal: options.abortSignal, toolCallId: options.toolCallId }),
              }),
            ]))
            : undefined;
          const options = {
            model: model(provider.modelId),
            system: input.system,
            ...(input.prompt !== undefined
              ? { prompt: input.prompt }
              : { messages: [...(input.messages ?? [])] }),
            ...(tools ? { tools, stopWhen: stepCountIs(input.maxSteps), prepareStep: prepareFinalAnswer(input) } : {}),
            ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
            ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
            ...(input.signal ? { abortSignal: input.signal } : {}),
          };
          if (input.onProgress) {
            const observe = input.onProgress;
            const streamed = streamText({
              ...options,
              onStepFinish(step) {
                for (const item of readRunSteps([step], input.tools)) observe({ type: "step", step: item });
              },
            });
            for await (const part of streamed.fullStream) {
              if (part.type === "error") throw part.error;
              if (part.type === "abort") throw new Error("AI stream was aborted");
              if (part.type === "text-delta") observe({ type: "text", text: part.text });
              if (part.type === "tool-input-start") observe({ type: "tool-start", name: part.toolName, toolCallId: part.id });
            }
            return {
              text: await streamed.text,
              model: (await streamed.response).modelId || provider.modelId,
              finishReason: readFinishReason(await streamed.finishReason),
              usage: readUsage(await streamed.totalUsage),
              steps: readRunSteps(await streamed.steps, input.tools),
            };
          }
          const result = await generateText(options);
          return {
            text: result.text,
            model: result.response?.modelId || provider.modelId,
            finishReason: readFinishReason(result.finishReason),
            usage: readUsage(result.usage),
            steps: readRunSteps(result.steps, input.tools),
          };
        },
        async *streamText(input) {
          const [{ streamText, jsonSchema, stepCountIs, tool }, model] = await Promise.all([
            import("./ai-sdk.ts"),
            createModel(provider),
          ]);
          const tools = input.tools.length
            ? Object.fromEntries(input.tools.map((item) => [
              item.name,
              tool({
                description: item.description,
                inputSchema: jsonSchema(item.inputSchema),
                execute: (toolInput, options) => item.execute(toolInput, { signal: options.abortSignal, toolCallId: options.toolCallId }),
              }),
            ]))
            : undefined;
          const result = streamText({
            model: model(provider.modelId),
            system: input.system,
            ...(input.prompt !== undefined
              ? { prompt: input.prompt }
              : { messages: [...(input.messages ?? [])] }),
            ...(tools ? { tools, stopWhen: stepCountIs(input.maxSteps), prepareStep: prepareFinalAnswer(input) } : {}),
            ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
            ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
            ...(input.signal ? { abortSignal: input.signal } : {}),
          });
          let text = "";
          for await (const part of result.fullStream) {
            if (part.type === "text-delta") {
              text += part.text;
              yield { type: "text", text: part.text };
            } else if (part.type === "reasoning-delta") {
              yield { type: "reasoning", text: part.text };
            } else if (part.type === "tool-input-start") {
              yield { type: "tool-start", name: part.toolName };
            } else if (part.type === "tool-result") {
              yield { type: "tool-end", name: part.toolName, output: part.output };
            } else if (part.type === "error") {
              const reason = part.error;
              throw reason instanceof Error ? reason : new Error("AI stream failed", { cause: reason });
            } else if (part.type === "finish") {
              yield {
                type: "done",
                text,
                finishReason: readFinishReason(part.finishReason),
                usage: readUsage(part.totalUsage),
                model: provider.modelId,
              };
            }
          }
        },
      };
    },
  };
}

type CompletedToolResult = Readonly<{ toolName: string; input: unknown; output: unknown }>;

function prepareFinalAnswer({ finalAnswerInstructions, answerAfterTool, maxSteps, system, tools }: AIGenerateInput) {
  if (!finalAnswerInstructions && !answerAfterTool) return undefined;
  const keys = new Map(tools.map(tool => [tool.name, tool.key]));
  return ({ stepNumber, steps }: { stepNumber: number; steps: readonly { toolCalls: readonly unknown[]; toolResults: readonly CompletedToolResult[] }[] }) => {
    const previous = steps.at(-1);
    const results = previous?.toolResults;
    const answered = answerAfterTool && results?.length && results.length === previous?.toolCalls.length && results.every(({ toolName, input, output }) => {
      const key = keys.get(toolName);
      return key !== undefined && answerAfterTool({ key, input, output });
    });
    if (answered || (finalAnswerInstructions && stepNumber === maxSteps - 1)) {
      return {
        toolChoice: "none" as const,
        instructions: finalAnswerInstructions ? `${system}\n\n${finalAnswerInstructions}` : system,
      };
    }
    return undefined;
  };
}

async function createModel(provider: AIResolvedProvider & Readonly<{ apiKey: string; baseUrl: string }>) {
  const options = {
    baseURL: provider.baseUrl,
    apiKey: provider.apiKey,
  };
  if (provider.protocol === "openai") {
    const { createOpenAI } = await import("@ai-sdk/openai");
    const client = createOpenAI(options);
    return (modelId: string) => client.chat(modelId);
  }
  if (provider.protocol === "anthropic") {
    const { createAnthropic } = await import("@ai-sdk/anthropic");
    const client = createAnthropic(options);
    return (modelId: string) => client(modelId);
  }
  const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible");
  const client = createOpenAICompatible({
    name: provider.key,
    ...options,
    includeUsage: true,
  });
  return (modelId: string) => client(modelId);
}

export function readRunSteps(
  steps: readonly unknown[],
  tools: readonly Readonly<{ key: string; name: string }>[],
): AIRunStep[] {
  const keys = new Map(tools.map((tool) => [tool.name, tool.key]));
  return steps.flatMap((step, index) => {
    if (!step || typeof step !== "object") return [];
    const record = step as Record<string, unknown>;
    const stepNumber = record.stepNumber;
    return [Object.freeze({
      step: typeof stepNumber === "number" && Number.isSafeInteger(stepNumber) ? stepNumber + 1 : index + 1,
      finishReason: readFinishReason(record.finishReason),
      text: typeof record.text === "string" ? record.text : "",
      calls: Object.freeze(readStepCalls(record.toolCalls, record.toolResults, record.content, keys)),
    })];
  });
}

function readStepCalls(
  calls: unknown,
  results: unknown,
  content: unknown,
  keys: ReadonlyMap<string, string>,
): AIRunStepCall[] {
  if (!Array.isArray(calls)) return [];
  const outputs = new Map<string, JsonValue | null>();
  if (Array.isArray(results)) {
    for (const result of results) {
      if (!result || typeof result !== "object") continue;
      const record = result as Record<string, unknown>;
      if (typeof record.toolCallId !== "string") continue;
      outputs.set(record.toolCallId, jsonValue(record.output));
    }
  }
  const failed = new Set<string>();
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part?.type === "tool-error" && typeof part.toolCallId === "string") failed.add(part.toolCallId);
    }
  }
  const parsed: AIRunStepCall[] = [];
  for (const call of calls) {
    if (!call || typeof call !== "object") continue;
    const record = call as Record<string, unknown>;
    if (typeof record.toolName !== "string" || typeof record.toolCallId !== "string") continue;
    const output = failed.has(record.toolCallId) || record.invalid === true || record.error !== undefined
      ? { status: "failed", ...(record.invalid === true ? { reason: "invalid_tool_input" } : {}) }
      : outputs.get(record.toolCallId) ?? null;
    parsed.push(Object.freeze({
      key: keys.get(record.toolName) ?? "",
      name: record.toolName,
      toolCallId: record.toolCallId,
      input: jsonValue(record.input ?? record.args),
      output,
    }));
  }
  return parsed;
}

function jsonValue(value: unknown): JsonValue | null {
  if (value === undefined) return null;
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) return null;
    return JSON.parse(encoded) as JsonValue;
  } catch {
    return null;
  }
}

function readFinishReason(value: unknown): AIFinishReason {
  const reason = typeof value === "string" ? value : "other";
  if (reason === "stop" || reason === "length" || reason === "content-filter" || reason === "error") {
    return reason;
  }
  if (reason === "tool-calls" || reason === "tool_calls") return "tool-calls";
  return "other";
}

function readUsage(value: unknown): AIUsage {
  const usage = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const inputTokens = tokenCount(usage.inputTokens ?? usage.promptTokens);
  const outputTokens = tokenCount(usage.outputTokens ?? usage.completionTokens);
  const totalTokens = tokenCount(usage.totalTokens) ?? (
    inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined
  );
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
