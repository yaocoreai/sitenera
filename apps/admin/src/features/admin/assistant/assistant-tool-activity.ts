import type { AITestStep, AssistantBrowserToolResult, AssistantChatInput, AssistantGuideIssue } from "@admin/api/modules/ai";
import { operationOutcomes, type OperationOutcome } from "../../../common/agent/operations.ts";
import type { PageActionEffect } from "../../../common/agent/runtime.ts";

type ToolStatus = "running" | "finished" | Exclude<AssistantBrowserToolResult["status"], "ok">;
export const assistantGuideIssues = ["origin_unconfigured", "guide_404", "guide_http_error", "invalid_document", "guide_request_failed"] as const satisfies readonly AssistantGuideIssue[];

export type AssistantToolActivity = Readonly<{
  name: string;
  status: ToolStatus;
  browserStatus?: Exclude<ToolStatus, "running">;
  deliveryPending?: true;
  deliveryUnconfirmed?: true;
  browserTool?: true;
  browserCallId?: string;
  toolCallId?: string;
  action?: string;
  pageEffect?: PageActionEffect;
  guideIssue?: AssistantGuideIssue;
  operationOutcome?: OperationOutcome;
  draftApplied?: true;
  modelStarted?: boolean;
  stepFinished?: boolean;
}>;

export function startAssistantTool(
  tools: readonly AssistantToolActivity[],
  name: string,
  browserCallId?: string,
  toolCallId?: string,
  action?: string,
) {
  const next = [...tools];
  const index = next.findIndex((tool) => tool.name === name && (toolCallId
    ? tool.toolCallId === toolCallId
    : !tool.toolCallId && !tool.stepFinished && (browserCallId ? tool.modelStarted && !tool.browserCallId : !tool.modelStarted)));
  const activity = index === -1 ? { name, status: "running" as const, toolCallId } : next[index]!;
  next[index === -1 ? next.length : index] = browserCallId
    ? { ...activity, browserTool: true as const, browserCallId, action }
    : { ...activity, modelStarted: true };
  return next;
}

export function recordAssistantActionStart(tools: readonly AssistantToolActivity[], callId: string, pageEffect: PageActionEffect) {
  return tools.map((tool) => tool.browserCallId === callId ? { ...tool, pageEffect } : tool);
}

export function readToolOperationOutcome(output: unknown) {
  if (!output || typeof output !== "object" || !("operationId" in output) || !("outcome" in output)) return undefined;
  return operationOutcomes.find((outcome) => outcome === output.outcome);
}

export function finishAssistantBrowserTool(
  tools: readonly AssistantToolActivity[],
  callId: string,
  status: AssistantBrowserToolResult["status"],
  output?: unknown,
  delivery: "pending" | "accepted" | "unconfirmed" = "accepted",
) {
  const operationOutcome = readToolOperationOutcome(output);
  const data = operationOutcome && (output as { data?: unknown }).data;
  const draftApplied = data && typeof data === "object" && "applied" in data && data.applied === true;
  const browserStatus = status === "ok" ? "finished" as const : status;
  return tools.map<AssistantToolActivity>((tool) => tool.browserCallId === callId
    ? {
        ...tool, browserStatus,
        status: tool.stepFinished || delivery === "pending" ? tool.status : delivery === "accepted" ? browserStatus : "unavailable",
        deliveryPending: delivery === "pending" && (!tool.stepFinished || tool.status === "unavailable") ? true : undefined,
        deliveryUnconfirmed: delivery === "unconfirmed" && (!tool.stepFinished || tool.status === "unavailable") ? true : undefined,
        ...(operationOutcome ? { operationOutcome } : {}),
        ...(draftApplied ? { draftApplied: true } : {}),
      }
    : tool);
}

export function finalizeAssistantTools(tools: readonly AssistantToolActivity[]) {
  return tools.map<AssistantToolActivity>((tool) => {
    if (!tool.deliveryPending) return tool;
    const { deliveryPending, ...result } = tool;
    return { ...result, status: "unavailable", deliveryUnconfirmed: true };
  });
}

export function assistantRetryDetails(tools: readonly AssistantToolActivity[]): NonNullable<AssistantChatInput["retry"]> {
  const recorded = tools.flatMap(({ action, browserStatus, status, stepFinished, pageEffect }) => action && pageEffect !== "read" ? [{
    action,
    ...(pageEffect === "interface" ? { interfaceOnly: true as const } : {}),
    ...(browserStatus ? { browserStatus } : {}),
    ...(stepFinished && status !== "running" ? { serviceStatus: status } : {}),
  }] : []);
  const pageActions = recorded.slice(-16);
  const omittedPageActionCount = recorded.length - pageActions.length;
  return { pageActions, ...(omittedPageActionCount ? { omittedPageActionCount } : {}) };
}

export function finishAssistantStep(tools: readonly AssistantToolActivity[], step: AITestStep) {
  const next = [...tools];
  for (const { name, input, output, toolCallId } of step.calls) {
    const status = output && typeof output === "object" && "status" in output ? output.status : undefined;
    const guideReason = name === "admin_assistant_guide" && status === "unavailable" &&
      output && typeof output === "object" && "reason" in output ? output.reason : undefined;
    const guideIssue = assistantGuideIssues.find((reason) => reason === guideReason);
    const action = name === "admin_assistant_context" && input && typeof input === "object" &&
      "op" in input && input.op === "execute" && "action" in input && typeof input.action === "string" ? input.action : undefined;
    const index = next.findIndex((tool) => tool.name === name &&
      (toolCallId ? tool.toolCallId === toolCallId : !tool.toolCallId && !tool.stepFinished));
    const previous = index === -1 ? { name, toolCallId } : next[index]!;
    next[index === -1 ? next.length : index] = {
      ...previous,
      ...(action ? { action } : {}),
      ...(guideIssue ? { guideIssue } : {}),
      status: status === "unavailable" || status === "page_changed" || status === "awaiting_confirmation" ||
        status === "invalid_args" || status === "failed" ? status : output == null ? "unavailable" : "finished",
      ...(output && status !== "unavailable" ? { deliveryPending: undefined, deliveryUnconfirmed: undefined } : {}),
      stepFinished: true,
    };
  }
  return next;
}
