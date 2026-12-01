import { readServiceStream, requestService } from "../http/function";

export type AIProtocol = "openai" | "anthropic" | "openai-compatible";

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

export type AICatalogAgent = Readonly<{
  key: string;
  instructions: string;
  provider: string;
  modelId: string;
  tools: readonly string[];
  allowedTools: readonly string[];
  maxSteps: number;
  output: "text" | "json";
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
  inputSchema: unknown;
  declaredBy: readonly string[];
  enabledOn: readonly string[];
  overridden: boolean;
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

export type AIAgentUpdate = {
  key: string;
  instructions: string;
  provider: string;
  modelId: string;
  tools: string[];
  maxSteps: number;
  enabled: boolean;
  temperature: number | null;
  maxOutputTokens: number | null;
};

export type AIProviderUpdate = {
  key: string;
  protocol: AIProtocol;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  clearApiKey: boolean;
};

export type AIToolUpdate = {
  key: string;
  description: string;
};

export type AIPromptTest = {
  key: string;
  input: string;
};

export type AITestStepCall = {
  toolCallId?: string;
  key: string;
  name: string;
  input: unknown;
  output: unknown;
};

export type AITestStep = {
  step: number;
  finishReason: string;
  text: string;
  calls: AITestStepCall[];
};

export type AITestEvent =
  | { type: "text"; text: string }
  | { type: "tool-start"; name: string; toolCallId?: string }
  | { type: "step"; step: AITestStep }
  | { type: "done"; output: string; incomplete?: boolean }
  | { type: "error"; message: string };

export type AssistantMessage = Readonly<{ role: "user" | "assistant"; content: string }>;

export type AssistantJson = string | number | boolean | null | readonly AssistantJson[] | AssistantJsonObject;
export type AssistantJsonObject = { readonly [key: string]: AssistantJson };

export type AssistantSelection = Readonly<{
  entryIds: readonly string[];
  selectedCount: number;
  editingEntryId?: string;
}>;

export type AssistantChatInput = Readonly<{
  messages: readonly AssistantMessage[];
  liveBrowserTools?: boolean;
  retry?: Readonly<{
    pageActions: readonly Readonly<{
      action: string;
      interfaceOnly?: true;
      browserStatus?: AssistantRecordedActionStatus;
      serviceStatus?: AssistantRecordedActionStatus;
    }>[];
    omittedPageActionCount?: number;
  }>;
  selection?: AssistantSelection;
  pageContext?: AssistantJsonObject;
  page?: Readonly<{
    pageId: string;
    feature: string;
    guideSlug: string;
    view?: string;
    moduleId?: string;
    siteId?: string;
    locale?: string;
  }>;
}>;

export type AssistantGuideIssue = "origin_unconfigured" | "guide_404" | "guide_http_error" | "invalid_document" | "guide_request_failed";

export type AssistantReferenceEvent = Readonly<{
  type: "reference";
  index: boolean;
  currentGuide?: boolean;
  indexIssue?: AssistantGuideIssue;
  currentGuideIssue?: AssistantGuideIssue;
}>;

export type AssistantPageToolRequest =
  | { op: "read" }
  | { op: "execute"; scope: string; action: string; args: AssistantJsonObject };

export type AssistantPageAction = Readonly<{
  title?: string;
  description: string;
  inputSchema: AssistantJsonObject;
  outputSchema?: AssistantJsonObject;
  effect?: "read" | "interface" | "draft" | "commit" | "unclassified";
  readOnly?: boolean;
}>;

export type AssistantBrowserToolRequest = Readonly<{
  type: "client-tool";
  name: "page" | "selection" | "context";
  callId: string;
  toolCallId?: string;
  request?: AssistantPageToolRequest;
  expiresAt?: number;
}>;

export type AssistantBrowserToolResult = Readonly<{
  callId: string;
  kind: AssistantBrowserToolRequest["name"];
  status: "ok" | "page_changed" | "unavailable" | "awaiting_confirmation" | "invalid_args" | "failed";
  page?: AssistantChatInput["page"];
  selection?: AssistantSelection;
  scope?: string;
  context?: AssistantJsonObject;
  actions?: Readonly<Record<string, AssistantPageAction>>;
  outcome?: "requested" | "applied_to_draft" | "unchanged";
  output?: AssistantJson;
}>;

export type AssistantToolDescriptor = Readonly<{
  name: string;
  description: string;
  inputSchema: AssistantJsonObject;
}>;

export type AssistantDirectToolResult =
  | { kind: "browser"; request: AssistantPageToolRequest }
  | { kind: "result"; result: AssistantJson };

export type AssistantDirectToolCall = { name: string; args: AssistantJsonObject };
export type AssistantDirectToolRequest = { op: "list" } | ({ op: "call" } & AssistantDirectToolCall);
type AssistantBridgeRequest = {
  pageInstance: string;
  request: { op: "list" } | ({ op: "call"; guideSlug?: string } & AssistantDirectToolCall);
};

type AssistantRecordedActionStatus = "finished" | Exclude<AssistantBrowserToolResult["status"], "ok">;

export const aiApi = {
  verifyAssistantCurrentPassword: (currentPassword: string, signal: AbortSignal) =>
    requestService<{ verified: true }>("POST", "admin/admin-assistant/verify-password", { currentPassword }, { signal }),
  createAssistantToolChallenge: (input: AssistantBridgeRequest, signal: AbortSignal) =>
    requestService<{ challenge: string; expiresAt: string }>("POST", "admin/admin-assistant/challenge", input, { signal }),
  listAssistantTools: (input: AssistantBridgeRequest & { ticket: string }, signal: AbortSignal) =>
    requestService<{ tools: readonly AssistantToolDescriptor[] }>("POST", "admin/admin-assistant/tool", input, { signal }),
  callAssistantTool: (input: AssistantBridgeRequest & { ticket: string }, signal: AbortSignal) =>
    requestService<AssistantDirectToolResult>("POST", "admin/admin-assistant/tool", input, { signal }),
  streamAssistant: (input: AssistantChatInput, signal: AbortSignal, receive: (event: AITestEvent | AssistantBrowserToolRequest | AssistantReferenceEvent) => void) =>
    readServiceStream("admin/ai/assistant-chat", input, signal, receive, (event) => event.type === "done" || event.type === "error"),
  submitAssistantTool: (input: AssistantBrowserToolResult, signal: AbortSignal) =>
    requestService<{ accepted: true }>("POST", "admin/admin-assistant/tool-result", input, { signal }),
  streamTest: (action: "agent-test" | "tool-test" | "provider-prompt", input: AIPromptTest & { modelId: string; provider?: string }, signal: AbortSignal, receive: (event: AITestEvent) => void) =>
    readServiceStream(`admin/ai/${action}`, input, signal, receive),
  overview: () => requestService<AICatalog>("GET", "admin/ai/overview"),
  updateAgent: (input: AIAgentUpdate) => requestService<AICatalog>("PATCH", "admin/ai/agent-update", input),
  updateProvider: (input: AIProviderUpdate) => requestService<AICatalog>("PATCH", "admin/ai/provider-update", input),
  updateTool: (input: AIToolUpdate) => requestService<AICatalog>("PATCH", "admin/ai/tool-update", input),
  testAgent: (input: AIPromptTest & { modelId: string }) => requestService<{ output: string; steps: AITestStep[] }>("POST", "admin/ai/agent-test", input),
  testTool: (input: AIPromptTest & { provider: string; modelId: string }) => requestService<{ output: string; steps: AITestStep[] }>("POST", "admin/ai/tool-test", input),
  promptProvider: (input: AIPromptTest & { modelId: string }) => requestService<{ output: string }>("POST", "admin/ai/provider-prompt", input),
};
