import { readRedisQueueConcurrency, readTrimmedString, requireQueueRedisUrl } from "@platform/environment/read.ts";
import { detailText, errorText, log } from "@platform/log/index.ts";
import { readAppName, redisFeatureKey } from "@platform/redis/key.ts";
import { BACKGROUND_LEASE_MS, backgroundTransportRetryDelayMs, clampBackgroundTransportDelaySeconds } from "@platform/queue/timing.ts";
import { QueueBatchSendError, type QueueRuntime } from "@platform/queue/transport.ts";
import type { QueueTransportDefinition } from "./configuration.ts";

type QueueEnvelope = Readonly<{
  id?: string;
  kind?: string;
  delivery?: string;
  jobKey?: string;
  jobId?: string;
  deliveryId?: string;
  dedupeKey?: string;
}>;

export async function openQueue(
  environment: Readonly<Record<string, unknown>>,
  definitionsInput: readonly QueueTransportDefinition[],
): Promise<QueueRuntime> {
  const redisUrl = requireQueueRedisUrl(environment);
  const bullmqSpecifier = "bullmq";
  const ioredisSpecifier = "ioredis";
  const [{ DelayedError, Queue, Worker }, ioredisModule] = await Promise.all([
    import(/* @vite-ignore */ bullmqSpecifier) as Promise<typeof import("bullmq")>,
    import(/* @vite-ignore */ ioredisSpecifier) as Promise<typeof import("ioredis")>,
  ]);
  const connection = parseRedisConnection(redisUrl);
  const Redis = ioredisModule.default;
  const sharedProducerConnection = new Redis({
    ...connection,
    enableAutoPipelining: true,
    lazyConnect: true,
  });
  sharedProducerConnection.on("error", () => undefined);
  const prefix = queueRedisPrefix(environment);
  const redisScope = { prefix, database: connection.db ?? 0 };
  const concurrency = readRedisQueueConcurrency(environment);
  const definitions = new Map(definitionsInput.map((definition) => [definition.key, definition]));
  const queueNames = new Set(
    definitionsInput.flatMap((definition) => [
      definition.key,
      ...(definition.deadLetterQueue ? [definition.deadLetterQueue] : []),
    ]),
  );
  const queues = new Map<string, InstanceType<typeof Queue>>();
  try {
    for (const key of queueNames) {
      queues.set(
        key,
        new Queue(key, {
          connection: sharedProducerConnection as never,
          prefix,
        }),
      );
    }
  } catch (error) {
    await Promise.all([...queues.values()].map((queue) => queue.close().catch(() => undefined)));
    sharedProducerConnection.disconnect();
    throw error;
  }
  log.info({
    module: "queue",
    feature: "redis-configured",
    message: detailText({ ...redisScope, queues: [...definitions.keys()] }),
  });
  const workers: { close(): Promise<unknown>; waitUntilReady(): Promise<unknown> }[] = [];
  const pendingDeadLetters = new Set<Promise<void>>();
  let started = false;
  let closed = false;

  const resolveTransportJobId = (envelope: QueueEnvelope) => {
    if (envelope.id) return sanitizeBullMqJobId(envelope.id);
    if (envelope.delivery === "persistent" && envelope.jobId) {
      return sanitizeBullMqJobId(`job:${envelope.jobId}:${crypto.randomUUID()}`);
    }
    if (envelope.delivery === "persistent" && envelope.deliveryId) {
      return sanitizeBullMqJobId(`event:${envelope.deliveryId}:${crypto.randomUUID()}`);
    }
    if (envelope.delivery === "direct" && envelope.dedupeKey) {
      return sanitizeBullMqJobId(
        `direct:${envelope.jobKey ?? "direct"}:${envelope.dedupeKey}`,
      );
    }
    return undefined;
  };

  const buildJobOptions = (
    definition: QueueTransportDefinition,
    envelope: QueueEnvelope,
    delaySeconds?: number,
  ) => {
    const transportJobId = resolveTransportJobId(envelope);
    return {
      ...(transportJobId ? { jobId: transportJobId } : {}),
      ...(delaySeconds
        ? { delay: clampBackgroundTransportDelaySeconds(delaySeconds) * 1_000 }
        : {}),
      attempts: definition.maxDeliveryAttempts,
      backoff: { type: "fixed" as const, delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: !definition.deadLetterQueue,
    };
  };

  const runtime: QueueRuntime = {
    send: async (message, options = {}) => {
      if (closed) throw new Error("Redis Queue runtime is closed");
      const key = options.queueKey ?? "default";
      const definition = definitions.get(key);
      const queue = queues.get(key);
      if (!definition || !queue) throw new Error(`Redis Queue is not configured: ${key}`);
      const envelope = message as QueueEnvelope;
      await queue.add(
        envelope.kind ?? "message",
        message,
        buildJobOptions(definition, envelope, options.delaySeconds),
      );
    },
    sendBatch: async (messages) => {
      if (closed) throw new Error("Redis Queue runtime is closed");
      if (!messages.length) return;
      const grouped = new Map<string, (typeof messages)[number][]>();
      for (const entry of messages) {
        const key = entry.queueKey ?? "default";
        if (!definitions.has(key) || !queues.has(key)) {
          throw new Error(`Redis Queue is not configured: ${key}`);
        }
        const list = grouped.get(key) ?? [];
        list.push(entry);
        grouped.set(key, list);
      }
      const results = await Promise.all(
        [...grouped.entries()].map(async ([key, entries]) => {
          const definition = definitions.get(key)!;
          const queue = queues.get(key)!;
          try {
            await queue.addBulk(
              entries.map((entry) => {
                const envelope = entry.body as QueueEnvelope;
                return {
                  name: envelope.kind ?? "message",
                  data: entry.body,
                  opts: buildJobOptions(definition, envelope, entry.delaySeconds),
                };
              }),
            );
            return undefined;
          } catch (error) {
            return { entries, error };
          }
        }),
      );
      const failures = results.filter((result) => result !== undefined);
      if (failures.length) {
        throw new QueueBatchSendError(failures.flatMap(({ entries }) => entries), failures[0].error);
      }
    },
    startConsumers: async (consumer, onError = () => undefined) => {
      if (started) throw new Error("Redis Queue consumers already started");
      if (closed) throw new Error("Redis Queue runtime is closed");
      const configuredKeys = readTrimmedString(environment.QUEUE_REDIS_CONSUMER_KEYS, "QUEUE_REDIS_CONSUMER_KEYS");
      const consumerDefinitions = configuredKeys
        ? [...new Set(configuredKeys.split(",").map((key) => key.trim()))].map((key) => {
          const definition = definitions.get(key);
          if (!definition) throw new Error(`Unknown Redis consumer queue: ${key}`);
          return definition;
        })
        : definitionsInput;
      started = true;
      try {
        for (const definition of consumerDefinitions) {
          const deadLetter = definition.deadLetterQueue ? queues.get(definition.deadLetterQueue) : undefined;
          const forwardDeadLetter = deadLetter && (async (job: RedisQueueJob, error: Error) => {
            try {
              await deadLetter.add(
                "dead-letter",
                { sourceQueue: definition.key, message: job.data, error: error.message },
                { jobId: sanitizeBullMqJobId(`dlq:${job.id}:${job.timestamp}`), removeOnComplete: false },
              );
            } catch (cause) {
              const details = detailText({
                sourceQueue: definition.key,
                deadLetterQueue: definition.deadLetterQueue,
                jobId: job.id ?? null,
              });
              throw new Error(`Redis dead-letter write failed ${details} ${errorText(cause)}`, { cause });
            }
          });
          const worker = new Worker(
            definition.key,
            async (job: RedisQueueJob, token?: string) => {
              if (forwardDeadLetter) job.opts.removeOnFail = false;
              const outcome = await consumer(job.data, job.attemptsStarted);
              if (outcome.status === "retry") {
                if (!token) throw new Error("Background execution requested transport retry");
                const delayMs = Math.max(backgroundTransportRetryDelayMs(outcome.retryAt), 1);
                await job.moveToDelayed(Date.now() + delayMs, token);
                throw new DelayedError();
              }
              if (outcome.status === "dead-letter" && forwardDeadLetter) {
                try {
                  await forwardDeadLetter(job, permanentQueueFailure());
                } catch (error) {
                  onError(error);
                  throw permanentQueueFailure();
                }
              }
            },
            {
              connection: { ...connection, maxRetriesPerRequest: null },
              prefix,
              concurrency,
              lockDuration: BACKGROUND_LEASE_MS,
            },
          );
          worker.on("error", onError);
          worker.on("failed", (job, error) => {
            if (!isPermanentQueueFailure(error)) onError(error);
            if (!job || !forwardDeadLetter || !shouldMoveRedisFailureToDeadLetter(job, error)) return;
            const pending = forwardDeadLetter(job, error)
              .then(() => job.remove())
              .catch(onError)
              .finally(() => pendingDeadLetters.delete(pending));
            pendingDeadLetters.add(pending);
          });
          workers.push(worker as (typeof workers)[number]);
        }
        await Promise.all(workers.map((worker) => worker.waitUntilReady()));
        log.info({
          module: "queue",
          feature: "redis-consumers-ready",
          message: detailText({ ...redisScope, queues: consumerDefinitions.map(({ key }) => key), concurrency }),
        });
      } catch (error) {
        started = false;
        await Promise.allSettled(workers.map((worker) => worker.close()));
        workers.length = 0;
        throw error;
      }
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await Promise.allSettled(workers.map((worker) => worker.close()));
      await Promise.allSettled(pendingDeadLetters);
      await Promise.allSettled([...queues.values()].map((queue) => queue.close()));
      sharedProducerConnection.disconnect();
    },
  };
  return runtime;
}

type RedisQueueJob = {
  id?: string;
  timestamp: number;
  data: unknown;
  attemptsStarted: number;
  attemptsMade: number;
  opts: { attempts?: number; removeOnFail?: boolean | number | object };
  moveToDelayed(timestamp: number, token: string): Promise<void>;
  remove(): Promise<void>;
};

export { readRedisQueueConcurrency };

export function permanentQueueFailure(): Error {
  const error = new Error("Permanent background failure");
  error.name = "UnrecoverableError";
  return error;
}

export function isPermanentQueueFailure(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "name" in error && error.name === "UnrecoverableError");
}

export function shouldMoveRedisFailureToDeadLetter(
  job: Readonly<{ attemptsMade: number; opts: Readonly<{ attempts?: number }> }>,
  error: unknown,
): boolean {
  if (isPermanentQueueFailure(error)) return true;
  return job.attemptsMade >= (job.opts.attempts ?? 1);
}

export function sanitizeBullMqJobId(raw: string): string {
  const escaped = raw
    .replaceAll("%", "%25")
    .replaceAll(":", "%3A")
    .replace(/^id_/, "id%5F");
  if (`${Number.parseInt(escaped, 10)}` === escaped) {
    return `id_${escaped}`;
  }
  return escaped;
}

export function queueRedisPrefix(environment: Readonly<Record<string, unknown>>): string {
  const prefixed = redisFeatureKey(readAppName(environment), "queue", "");
  return prefixed.endsWith(":") ? prefixed.slice(0, -1) : prefixed;
}

function parseRedisConnection(value: string) {
  const url = new URL(value);
  if (!["redis:", "rediss:"].includes(url.protocol) || !url.hostname) {
    throw new Error("QUEUE_REDIS_URL must be a redis:// or rediss:// URL");
  }
  const database = url.pathname.replace(/^\//, "");
  const db = database ? Number(database) : undefined;
  if (database && (!/^\d+$/.test(database) || !Number.isSafeInteger(db))) {
    throw new Error("QUEUE_REDIS_URL database must be a non-negative integer");
  }
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(db === undefined ? {} : { db }),
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: 1,
  };
}
