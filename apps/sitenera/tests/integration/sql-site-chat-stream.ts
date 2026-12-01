import type { AIStreamEvent } from "@service/common/ai/contracts.ts";

export function fakeStream(messageId: string, seen?: { input?: { agent?: string; instructions?: string; tools?: readonly string[]; messages?: readonly { role: string; content: string }[] } }) {
  const marker = `[[${JSON.stringify({ id: messageId })}]]`;
  return {
    async *stream(input?: { agent?: string; instructions?: string; tools?: readonly string[]; messages?: readonly { role: string; content: string }[] }): AsyncIterable<AIStreamEvent> {
      if (seen) seen.input = input;
      yield { type: "reasoning", text: "hidden" };
      yield { type: "tool-start", key: "chat.knowledge.query" };
      yield {
        type: "tool-end",
        key: "chat.knowledge.query",
        output: { messages: [{ id: messageId, type: "link" }] },
      };
      yield { type: "text", text: `Hello ${marker} there` };
      yield { type: "done", text: `Hello ${marker} there`, finishReason: "stop" };
    },
  };
}
