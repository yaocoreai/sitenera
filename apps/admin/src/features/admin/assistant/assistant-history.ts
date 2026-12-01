import type { AssistantMessage } from "@admin/api/modules/ai";
import type { StoredConversationMessage } from "./assistant-conversation-storage.ts";

export const assistantMessageLimit = 12_000;
const historyTurns = 8;

function historyReply({ content, incomplete, interrupted }: StoredConversationMessage) {
  if (interrupted) return "The previous reply was interrupted after a page action started. Verify the page action outcome before requesting it again.";
  if (incomplete) return "The previous assistant reply was cut off before completion.";
  const text = content.trim();
  if (text.length <= assistantMessageLimit) return text;
  const suffix = "\n\n[Earlier assistant reply shortened for chat history.]";
  return text.slice(0, assistantMessageLimit - suffix.length).trimEnd() + suffix;
}

export function prepareAssistantHistory(messages: readonly StoredConversationMessage[]): AssistantMessage[] {
  const history: AssistantMessage[] = [];
  for (let index = messages.length - 2; index >= 0 && history.length < historyTurns * 2; index -= 2) {
    const question = messages[index]!;
    const answer = messages[index + 1]!;
    if (question.role !== "user" || answer.role !== "assistant" || question.turnId !== answer.turnId) continue;
    const prompt = question.content.trim().slice(0, assistantMessageLimit);
    const reply = historyReply(answer);
    if (!prompt || !reply) continue;
    history.unshift({ role: "user", content: prompt }, { role: "assistant", content: reply });
  }
  return history;
}
