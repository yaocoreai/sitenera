import { clampBackgroundTransportDelaySeconds } from "@platform/queue/timing.ts";
import { QueueBatchSendError, type QueueBatchMessage, type QueueRuntime } from "@platform/queue/transport.ts";
import type { QueueTransportDefinition } from "./configuration.ts";
import { isWorkersPlatformLimitError } from "./workers-limit.ts";

type WorkersQueueEntry = Readonly<{ body: unknown; delaySeconds?: number }>;

type WorkersQueue = Readonly<{
  send(message: unknown, options?: Readonly<{ delaySeconds?: number }>): Promise<void>;
  sendBatch?(messages: readonly WorkersQueueEntry[]): Promise<void>;
}>;

const workersBatchMessageLimit = 100;
const workersBatchByteBudget = 250_000;
const workersMessageMetadataBudget = 256;
const utf8 = new TextEncoder();

export function openQueue(
  environment: Readonly<Record<string, unknown>>,
  definitions: readonly QueueTransportDefinition[],
): QueueRuntime {
  const queues = new Map<string, WorkersQueue>();
  const bindingNames = new Set([
    "QUEUE_DLQ",
    ...definitions.map(({ key }) => queueDeadLetterBindingName(key)),
  ]);
  for (const definition of definitions) {
    const name = queueBindingName(definition.key);
    if (bindingNames.has(name))
      throw new Error(`Duplicate Workers Queue binding name: ${name}`);
    bindingNames.add(name);
    const binding = environment[name] ??
      (definition.key === "default" ? environment.QUEUE : undefined);
    if (isQueue(binding)) queues.set(definition.key, binding);
  }
  if (!bindingNames.has(queueBindingName("default")) && isQueue(environment.QUEUE))
    queues.set("default", environment.QUEUE);
  if (queues.size === 0)
    throw new Error("QUEUE binding is not configured");
  return {
    send: async (message, options = {}) => {
      const key = options.queueKey ?? "default";
      const queue = queues.get(key);
      if (!queue) throw missingQueueBinding(key);
      await queue.send(
        message,
        options.delaySeconds === undefined
          ? undefined
          : { delaySeconds: clampBackgroundTransportDelaySeconds(options.delaySeconds) },
      );
    },
    sendBatch: async (messages) => {
      const grouped = new Map<string, (typeof messages)[number][]>();
      for (const message of messages) {
        const key = message.queueKey ?? "default";
        const entries = grouped.get(key) ?? [];
        entries.push(message);
        grouped.set(key, entries);
      }
      const results = await Promise.all(
        [...grouped.entries()].map(async ([key, entries]) => {
          const queue = queues.get(key);
          if (!queue) return { pending: entries, error: missingQueueBinding(key), missingBinding: true };
          return sendWorkersBatches(queue, entries);
        }),
      );
      const failures = results.filter((result) => result !== undefined);
      const cause = failures.find(({ error }) => isWorkersPlatformLimitError(error))
        ?? failures.find((failure) => !("missingBinding" in failure))
        ?? failures[0];
      if (cause) {
        throw new QueueBatchSendError(failures.flatMap(({ pending }) => pending), cause.error);
      }
    },
  };
}

function missingQueueBinding(key: string) {
  return new Error(`Workers Queue binding is not configured: ${queueBindingName(key)}`);
}

async function sendWorkersBatches(queue: WorkersQueue, entries: readonly QueueBatchMessage[]) {
  const messages = entries.map(({ body, delaySeconds }) => ({
    body,
    ...(delaySeconds === undefined
      ? {}
      : { delaySeconds: clampBackgroundTransportDelaySeconds(delaySeconds) }),
  }));
  let confirmed = 0;
  try {
    if (!queue.sendBatch) {
      for (const { body, delaySeconds } of messages) {
        await queue.send(body, delaySeconds === undefined ? undefined : { delaySeconds });
        confirmed += 1;
      }
      return;
    }

    let batch: WorkersQueueEntry[] = [];
    let bytes = 0;
    for (const message of messages) {
      const size = utf8.encode(JSON.stringify(message.body)).byteLength + workersMessageMetadataBudget;
      if (batch.length > 0 &&
          (batch.length >= workersBatchMessageLimit || bytes + size > workersBatchByteBudget)) {
        await queue.sendBatch(batch);
        confirmed += batch.length;
        batch = [];
        bytes = 0;
      }
      batch.push(message);
      bytes += size;
    }
    if (batch.length) await queue.sendBatch(batch);
  } catch (error) {
    return { pending: entries.slice(confirmed), error };
  }
}

export function queueBindingName(queueKey: string): string {
  return `QUEUE_${queueKey.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

export function queueDeadLetterBindingName(queueKey: string): string {
  return `${queueBindingName(queueKey)}_DLQ`;
}

function isQueue(value: unknown): value is WorkersQueue {
  return Boolean(value && typeof value === "object" && "send" in value && typeof value.send === "function");
}
