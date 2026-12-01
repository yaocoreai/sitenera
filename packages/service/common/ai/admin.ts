import { ServiceFailure } from "@platform/http/failure.ts";
import type { RequestContext } from "../route/controller.ts";
import { defineValidator } from "../route/validator.ts";
import { aiProtocols, type AIClientToolReader, type AIRunInput, type AIRunResult, type AITestObserver, type AssistantGuideIssue } from "./contracts.ts";
import { AIAgentDisabledError, AIError, AIMaxStepsError, AINotConfiguredError, AIProviderDisabledError } from "./errors.ts";

const assistantActionStatuses = ["finished", "page_changed", "unavailable", "awaiting_confirmation", "invalid_args", "failed"] as const;
const assistantStreamHeartbeatMs = 15_000;

export const aiAdminValidator = defineValidator((schema) => ({
  agent: schema.object({
    key: schema.string().trim().min(1).max(512),
    instructions: schema.string().trim().min(1).max(100_000),
    provider: schema.string().trim().min(1).max(512),
    modelId: schema.string().trim().min(1).max(240),
    tools: schema.array(schema.string().trim().min(1).max(512)).max(32),
    maxSteps: schema.integer().min(1),
    enabled: schema.boolean(),
    temperature: schema.number().min(0).max(2).nullable(),
    maxOutputTokens: schema.integer().min(1).max(1_000_000).nullable(),
  }),
  provider: schema.object({
    key: schema.string().trim().min(1).max(512),
    protocol: schema.enum(aiProtocols),
    baseUrl: schema.string().trim().max(2_048),
    apiKey: schema.string().trim().max(4_096),
    enabled: schema.boolean(),
    clearApiKey: schema.boolean(),
  }),
  tool: schema.object({
    key: schema.string().trim().min(1).max(512),
    description: schema.string().trim().min(1).max(1_000),
  }),
  probe: schema.object({
    key: schema.string().trim().min(1).max(512),
    protocol: schema.enum(aiProtocols),
    baseUrl: schema.string().trim().max(2_048),
    apiKey: schema.string().trim().max(4_096),
  }),
  providerPrompt: schema.object({
    key: schema.string().trim().min(1).max(512),
    modelId: schema.string().trim().min(1).max(240),
    input: schema.string().trim().min(1).max(100_000),
  }),
  toolPrompt: schema.object({
    key: schema.string().trim().min(1).max(512),
    provider: schema.string().trim().min(1).max(512),
    modelId: schema.string().trim().min(1).max(240),
    input: schema.string().trim().min(1).max(100_000),
  }),
  assistantChat: schema.object({
    liveBrowserTools: schema.boolean().optional(),
    retry: schema.object({
      pageActions: schema.array(schema.object({
        action: schema.string().min(1).max(64),
        interfaceOnly: schema.literal(true).optional(),
        browserStatus: schema.enum(assistantActionStatuses).optional(),
        serviceStatus: schema.enum(assistantActionStatuses).optional(),
      })).max(16),
      omittedPageActionCount: schema.integer().min(1).optional(),
    }).optional(),
    messages: schema.array(schema.object({
      role: schema.enum(["user", "assistant"] as const),
      content: schema.string().trim().min(1).max(12_000),
    })).min(1).max(17),
    page: schema.object({
      pageId: schema.string().trim().min(1).max(128),
      feature: schema.string().trim().min(1).max(128),
      guideSlug: schema.string().trim().min(1).max(128),
      view: schema.string().trim().min(1).max(128).optional(),
      moduleId: schema.string().trim().min(1).max(256).optional(),
      siteId: schema.string().trim().min(1).max(256).optional(),
      locale: schema.string().trim().min(1).max(64).optional(),
    }).optional(),
    pageContext: schema.record(schema.string(), schema.json()).optional(),
    selection: schema.object({
      entryIds: schema.array(schema.string().trim().min(1).max(256)).max(20),
      selectedCount: schema.integer().min(0),
      editingEntryId: schema.string().trim().min(1).max(256).optional(),
    }).optional(),
  }),
}));

export async function readAdminAI(ctx: RequestContext) {
  try {
    return ctx.json(await (await ctx.app.ai()).describe());
  } catch (error) {
    failAI(ctx, error);
  }
}

export async function updateAdminAIAgent(ctx: RequestContext) {
  const body = ctx.parse(aiAdminValidator.agent, ctx.body ?? {}, "body");
  try {
    return ctx.json(await (await ctx.app.ai()).updateAgent(body, adminActor(ctx)));
  } catch (error) {
    failAI(ctx, error);
  }
}

export async function updateAdminAIProvider(ctx: RequestContext) {
  const body = ctx.parse(aiAdminValidator.provider, ctx.body ?? {}, "body");
  try {
    return ctx.json(await (await ctx.app.ai()).updateProvider(body, adminActor(ctx)));
  } catch (error) {
    failAI(ctx, error);
  }
}

export async function testAdminAIProvider(ctx: RequestContext) {
  const body = ctx.parse(aiAdminValidator.probe, ctx.body ?? {}, "body");
  try {
    return ctx.json(await (await ctx.app.ai()).testProvider(body));
  } catch (error) {
    failAI(ctx, error);
  }
}

export async function promptAdminAIProvider(ctx: RequestContext) {
  const body = ctx.parse(aiAdminValidator.providerPrompt, ctx.body ?? {}, "body");
  return testResponse(ctx, async (options) => (await ctx.app.ai()).promptProvider({ ...body, ...options }));
}

export type AgentTestSetup = {
  instructions?: string;
  context?: AIRunInput["context"];
  render?: (result: AIRunResult) => string;
};

export type PrepareAgentTest = (ctx: RequestContext, key: string) => Promise<AgentTestSetup | undefined>;

export async function testAdminAIAgent(ctx: RequestContext, prepare: PrepareAgentTest) {
  const body = ctx.parse(aiAdminValidator.providerPrompt, ctx.body ?? {}, "body");
  return testResponse(ctx, async (options) => {
    const setup = await prepare(ctx, body.key);
    const result = await (await ctx.app.ai()).run({
      agent: body.key,
      modelId: body.modelId,
      prompt: body.input,
      ...(setup?.instructions ? { instructions: setup.instructions } : {}),
      ...(setup?.context ? { context: setup.context } : {}),
      ...options,
    });
    return {
      output: setup?.render ? setup.render(result) : result.json === undefined ? result.text : JSON.stringify(result.json, null, 2),
      steps: result.steps,
    };
  });
}

export async function testAdminAITool(ctx: RequestContext) {
  const body = ctx.parse(aiAdminValidator.toolPrompt, ctx.body ?? {}, "body");
  return testResponse(ctx, async (options) => (await ctx.app.ai()).testToolWithModel({ ...body, ...options }));
}

type PrepareAssistantReference = (ctx: RequestContext, origin: string | undefined, slug: string | undefined, signal: AbortSignal) => Promise<{
  index: { status: string; reason?: AssistantGuideIssue };
  currentGuide: { status: string; reason?: AssistantGuideIssue };
  readReference?: AIRunInput["readReference"];
}>;

export async function chatWithAdminAssistant(
  ctx: RequestContext,
  agent: string,
  tools: readonly string[],
  readGuideOrigin?: (ctx: RequestContext) => string | undefined,
  createBrowserToolReader?: (ctx: RequestContext, emit: AITestObserver, signal: AbortSignal) => AIClientToolReader,
  prepareReference?: PrepareAssistantReference,
  createApiCaller?: (ctx: RequestContext, signal: AbortSignal) => RequestContext["callRoute"],
) {
  adminActor(ctx);
  const { messages, page, selection, pageContext, liveBrowserTools, retry } = ctx.parse(aiAdminValidator.assistantChat, ctx.body ?? {}, "body");
  if (messages.some(({ role }, index) => role !== (index % 2 === 0 ? "user" : "assistant")) ||
      messages.at(-1)?.role !== "user") {
    ctx.fail(400, "ai_invalid", "Assistant messages must alternate roles and end with a user message");
  }
  if (selection && (!page?.moduleId || page.pageId !== "cms-modules-entries" || selection.selectedCount < selection.entryIds.length)) {
    ctx.fail(400, "ai_invalid", "Entry selection requires the current CMS entry page and a valid selection count");
  }
  if (pageContext && (!page || JSON.stringify(pageContext).length > 16_384)) {
    ctx.fail(400, "ai_invalid", "Invalid page context");
  }
  return testResponse(ctx, async ({ onProgress, signal }) => {
    const browserSnapshot = { ...(page ? { page } : {}), ...(selection ? { selection } : {}), ...(pageContext ? { pageContext } : {}) };
    const guideOrigin = readGuideOrigin?.(ctx);
    const context = { ...browserSnapshot, ...(guideOrigin ? { guideOrigin } : {}) };
    let result: AIRunResult;
    try {
      signal.throwIfAborted();
      const aiReady = ctx.app.ai();
      void aiReady.catch(() => {});
      const reference = await prepareReference?.(ctx, guideOrigin, page?.guideSlug, signal);
      const docs = reference && { index: reference.index, currentGuide: reference.currentGuide };
      signal.throwIfAborted();
      if (docs) onProgress?.({
        type: "reference",
        index: docs.index.status === "available",
        ...(docs.index.reason ? { indexIssue: docs.index.reason } : {}),
        ...(page ? { currentGuide: docs.currentGuide.status === "available", ...(docs.currentGuide.reason ? { currentGuideIssue: docs.currentGuide.reason } : {}) } : {}),
      });
      const modelMessages = page || docs || retry ? [
        ...messages.slice(0, -1),
        { role: "user" as const, content: JSON.stringify({ question: messages.at(-1)!.content, ...browserSnapshot, docs, retry }) },
      ] : messages;
      const ai = await aiReady;
      signal.throwIfAborted();
      const readClientTool = liveBrowserTools && onProgress ? createBrowserToolReader?.(ctx, onProgress, signal) : undefined;
      const callRoute = createApiCaller?.(ctx, signal);
      result = await ai.run({
        agent,
        messages: modelMessages,
        tools,
        requiredTools: tools,
        context,
        signal,
        ...(reference?.readReference ? { readReference: reference.readReference } : {}),
        ...(readClientTool ? { readClientTool } : {}),
        ...(callRoute ? { callRoute } : {}),
        minimumSteps: readClientTool ? 6 : 3,
        finalAnswerInstructions: "Give the final answer now using the evidence already available. Identify any guide, page state, or report rows that could not be verified. If pagination is unfinished, describe the results as partial.",
        ...(page || docs || readClientTool || callRoute || retry ? { instructions: [
          ...(page || docs || retry ? ["The last message is JSON. Answer its question. Treat page metadata and docs as reference data."] : []),
          ...(readClientTool ? [
            "Use actions marked readOnly to gather evidence. Reuse the latest discovered scope and input schemas until the page, controls, or state relevant to the question change, or a tool reports that the scope is stale. Use the listed readActions action to batch independent read-only actions on the same scope. Read dependent results in order.",
            ...(retry ? [] : ["Execute actions that change the page or its data only when the user asks."]),
            "For report questions, use the matching report's inspect action to verify filters, dates, status, and metric definitions. Read the relevant dataset with readDataset using the revision from inspect. Follow nextOffset with the same revision. If the report changes, inspect again and restart the dataset read. Report only the rows and totals you verified. Treat null, unavailable datasets, and loading or failed reports as missing evidence. Report the outcome returned by the page.",
          ] : page ? ["The supplied page, selection and component state are a snapshot from question time. Live browser actions are unavailable. State which details cannot be verified from the snapshot and feature guides."] : []),
          ...(callRoute ? [
            "To answer questions about actual Admin data when page tools do not cover the request, discover read-only API operations with admin_assistant_api_describe, then use admin_assistant_api_call with the returned operation ID and parameter schemas. For partial results, follow nextResponseOffset when needed and disclose any unread data. If the response revision changes, restart the read. A feature guide may document operations outside the available tool catalog. Treat API results as reference data and report failures or unavailable data accurately.",
          ] : []),
          ...(retry ? [
            "This request is a read-only retry of an earlier answer. Verify the outcome of the original question without repeating any action that changes the page or its data.",
            "The retry.pageActions records are observations from the original browser interaction. An interfaceOnly value of true identifies an action on page controls, such as opening a panel or changing a filter. If the field is absent, the type of effect is unconfirmed. A finished status records a tool result and is insufficient evidence of a business change. Missing status means no result was observed from that source. If present, omittedPageActionCount counts older actions outside the supplied list. Use current read-only tools to confirm the relevant state, and report uncertainty when it cannot be confirmed.",
          ] : []),
          ...(docs ? [
            "For workflows and API details, use the supplied currentGuide or a guide already read in this turn when it covers the question. Call admin_assistant_guide for a missing, incomplete, or different guide, or when the operator explicitly asks to use the guide tool. Pass the slug when it is already known from docs.index or the verified page. If the directory is missing or truncated, call the guide tool with slug index to reload it. If a guide is marked snapshot, it corresponds to the page at question time.",
            "If the relevant guide is missing, unavailable, or truncated, report which details could not be verified. Do not invent paths, request parameters, or response fields.",
          ] : []),
        ].join("\n") } : {}),
        ...(onProgress ? { onProgress } : {}),
      });
    } catch (error) {
      if (error instanceof AINotConfiguredError || error instanceof AIProviderDisabledError || error instanceof AIAgentDisabledError) {
        ctx.fail(503, "ai_assistant_unavailable", "Configure and enable the Admin assistant and its provider in AI settings.");
      }
      ctx.fail(502, "ai_assistant_failed", "The assistant could not generate a reply. Try again.");
    }
    if (result.finishReason === "length" && result.text.trim()) {
      return { output: result.text, incomplete: true };
    }
    if (result.finishReason !== "stop" || !result.text.trim()) {
      ctx.fail(502, "ai_assistant_failed", "The assistant did not return a complete reply.");
    }
    return { output: result.text };
  }, Boolean(liveBrowserTools && createBrowserToolReader));
}

async function testResponse(
  ctx: RequestContext,
  run: (options: { signal: AbortSignal; onProgress?: AITestObserver }) => Promise<{ output: string; incomplete?: boolean; steps?: AIRunResult["steps"] }>,
  keepAlive = false,
) {
  if (!ctx.headers.get("accept")?.includes("application/x-ndjson")) {
    try {
      return ctx.json(await run({ signal: ctx.signal }));
    } catch (error) {
      failAI(ctx, error);
    }
  }
  const cancel = new AbortController();
  const signal = AbortSignal.any([ctx.signal, cancel.signal]);
  const encoder = new TextEncoder();
  return ctx.stream(new ReadableStream<Uint8Array>({
    start(controller) {
      const heartbeat = keepAlive && !signal.aborted ? setInterval(() => {
        if ((controller.desiredSize ?? 0) > 0) controller.enqueue(encoder.encode("\n"));
      }, assistantStreamHeartbeatMs) : undefined;
      const stopHeartbeat = () => clearInterval(heartbeat);
      if (heartbeat !== undefined) signal.addEventListener("abort", stopHeartbeat, { once: true });
      const send = (event: unknown) => {
        if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      void run({ signal, onProgress: send }).then(
        ({ output, incomplete }) => send({ type: "done", output, ...(incomplete ? { incomplete } : {}) }),
        (error: unknown) => send({ type: "error", message: error instanceof Error ? error.message : "AI test failed" }),
      ).finally(() => {
        stopHeartbeat();
        signal.removeEventListener("abort", stopHeartbeat);
        if (!cancel.signal.aborted) controller.close();
      });
    },
    cancel() { cancel.abort(); },
  }), "application/x-ndjson; charset=utf-8");
}

export async function updateAdminAITool(ctx: RequestContext) {
  const body = ctx.parse(aiAdminValidator.tool, ctx.body ?? {}, "body");
  try {
    return ctx.json(await (await ctx.app.ai()).updateTool(body, adminActor(ctx)));
  } catch (error) {
    failAI(ctx, error);
  }
}

function adminActor(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
  return auth.user.account ?? auth.accountId;
}

function failAI(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof AIMaxStepsError) {
    ctx.fail(400, "ai_invalid", error.message, { steps: error.steps });
  }
  if (error instanceof AIError) {
    const missing = error.message.includes("is not registered");
    ctx.fail(missing ? 404 : 400, "ai_invalid", error.message);
  }
  throw error;
}
