import { stream, type StreamResult } from "./controller.ts";

export type NdjsonEvent =
  | Readonly<{ type: "delta"; delta: string }>
  | Readonly<{ type: "done" }>
  | Readonly<{ type: "error"; code: string; message: string }>;

const failedEvent = Object.freeze({
  type: "error",
  code: "ndjson_stream_failed",
  message: "NDJSON stream failed",
});

export function ndjson(events: AsyncIterable<NdjsonEvent>): StreamResult {
  let iterator: AsyncIterator<NdjsonEvent> | undefined;
  let sentDone = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        iterator ??= events[Symbol.asyncIterator]();
        const next = await iterator.next();
        if (!next.done) {
          const encoded = encodeNdjsonEvent(next.value);
          if (next.value.type === "done") sentDone = true;
          controller.enqueue(encoded);
          return;
        }
        finish(controller);
      } catch {
        finish(controller, true);
      }
    },
    async cancel(reason) {
      await iterator?.return?.(reason);
    },
  });
  return stream(body, "application/x-ndjson; charset=utf-8");

  function finish(controller: ReadableStreamDefaultController<Uint8Array>, failed = false) {
    if (failed) controller.enqueue(encodeNdjsonEvent(failedEvent));
    if (!sentDone) controller.enqueue(encodeNdjsonEvent({ type: "done" }));
    sentDone = true;
    controller.close();
  }
}

function encodeNdjsonEvent(event: NdjsonEvent) {
  if (event.type === "delta") {
    if (typeof event.delta !== "string") throw new TypeError("Invalid NDJSON delta");
    return line({ type: "delta", delta: event.delta });
  }
  if (event.type === "done") return line({ type: "done" });
  if (event.type === "error") {
    if (typeof event.code !== "string" || !/^[a-z][a-z0-9_]*$/.test(event.code))
      throw new TypeError("Invalid NDJSON error code");
    if (typeof event.message !== "string" || !event.message.trim())
      throw new TypeError("Invalid NDJSON error message");
    return line({ type: "error", code: event.code, message: event.message });
  }
  throw new TypeError("Invalid NDJSON event");
}

function line(value: NdjsonEvent) {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}
