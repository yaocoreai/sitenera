import { readMemoryQueueConcurrency } from "@platform/environment/read.ts";
import { backgroundTransportRetryDelayMs, clampBackgroundTransportDelaySeconds } from "@platform/queue/timing.ts";
import type { QueueConsumeOutcome, QueueRuntime } from "@platform/queue/transport.ts";
import type { QueueTransportDefinition } from "./configuration.ts";

export type MemoryQueueRuntime = QueueRuntime & Required<Pick<QueueRuntime, "startConsumers" | "close" | "sendBatch">> &
  Readonly<{
    deadLetters(queueKey: string): readonly unknown[];
    depth(): number;
    backpressureLimit(): number;
    flush(): Promise<void>;
  }>;

export type MemoryQueueOptions = Readonly<{
  concurrency?: number;
}>;

type PendingMessage = Readonly<{
  message: unknown;
  queueKey: string;
  attempts: number;
}>;

let activeMemoryQueues = 0;

export function activeMemoryQueueCount() {
  return activeMemoryQueues;
}

export { readMemoryQueueConcurrency };

export function createMemoryQueueRuntime(
  definitionsOrOptions: readonly QueueTransportDefinition[] | MemoryQueueOptions = [],
  maybeOptions: MemoryQueueOptions = {},
): MemoryQueueRuntime {
  const isArray = Array.isArray(definitionsOrOptions);
  const definitionsInput = isArray
    ? (definitionsOrOptions as readonly QueueTransportDefinition[])
    : [];
  const options = isArray
    ? maybeOptions
    : (definitionsOrOptions as MemoryQueueOptions);
  const concurrency = readMemoryQueueConcurrency(options.concurrency);
  const catchupWatermark = concurrency * 4;
  const definitions = new Map(
    definitionsInput.map((definition) => [definition.key, definition]),
  );
  const waiting: PendingMessage[] = [];
  const dead: unknown[][] = definitionsInput.map(() => []);
  const deadByKey = new Map(
    definitionsInput.flatMap((definition, index) =>
      definition.deadLetterQueue
        ? [[definition.deadLetterQueue, dead[index]!] as const]
        : [],
    ),
  );
  const retainDeadLetter = (
    sourceQueue: string,
    message: unknown,
    error: string,
  ) => {
    const key = definitions.get(sourceQueue)?.deadLetterQueue;
    const bucket = key ? deadByKey.get(key) : undefined;
    bucket?.push({ sourceQueue, message, error });
  };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const activeDirectKeys = new Set<string>();
  const flushWaiters = new Set<() => void>();
  const catchupWaiters = new Set<(ready: boolean) => void>();
  let consumer:
    | ((message: unknown, attempts: number) => Promise<QueueConsumeOutcome>)
    | undefined;
  let onError: (error: unknown) => void = () => undefined;
  let started = false;
  let closed = false;
  let activeDeliveries = 0;

  const availableCatchupSlots = () =>
    closed ? 0 : Math.max(0, catchupWatermark - waiting.length - activeDeliveries);

  const notifyCatchupCapacity = () => {
    if (!closed && availableCatchupSlots() === 0) return;
    for (const finish of catchupWaiters) finish(!closed);
  };

  const notifyIdle = () => {
    if (waiting.length === 0 && activeDeliveries === 0) {
      for (const resolve of flushWaiters) resolve();
      flushWaiters.clear();
    }
  };

  const releaseDirectKey = (pending: PendingMessage) => {
    const key = directDedupeKey(pending.queueKey, pending.message);
    if (key) activeDirectKeys.delete(key);
  };

  const deliver = async (pending: PendingMessage) => {
    if (closed) {
      notifyIdle();
      return;
    }
    if (!consumer) {
      waiting.push(pending);
      return;
    }
    activeDeliveries += 1;
    try {
      const outcome = await consumer(pending.message, pending.attempts);
      if (outcome.status === "dead-letter") {
        retainDeadLetter(
          pending.queueKey,
          pending.message,
          "Permanent background failure",
        );
        releaseDirectKey(pending);
        return;
      }
      if (outcome.status !== "retry") {
        releaseDirectKey(pending);
        return;
      }
      const definition = definitions.get(pending.queueKey);
      if (definition && pending.attempts < definition.maxDeliveryAttempts) {
        schedule(
          { ...pending, attempts: pending.attempts + 1 },
          retryDelay(outcome.retryAt),
        );
        return;
      }
      retainDeadLetter(
        pending.queueKey,
        pending.message,
        "Transport delivery attempts exhausted",
      );
      releaseDirectKey(pending);
    } catch (error) {
      onError(error);
      const definition = definitions.get(pending.queueKey);
      if (definition && pending.attempts < definition.maxDeliveryAttempts) {
        schedule({ ...pending, attempts: pending.attempts + 1 }, 1_000);
      } else {
        retainDeadLetter(
          pending.queueKey,
          pending.message,
          error instanceof Error ? error.message : String(error),
        );
        releaseDirectKey(pending);
      }
    } finally {
      activeDeliveries -= 1;
      pump();
      notifyCatchupCapacity();
      notifyIdle();
    }
  };

  const pump = () => {
    if (closed || !consumer) return;
    while (activeDeliveries < concurrency && waiting.length > 0 && !closed) {
      const next = waiting.shift();
      if (!next) break;
      void deliver(next);
    }
  };

  const schedule = (pending: PendingMessage, delayMs: number) => {
    if (closed) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (closed) return;
      waiting.push(pending);
      pump();
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    timers.add(timer);
  };

  const configuredQueueKey = (key = "default") => {
    if (!definitions.has(key)) throw new Error(`Memory Queue is not configured: ${key}`);
    return key;
  };

  const enqueuePending = (
    message: unknown,
    options: Readonly<{ queueKey?: string; delaySeconds?: number }> = {},
  ) => {
    if (closed) throw new Error("Memory Queue runtime is closed");
    const queueKey = configuredQueueKey(options.queueKey);
    const delayMs =
      clampBackgroundTransportDelaySeconds(options.delaySeconds ?? 0) * 1_000;
    const dedupeKey = directDedupeKey(queueKey, message);
    if (dedupeKey) {
      if (activeDirectKeys.has(dedupeKey)) return;
      activeDirectKeys.add(dedupeKey);
    }
    const pending: PendingMessage = { message, queueKey, attempts: 1 };
    if (delayMs > 0) {
      schedule(pending, delayMs);
    } else {
      waiting.push(pending);
      pump();
    }
  };

  const runtime: MemoryQueueRuntime = {
    async send(message, sendOptions = {}) {
      enqueuePending(message, sendOptions);
    },
    async sendBatch(messages) {
      if (closed) throw new Error("Memory Queue runtime is closed");
      for (const message of messages) configuredQueueKey(message.queueKey);
      for (const message of messages) {
        enqueuePending(message.body, message);
      }
    },
    async startConsumers(nextConsumer, nextOnError = () => undefined) {
      if (started) throw new Error("Memory Queue consumers already started");
      if (closed) throw new Error("Memory Queue runtime is closed");
      started = true;
      consumer = nextConsumer;
      onError = nextOnError;
      try {
        pump();
      } catch (error) {
        started = false;
        consumer = undefined;
        throw error;
      }
    },
    deadLetters(queueKey) {
      return [...(deadByKey.get(queueKey) ?? [])];
    },
    depth() {
      return waiting.length + activeDeliveries;
    },
    backpressureLimit() {
      return catchupWatermark;
    },
    availableCatchupSlots,
    async waitForCatchupCapacity(deadlineMs, signal) {
      const remaining = deadlineMs - Date.now();
      if (closed || signal?.aborted || !Number.isFinite(remaining) || remaining <= 0) return false;
      if (availableCatchupSlots() > 0) return true;
      if (!consumer) return false;
      return new Promise<boolean>((resolve) => {
        const abort = () => finish(false);
        const finish = (ready: boolean) => {
          catchupWaiters.delete(finish);
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          resolve(ready && Date.now() < deadlineMs);
        };
        const timer = setTimeout(abort, remaining);
        catchupWaiters.add(finish);
        signal?.addEventListener("abort", abort, { once: true });
      });
    },
    async flush() {
      if (closed || !consumer || (waiting.length === 0 && activeDeliveries === 0)) {
        return;
      }
      await new Promise<void>((resolve) => {
        flushWaiters.add(resolve);
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      notifyCatchupCapacity();
      activeMemoryQueues -= 1;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      waiting.length = 0;
      activeDirectKeys.clear();
      if (activeDeliveries === 0) {
        notifyIdle();
        return;
      }
      await new Promise<void>((resolve) => {
        flushWaiters.add(resolve);
      });
    },
  };
  activeMemoryQueues += 1;
  return runtime;
}

function directDedupeKey(queueKey: string, message: unknown): string | undefined {
  if (!message || typeof message !== "object") return undefined;
  const envelope = message as { delivery?: unknown; dedupeKey?: unknown; jobKey?: unknown };
  if (envelope.delivery !== "direct" || typeof envelope.dedupeKey !== "string" || !envelope.dedupeKey) {
    return undefined;
  }
  const jobKey = typeof envelope.jobKey === "string" && envelope.jobKey ? envelope.jobKey : "direct";
  return `direct:${queueKey}:${jobKey}:${envelope.dedupeKey}`;
}

function retryDelay(retryAt: string | undefined) {
  return backgroundTransportRetryDelayMs(retryAt);
}
