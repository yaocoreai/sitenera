import {
  readHostMemoryQueueConcurrency,
  readQueueRedisUrl,
  readStandaloneQueueRequiresRedis,
} from "@platform/environment/read.ts";
import { isRemoteProxyEnabled } from "@platform/remote/env.ts";
import type { ServiceDeployment } from "@platform/runtime/deployment.ts";
import type { QueueRuntime } from "@platform/queue/transport.ts";
import type { QueueTransportDefinition } from "./configuration.ts";
import { isNodeProcessStopping } from "@platform/database/process-lifetime.ts";

const memoryQueueKey = Symbol.for("sitenera.standalone-memory-queue");
const localQueueOwner = Symbol();
const processQueues = globalThis as typeof globalThis & {
  [memoryQueueKey]?: {
    owner: symbol;
    runtime?: Promise<import("./memory.ts").MemoryQueueRuntime>;
  };
};

export function claimStandaloneMemoryQueue() {
  processQueues[memoryQueueKey] = { owner: localQueueOwner };
}

type QueueDefinition = Readonly<{
  key: string;
  revision?: number;
  transport: Readonly<{
    maxDeliveryAttempts: number;
    deadLetter?: boolean;
  }>;
}>;

export async function openQueue(
  deployment: ServiceDeployment,
  environment: Readonly<Record<string, unknown>>,
  definitions: readonly QueueDefinition[],
): Promise<QueueRuntime> {
  if (isRemoteProxyEnabled(environment)) {
    const { openRemoteQueue } = await import("./remote.ts");
    return openRemoteQueue(environment);
  }
  const configured = transportDefinitions(definitions);
  if (deployment === "workers") {
    const { openQueue: openWorkersQueue } = await import("./workers.ts");
    return openWorkersQueue(environment, configured);
  }
  if (deployment === "container" || readQueueRedisUrl(environment)) {
    const { openQueue: openRedisQueue } = await import("./redis.ts");
    return openRedisQueue(environment, configured);
  }
  if (readStandaloneQueueRequiresRedis(environment)) {
    throw new Error(
      "QUEUE_REDIS_URL is required when SERVICE_ROLE=web or QUEUE_CONSUMER_ENABLED=false disables in-process queue consumers in standalone deployment",
    );
  }
  const create = async () => {
    const { createMemoryQueueRuntime } = await import("./memory.ts");
    return createMemoryQueueRuntime(configured, {
      concurrency: readHostMemoryQueueConcurrency(environment),
    });
  };
  const shared = processQueues[memoryQueueKey];
  if (!shared) return create();
  const openShared = () => {
    if (isNodeProcessStopping()) throw new Error("Memory Queue runtime is closed");
    return shared.runtime ??= create().catch((error) => {
      delete shared.runtime;
      throw error;
    });
  };
  if (shared.owner !== localQueueOwner) {
    return {
      send: async (...args) => (await openShared()).send(...args),
      sendBatch: async (messages) => (await openShared()).sendBatch(messages),
    };
  }
  const opening = openShared();
  const queue = await opening;
  return {
    ...queue,
    async close() {
      if (shared.runtime === opening) delete shared.runtime;
      await queue.close?.();
    },
  };
}

function transportDefinitions(
  definitions: readonly QueueDefinition[],
): readonly QueueTransportDefinition[] {
  const keys = new Set(definitions.map(({ key }) => key));
  return definitions.map((definition) => ({
    key: definition.key,
    maxDeliveryAttempts: definition.transport.maxDeliveryAttempts,
    ...(definition.transport.deadLetter
      ? { deadLetterQueue: deadLetterQueueKey(definition.key, keys) }
      : {}),
  }));
}

function deadLetterQueueKey(key: string, queueKeys: ReadonlySet<string>) {
  const deadLetterKey = `${key}-dlq`;
  if (queueKeys.has(deadLetterKey))
    throw new Error(`Queue ${deadLetterKey} conflicts with the dead-letter queue for ${key}`);
  return deadLetterKey;
}
