import { callRemoteJson, packCapabilityCall } from "@platform/remote/client.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { QueueBatchSendError, type QueueBatchMessage, type QueueRuntime } from "@platform/queue/transport.ts";

export function openRemoteQueue(
  environment: Readonly<Record<string, unknown>>,
): QueueRuntime {
  return {
    async send(
      message: unknown,
      options?: Readonly<{ queueKey?: string; delaySeconds?: number }>,
    ): Promise<void> {
      await callRemoteJson(
        environment,
        packCapabilityCall("queue", "send", options ? [message, options] : [message]),
      );
    },
    async sendBatch(messages: readonly QueueBatchMessage[]): Promise<void> {
      if (messages.length === 0) return;
      try {
        await callRemoteJson(environment, packCapabilityCall("queue", "sendBatch", [messages]));
      } catch (error) {
        if (!(error instanceof ServiceFailure) || error.code !== "queue_batch_unconfirmed") throw error;
        const indexes = (error.details as { indexes?: unknown } | undefined)?.indexes;
        if (!Array.isArray(indexes) || indexes.length === 0 ||
            indexes.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= messages.length)) {
          throw error;
        }
        const pending = new Set(indexes);
        throw new QueueBatchSendError(messages.filter((_, index) => pending.has(index)), error);
      }
    },
    async close(): Promise<void> {},
  };
}
