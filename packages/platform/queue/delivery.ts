import { backgroundTransportRetryDelayMs } from "@platform/queue/timing.ts";
import { queueDeadLetterBindingName } from "./workers.ts";
import type { QueueConsumeOutcome } from "@platform/queue/transport.ts";

export type WorkersQueueMessage = Readonly<{
  body: unknown;
  attempts?: number;
  ack(): void;
  retry(options?: Readonly<{ delaySeconds?: number }>): void;
}>;

type QueueProducer = Readonly<{
  send(message: unknown): Promise<void>;
}>;

export async function settleWorkersQueueMessage(
  input: Readonly<{
    message: WorkersQueueMessage;
    body: unknown;
    outcome: QueueConsumeOutcome;
    bindings: Readonly<Record<string, unknown>>;
  }>,
): Promise<void> {
  if (input.outcome.status === "retry") {
    input.message.retry(retryOptions(input.outcome.retryAt));
    return;
  }
  if (input.outcome.status === "dead-letter") {
    await deadLetter(input.bindings, input.body, input.outcome.queueKey);
  }
  input.message.ack();
}

async function deadLetter(
  bindings: Readonly<Record<string, unknown>>,
  message: unknown,
  sourceQueue: string,
) {
  const queue = bindings[queueDeadLetterBindingName(sourceQueue)] ?? bindings.QUEUE_DLQ;
  if (!isQueueProducer(queue))
    throw new Error(`Workers dead-letter queue binding is not configured for ${sourceQueue}`);
  await queue.send({
    sourceQueue,
    message,
    error: "Permanent background failure",
  });
}

function retryOptions(retryAt: string | undefined) {
  if (!retryAt) return undefined;
  const delayMs = backgroundTransportRetryDelayMs(retryAt);
  if (delayMs <= 0) return undefined;
  return { delaySeconds: delayMs / 1_000 };
}

function isQueueProducer(value: unknown): value is QueueProducer {
  return Boolean(value && typeof value === "object" && "send" in value && typeof value.send === "function");
}
