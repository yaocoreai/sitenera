import { chatApi, type ChatMark, type ChatSettings, type ChatSubmissionRow } from "@admin/api/modules/chat";
import type { AppDataToolbarAction } from "@admin/common/data/types";
import { t, msg } from "@admin/common/i18n";


export const chatMarks = ["pending", "useful", "spam"] as const;

export function chatMarkLabel(mark: string) {
  if (mark === "useful") return msg("Useful");
  if (mark === "spam") return msg("Spam");
  return msg("Pending");
}

export function chatMarkFilterOptions() {
  return [
    { label: msg("All marks"), value: "" },
    ...chatMarks.map((mark) => ({ label: chatMarkLabel(mark), value: mark })),
  ];
}

export function chatMarkActions(prefix: string, onMark: (mark: ChatMark) => void): AppDataToolbarAction[] {
  return chatMarks.map((mark) => ({
    key: `${prefix}-${mark}`,
    label: t("Mark {mark}", { mark: t(chatMarkLabel(mark)) }),
    onClick: () => onMark(mark),
  }));
}

export const CHAT_SETTINGS_MENU_NODE_KEY = "cms-chat-settings";
export const CHAT_ACTIVITY_MENU_NODE_KEY = "cms-chat-activity";
export const CHAT_MESSAGES_MENU_NODE_KEY = "cms-chat-messages";
export const CHAT_CONVERSATIONS_MENU_NODE_KEY = "cms-chat-conversations";
export const CHAT_SUBMISSIONS_MENU_NODE_KEY = "cms-chat-submissions";

export const chatMessageTypes = ["text", "image", "file", "link", "rich", "social", "choice", "form"] as const;
export type ChatMessageType = (typeof chatMessageTypes)[number];
export const chatLibraryKinds = ["knowledge", "message"] as const;
export type ChatLibraryKind = (typeof chatLibraryKinds)[number];
export const chatKnowledgeTypes = ["corpus"] as const;
export type ChatKnowledgeType = (typeof chatKnowledgeTypes)[number];
export const chatLibraryTypes = [...chatMessageTypes, ...chatKnowledgeTypes] as const;
export type ChatLibraryType = (typeof chatLibraryTypes)[number];

export function chatMessageTypeLabel(type: string) {
  if (type === "rich") return msg("Rich");
  if (type === "corpus") return "Corpus";
  return type ? type.charAt(0).toUpperCase() + type.slice(1) : type;
}

export function chatLibraryKindLabel(kind: string) {
  if (kind === "knowledge") return "Corpus";
  if (kind === "message") return "Message";
  return kind;
}

export function chatMessageTypeOptions() {
  return chatMessageTypes.map((type) => ({ label: chatMessageTypeLabel(type), value: type }));
}

export function chatLibraryKindOptions() {
  return chatLibraryKinds.map((kind) => ({ label: chatLibraryKindLabel(kind), value: kind }));
}

export function chatKnowledgeTypeOptions() {
  return chatKnowledgeTypes.map((type) => ({ label: chatMessageTypeLabel(type), value: type }));
}

export function chatLibraryTypeOptions() {
  return chatLibraryTypes.map((type) => ({ label: chatMessageTypeLabel(type), value: type }));
}
export const chatSubmissionKinds = ["choice", "form"] as const;

export function chatSubmissionChoices(payload: ChatSubmissionRow["payload"]) {
  if (payload.labels?.length) return payload.labels;
  const choice = payload.label || payload.value;
  return choice ? [choice] : [];
}

export const chatSocialKinds = ["line", "facebook", "instagram", "webchat", "whatsapp"] as const;
export const chatFormFieldTypes = ["text", "textarea", "select"] as const;

export function chatFormFieldTypeLabel(type: (typeof chatFormFieldTypes)[number] | string) {
  if (type === "text") return msg("Text");
  if (type === "textarea") return msg("Textarea");
  if (type === "select") return msg("Select");
  return type;
}

export function chatSettingsQueryKey(siteId: string | undefined) {
  return ["chat", "settings", siteId] as const;
}

/** PATCH only the fields in this call. Greetings and options merge onto chat.site. Agent fields write ai.agent.chat.support. */
export async function saveChatSettingsPatch(
  siteId: string,
  patch: Readonly<Partial<Pick<ChatSettings, "greetings" | "options" | "formEmail" | "context" | "instructions" | "provider" | "modelId" | "tools" | "maxSteps" | "enabled">>>,
) {
  return chatApi.updateSettings({ siteId, ...patch });
}

export const chatPageSizeOptions = [10, 20, 50, 100] as const;

export function chatMessagesQueryKey(
  siteId: string | undefined,
  query?: Readonly<{ keyword: string; kind: string; type: string; page: number; pageSize: number }>,
) {
  return query
    ? ["chat", "messages", siteId, query.keyword, query.kind, query.type, query.page, query.pageSize] as const
    : ["chat", "messages", siteId] as const;
}

export function chatMessagePreviewQueryKey(siteId: string | undefined, id: string, updatedAt: string) {
  return ["chat", "message-preview", siteId, id, updatedAt] as const;
}

export function chatConversationsQueryKey(
  siteId: string | undefined,
  query: Readonly<{ path: string; locale: string; keyword: string; mark: string; page: number; pageSize: number }>,
) {
  return ["chat", "conversations", siteId, query.path, query.locale, query.keyword, query.mark, query.page, query.pageSize] as const;
}

export function chatConversationQueryKey(siteId: string | undefined, conversationId: string | undefined) {
  return ["chat", "conversation", siteId, conversationId] as const;
}

export function chatSubmissionsQueryKey(
  siteId: string | undefined,
  query?: Readonly<{ messageId: string; kind: string; keyword: string; mark: string; page: number; pageSize: number }>,
) {
  return query
    ? ["chat", "submissions", siteId, query.messageId, query.kind, query.keyword, query.mark, query.page, query.pageSize] as const
    : ["chat", "submissions", siteId] as const;
}

export function toErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}

/** Matches service normalizeKeywords: at least one letter or number token. */
export function hasChatKeywords(value: string) {
  return value
    .split(/[^\p{L}\p{N}]+/u)
    .some((token) => /^[\p{L}\p{N}]{1,40}$/u.test(token));
}
