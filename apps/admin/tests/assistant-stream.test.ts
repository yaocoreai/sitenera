import assert from "node:assert/strict";
import test from "node:test";

import { aiApi } from "../src/api/modules/ai.ts";

test("assistant uses the terminal event even when the stream and its cancellation remain open", { timeout: 3_000 }, async (context) => {
  const encoder = new TextEncoder();
  const cancelled = Promise.withResolvers<void>();
  const cleanup = Promise.withResolvers<void>();
  context.after(() => cleanup.resolve());

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"type":"text","text":"Partial"}\n{"type":"do'));
      controller.enqueue(encoder.encode('ne","output":"Complete"}\n'));
    },
    cancel() {
      cancelled.resolve();
      return cleanup.promise;
    },
  });
  context.mock.method(globalThis, "fetch", async () => new Response(body, {
    headers: { "content-type": "application/x-ndjson" },
  }));

  const events: unknown[] = [];
  await aiApi.streamAssistant({ messages: [{ role: "user", content: "Question" }] }, new AbortController().signal, (event) => {
    events.push(event);
  });
  await cancelled.promise;
  assert.deepEqual(events, [{ type: "text", text: "Partial" }, { type: "done", output: "Complete" }]);
});
