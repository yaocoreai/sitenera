import type { CmsAssetType } from "../../features/cms/public.ts";
import { requestService } from "../http/function";

export type ChatPart = Readonly<{ id: string }>;
export type ChatOption = Readonly<{ id: string; title: string; reply: readonly ChatPart[] }>;
export type ChatToolOption = Readonly<{ key: string; description: string }>;
export type ChatProviderOption = Readonly<{ key: string }>;
export type ChatSettings = Readonly<{
  greetings: readonly ChatPart[];
  options: readonly ChatOption[];
  formEmail?: Readonly<{ enabled: boolean; recipient: string; template?: Readonly<{ subject: string; text: string; html?: string }> }>;
  /** Library rows whose prompts are added to the agent instructions when a reply runs. */
  context: readonly ChatPart[];
  /** Resolved chat.support agent. Same config as AI settings. */
  instructions: string;
  provider: string;
  modelId: string;
  tools: readonly string[];
  enabled: boolean;
  maxSteps: number;
  providers: readonly ChatProviderOption[];
  availableTools: readonly ChatToolOption[];
}>;
export type ChatLibraryRow = Readonly<{
  id: string;
  remark: string;
  prompt: string;
  keywords: string;
  kind: "knowledge" | "message";
  type: string;
  content: unknown;
  updatedAt: string;
}>;
export type ChatPreviewOption = Readonly<{ label: string }>;
export type ChatPreviewReach =
  | Readonly<{ type: "link"; url: string; target: "_self" | "_blank"; detail: string; text?: string }>
  | Readonly<{ type: "method"; text: string }>;
export type ChatPreviewCard =
  | Readonly<{ id: string; type: "text"; text: string }>
  | Readonly<{ id: string; type: "image"; image: string; alt: string; url?: string }>
  | Readonly<{ id: string; type: "file"; image: string; alt: string; source: { kind: "url"; url: string }; label: string; assetType: CmsAssetType }>
  | Readonly<{ id: string; type: "link"; url: string; target: "_self" | "_blank"; assetId: string; alt: string; description: string }>
  | Readonly<{ id: string; type: "rich"; assetId: string; title: string; description: string; url: string; target: "_self" | "_blank"; alt: string }>
  | Readonly<{ id: string; type: "social"; kind: string; assetId: string; alt: string; title: string; description: string; reach: ChatPreviewReach }>
  | Readonly<{ id: string; type: "choice"; text: string; selection?: "multiple"; submit?: string; options: readonly ChatPreviewOption[]; selected?: string | readonly string[] }>
  | Readonly<{ id: string; type: "form"; text: string; submit?: string; fields: readonly { label: string; type: string; placeholder?: string; options: readonly ChatPreviewOption[] }[] }>;
export type ChatMark = "pending" | "useful" | "spam";
export type ChatConversationRow = Readonly<{
  id: string;
  locale: string;
  path: string;
  mark: ChatMark;
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
  questionCount?: number;
}>;
export type ChatConversationDetail = ChatConversationRow & Readonly<{
  moduleId: string | null;
  entryId: string | null;
  pageId: string | null;
  messages: ChatMessage[];
}>;
export type ChatMessage = Readonly<{
  id: string;
  turnId: string;
  seq: number;
  role: "user" | "assistant";
  kind: "text" | "card";
  text: string;
  card?: unknown;
  createdAt: string;
}>;
export type ChatSubmissionRow = Readonly<{
  id: string;
  conversationId: string;
  messageId: string;
  kind: "choice" | "form";
  payload: {
    kind: "choice" | "form";
    value?: string;
    label?: string;
    labels?: string[];
    fields?: { label: string; value: string }[];
  };
  pagePath?: string | null;
  locale?: string | null;
  mark: ChatMark;
  createdAt: string;
}>;

export type ChatActivityTotals = {
  opens: number;
  conversations: number;
  questions: number;
  cards: number;
  submissions: number;
  searches: number;
  emptySearches: number;
  failures: number;
};

export type ChatActivityRank = { key: string; label: string; count: number };

export type ChatActivityMarks = { pending: number; useful: number; spam: number };

export type ChatActivityReport = {
  from: string;
  to: string;
  timezone: string;
  sampled: boolean;
  unavailable: boolean;
  scope: "rollup" | "live" | "mixed";
  totals: ChatActivityTotals;
  series: (ChatActivityTotals & { day: string })[];
  pages: ChatActivityRank[];
  locales: ChatActivityRank[];
  cards: ChatActivityRank[];
  submissions: ChatActivityRank[];
  keywords: ChatActivityRank[];
  conversationMarks: ChatActivityMarks;
  submissionMarks: ChatActivityMarks;
};

export const chatApi = {
  settings: (siteId: string) => requestService<ChatSettings>("GET", "admin/chat/settings", { siteId }),
  activity: (input: Readonly<{ siteId: string; from: string; to: string }>) =>
    requestService<ChatActivityReport>("GET", "admin/chat/activity", input),
  updateSettings: (input: Readonly<{
    siteId: string;
    greetings?: ChatSettings["greetings"];
    options?: ChatSettings["options"];
    formEmail?: ChatSettings["formEmail"];
    context?: ChatSettings["context"];
    instructions?: string;
    provider?: string;
    modelId?: string;
    tools?: readonly string[];
    enabled?: boolean;
    maxSteps?: number;
  }>) => requestService<ChatSettings>("PATCH", "admin/chat/settings", input),
  messages: (input: Readonly<{ siteId: string; page: number; pageSize: number; keyword?: string; kind?: string; type?: string }>) =>
    requestService<{ items: ChatLibraryRow[]; total: number; page: number; pageSize: number }>("GET", "admin/chat/messages", input),
  resolveMessages: (input: Readonly<{ siteId?: string; ids: readonly string[]; kind?: "knowledge" | "message" }>) =>
    requestService<ChatLibraryRow[]>("POST", "admin/chat/messages-resolve", input),
  messagePreview: (siteId: string, id: string) =>
    requestService<{ card: ChatPreviewCard | null }>("GET", "admin/chat/message", { siteId, id }),
  saveMessage: (input: Readonly<{
    siteId: string;
    id?: string;
    remark?: string;
    prompt?: string;
    keywords: string;
    kind: "knowledge" | "message";
    type: string;
    content: unknown;
  }>) =>
    requestService<{ id: string }>("POST", "admin/chat/messages", input),
  deleteMessage: (input: Readonly<{ siteId: string; id: string }>) => requestService<{ deleted: boolean }>("DELETE", "admin/chat/messages", input),
  conversations: (input: Readonly<{
    siteId: string;
    page: number;
    pageSize: number;
    path?: string;
    locale?: string;
    keyword?: string;
    mark?: ChatMark;
  }>) => requestService<{ items: ChatConversationRow[]; total: number; page: number; pageSize: number; marks: ChatActivityMarks }>(
    "GET",
    "admin/chat/conversations",
    input,
  ),
  conversation: (siteId: string, conversationId: string) =>
    requestService<ChatConversationDetail>("GET", "admin/chat/conversation", { siteId, conversationId }),
  markConversation: (input: Readonly<{ siteId: string; id: string; mark: ChatMark }>) =>
    requestService<{ id: string; mark: ChatMark }>("PATCH", "admin/chat/conversation", input),
  deleteConversation: (input: Readonly<{ siteId: string; id: string }>) =>
    requestService<{ deleted: boolean }>("DELETE", "admin/chat/conversation", input),
  markSubmission: (input: Readonly<{ siteId: string; id: string; mark: ChatMark }>) =>
    requestService<{ id: string; mark: ChatMark }>("PATCH", "admin/chat/submissions", input),
  deleteSubmission: (input: Readonly<{ siteId: string; id: string }>) =>
    requestService<{ deleted: boolean }>("DELETE", "admin/chat/submissions", input),
  submissions: (input: Readonly<{
    siteId: string;
    page: number;
    pageSize: number;
    messageId?: string;
    kind?: string;
    keyword?: string;
    mark?: ChatMark;
  }>) => requestService<{ items: ChatSubmissionRow[]; total: number; page: number; pageSize: number; marks: ChatActivityMarks }>(
    "GET",
    "admin/chat/submissions",
    input,
  ),
};
