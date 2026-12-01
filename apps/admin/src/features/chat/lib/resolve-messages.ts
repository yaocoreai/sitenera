import type { QueryClient } from "@tanstack/react-query";

import { chatApi, type ChatLibraryRow } from "@admin/api/modules/chat";
import { resolveCached } from "@admin/common/query/resolve-cached";

export function chatMessageResolveScope(kind?: "knowledge" | "message") {
  return ["chat-message", kind ?? "library"] as const;
}

export function loadChatMessages(siteId: string, kind?: "knowledge" | "message") {
  return (ids: readonly string[]) => chatApi.resolveMessages({
    siteId,
    ids,
    ...(kind ? { kind } : {}),
  });
}

export function resolveChatMessages(
  client: QueryClient,
  siteId: string,
  ids: readonly string[],
  kind?: "knowledge" | "message",
) {
  return resolveCached<ChatLibraryRow>(client, {
    scope: chatMessageResolveScope(kind),
    ids,
    load: loadChatMessages(siteId, kind),
    idOf: (row) => row.id,
  });
}
