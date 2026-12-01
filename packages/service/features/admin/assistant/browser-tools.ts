import { orm } from "@platform/database/builder.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { AIClientToolReader, AITestObserver } from "../../../common/ai/contracts.ts";
import type { RequestContext } from "../../../common/route/controller.ts";
import { defineValidator } from "../../../common/route/validator.ts";
import { adminAssistantToolCallTable } from "../tables.ts";

const toolTimeoutMs = 5_000;
const toolPollMs = 250;
const userInteractionTimeoutMs = 130_000;
const userInteractionPollMs = 1_000;
const localReceipts = new Map<string, (result: string) => void>();
// Let the reader collect a response accepted just before the submission deadline.
const toolReadGraceMs = 1_000;

const validator = defineValidator((schema) => ({
  result: schema.object({
    callId: schema.string().uuid(),
    kind: schema.enum(["page", "selection", "context"] as const),
    status: schema.enum(["ok", "page_changed", "unavailable", "invalid_args", "failed", "awaiting_confirmation"] as const),
    page: schema.object({
      pageId: schema.string().trim().min(1).max(128),
      feature: schema.string().trim().min(1).max(128),
      guideSlug: schema.string().trim().min(1).max(128),
      view: schema.string().trim().min(1).max(128).optional(),
      moduleId: schema.string().trim().min(1).max(256).optional(),
      siteId: schema.string().trim().min(1).max(256).optional(),
      locale: schema.string().trim().min(1).max(64).optional(),
    }).optional(),
    scope: schema.string().uuid().optional(),
    context: schema.record(schema.string(), schema.json()).optional(),
    actions: schema.record(schema.string().min(1).max(64), schema.object({
      title: schema.string().min(1).max(160).optional(),
      description: schema.string().min(1).max(400),
      inputSchema: schema.record(schema.string(), schema.json()),
      outputSchema: schema.record(schema.string(), schema.json()).optional(),
      effect: schema.enum(["read", "interface", "draft", "commit", "unclassified"] as const).optional(),
      readOnly: schema.boolean().optional(),
    })).optional(),
    outcome: schema.enum(["requested", "applied_to_draft", "unchanged"] as const).optional(),
    output: schema.json().optional(),
    selection: schema.object({
      entryIds: schema.array(schema.string().trim().min(1).max(256)).max(20),
      selectedCount: schema.integer().min(0),
      editingEntryId: schema.string().trim().min(1).max(256).optional(),
    }).optional(),
  }),
}));

export function createAdminAssistantBrowserToolReader(
  ctx: RequestContext,
  emit: AITestObserver,
  signal: AbortSignal,
): AIClientToolReader {
  const auth = ctx.state.auth;
  return async (kind, request, toolCallId) => {
    if (auth?.audience !== "admin" || signal.aborted) return { status: "unavailable" };
    const userInteraction = kind === "context" && request?.op === "execute" && request.action === "requestUserInteraction";
    const callId = crypto.randomUUID();
    const expires = Date.now() + (userInteraction ? userInteractionTimeoutMs : toolTimeoutMs);
    const database = await ctx.app.database().catch(() => undefined);
    if (!database) return { status: "unavailable" };
    const table = () => orm(database).table(adminAssistantToolCallTable.name);
    try {
      await database.batch([
        table().where("expires_at", "<=", new Date(Date.now() - toolReadGraceMs).toISOString()).delete().statement(),
        table().insert({
          id: callId, account_id: auth.accountId, session_id: auth.sessionId, kind,
          expires_at: new Date(expires).toISOString(),
        }).statement(),
      ]);
      if (signal.aborted || Date.now() >= expires) return { status: "unavailable" };
      const receipt = new AbortController();
      let received: string | undefined;
      localReceipts.set(callId, (result) => {
        received = result;
        receipt.abort();
      });
      const waiting = AbortSignal.any([signal, receipt.signal]);
      const interval = userInteraction ? userInteractionPollMs : toolPollMs;
      emit({ type: "client-tool", name: kind, callId, ...(toolCallId ? { toolCallId } : {}), ...(request ? { request, expiresAt: expires } : {}) });
      while (!signal.aborted) {
        const remaining = expires - Date.now();
        if (remaining > 0) await waitForBrowser(waiting, Math.min(interval, remaining));
        if (signal.aborted) break;
        if (received) return JSON.parse(received) as JsonValue;
        const finalRead = Date.now() >= expires;
        const row = await table().where("id", callId).select("result_json").first<{ result_json: string | null }>();
        const result = received ?? row?.result_json;
        if (result && !signal.aborted) return JSON.parse(result) as JsonValue;
        if (!row || finalRead) break;
      }
      return { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    } finally {
      localReceipts.delete(callId);
      await table().where("id", callId).delete().run().catch(() => {});
    }
  };
}

export async function submitAdminAssistantBrowserTool(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (auth?.audience !== "admin") ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  const { callId, kind, status, page, selection, scope, context, actions, outcome, output } = ctx.parse(validator.result, ctx.body ?? {}, "body");
  if ((status === "ok" && (!page || (kind === "selection" && !selection))) ||
      (status === "unavailable" && page) ||
      (selection && (kind !== "selection" || status !== "ok" || page?.pageId !== "cms-modules-entries" ||
        !page.moduleId || selection.selectedCount < selection.entryIds.length))) {
    ctx.fail(400, "assistant_tool_result_invalid", "Invalid browser tool result");
  }
  const result = JSON.stringify({
    status, page: page ?? null,
    ...(kind === "selection" ? { selection: selection ?? null } : {}),
    ...(kind === "context" ? { scope, context, actions, outcome, output } : {}),
  });
  if (result.length > 32_768 ||
      (outcome && status !== "ok") ||
      (kind !== "context" && (scope || context || actions || outcome || output !== undefined ||
        status === "invalid_args" || status === "failed" || status === "awaiting_confirmation"))) {
    ctx.fail(400, "assistant_tool_result_invalid", "Invalid browser tool result");
  }
  const update = await orm(await ctx.app.database()).table(adminAssistantToolCallTable.name)
    .where("id", callId)
    .where("account_id", auth.accountId)
    .where("session_id", auth.sessionId)
    .where("kind", kind)
    .where("expires_at", ">", new Date().toISOString())
    .whereNull("result_json")
    .update({ result_json: result })
    .run();
  if (update.rowsWritten !== 1) ctx.fail(404, "assistant_tool_call_not_found", "Browser tool call is no longer available");
  localReceipts.get(callId)?.(result);
  return ctx.json({ accepted: true });
}

function waitForBrowser(signal: AbortSignal, delay: number) {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
  });
}
