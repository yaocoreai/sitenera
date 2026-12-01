import { aiApi, type AssistantBrowserToolResult, type AssistantDirectToolCall, type AssistantDirectToolRequest, type AssistantJson, type AssistantToolDescriptor } from "../../../api/modules/ai.ts";
import type { PageAgentRegistration } from "../../../common/agent/runtime.ts";
import { createPageToolHandler, hasPageChanged, type PageLocation } from "./browser-tool-result.ts";

export type CMSAgent = Readonly<{
  version: 2;
  createChallenge(request: AssistantDirectToolRequest): Promise<{ challenge: string; expiresAt: string }>;
  listTools(ticket: string): Promise<readonly AssistantToolDescriptor[]>;
  callTool(input: AssistantDirectToolCall & { ticket: string }, requestSignal?: AbortSignal): Promise<AssistantJson |
    (Omit<AssistantBrowserToolResult, "callId" | "kind" | "page"> & { page: PageLocation["page"] | null })>;
}>;

declare global {
  interface Window {
    CMSAgent?: CMSAgent;
  }
}

const browserToolTimeoutMs = 5_000;

export function mountWindowAgent(
  getLocation: () => PageLocation,
  getRegistration: () => PageAgentRegistration | null,
  acquireMutation: () => (() => void) | undefined,
  subscribeToPanels: (listener: () => void) => () => void,
) {
  const lifetime = new AbortController();
  const bridge = createWindowAgent(getLocation, getRegistration, lifetime.signal, acquireMutation, subscribeToPanels);
  window.CMSAgent = bridge;
  return () => {
    lifetime.abort();
    if (window.CMSAgent === bridge) delete window.CMSAgent;
  };
}

export function createWindowAgent(
  getLocation: () => PageLocation,
  getRegistration: () => PageAgentRegistration | null,
  signal: AbortSignal,
  acquireMutation: () => (() => void) | undefined,
  subscribeToPanels?: (listener: () => void) => () => void,
): CMSAgent {
  let location: PageLocation | undefined;
  let handler: ReturnType<typeof createPageToolHandler> | undefined;
  let grantPage: { location: PageLocation; id: string } | undefined;
  function begin(request: AssistantDirectToolRequest) {
    signal.throwIfAborted();
    const started = getLocation();
    started.signal.throwIfAborted();
    if (!grantPage || hasPageChanged(grantPage.location, started)) {
      grantPage = { location: started, id: crypto.randomUUID() };
    }
    return {
      started,
      signal: AbortSignal.any([signal, started.signal]),
      input: {
        pageInstance: grantPage.id,
        request: request?.op === "call" ? { ...request, guideSlug: started.page?.guideSlug } : request,
      },
    };
  }
  function pageChanged() {
    const page = getLocation().page;
    return { status: "page_changed" as const, page: page ? { ...page } : null };
  }
  return Object.freeze({
    version: 2 as const,
    async createChallenge(request) {
      const invocation = begin(request);
      const challenge = await aiApi.createAssistantToolChallenge(invocation.input, invocation.signal);
      invocation.signal.throwIfAborted();
      return challenge;
    },
    async listTools(ticket) {
      const invocation = begin({ op: "list" });
      const { tools } = await aiApi.listAssistantTools({ ...invocation.input, ticket }, invocation.signal);
      invocation.signal.throwIfAborted();
      return tools;
    },
    async callTool({ name, args, ticket }, requestSignal) {
      requestSignal?.throwIfAborted();
      const invocation = begin({ op: "call", name, args });
      const { started } = invocation;
      const callSignal = requestSignal ? AbortSignal.any([requestSignal, invocation.signal]) : invocation.signal;
      const result = await aiApi.callAssistantTool({ ...invocation.input, ticket }, callSignal);
      requestSignal?.throwIfAborted();
      signal.throwIfAborted();
      const current = getLocation();
      if (hasPageChanged(started, current)) return pageChanged();
      if (result.kind === "result") return result.result;
      if (!handler || !location || (result.request.op === "read" && hasPageChanged(location, current))) {
        location = current;
        handler = createPageToolHandler(current, getLocation, getRegistration, signal, true, undefined, acquireMutation, subscribeToPanels);
      }
      const { callId, kind, ...outcome } = await handler({
        type: "client-tool", name: "context", callId: crypto.randomUUID(),
        request: result.request, expiresAt: Date.now() + browserToolTimeoutMs,
      }, requestSignal);
      return JSON.parse(JSON.stringify({ ...outcome, page: outcome.page ?? null }));
    },
  });
}
