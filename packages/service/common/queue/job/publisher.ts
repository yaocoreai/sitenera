import type { QueueProducer } from "@platform/queue/transport.ts";
import type { AppContext } from "../../app/context.ts";
import type { BackgroundPersistenceDependencies } from "../dependencies.ts";
import type { JobPublisher } from "../model/contracts.ts";
import { findLongestNamespace, namespaceBelongsTo } from "../namespace.ts";
import { registeredBackgroundCatalog } from "../registration.ts";
import { defineBackgroundDefinitionRegistry } from "../definition-registry.ts";
import { memoizeAsync } from "../lazy.ts";
import { sendQueueBatch } from "../persistence.ts";
import { openBackgroundTransport } from "../transport-runtime.ts";
import { dispatchPersistentJob, wakePersistedJob } from "./dispatch.ts";
import { enqueueJob, enqueueJobBatch, preparePersistentJob, preparePersistentJobCancellation, type JobCatalog } from "./enqueue.ts";

export function createJobPublisher(catalog: JobCatalog, dependencies: BackgroundPersistenceDependencies): JobPublisher {
  return Object.freeze({
    prepare: (input: Parameters<JobPublisher["prepare"]>[0]) => preparePersistentJob({ ...input, dependencies, catalog }),
    prepareCancel: (input: Parameters<JobPublisher["prepareCancel"]>[0]) => preparePersistentJobCancellation({ ...input, dependencies }),
    enqueue: (input: Parameters<JobPublisher["enqueue"]>[0]) => enqueueJob({ ...input, dependencies, catalog }),
    enqueueBatch: (inputs: readonly Parameters<NonNullable<JobPublisher["enqueueBatch"]>>[0][number][]) =>
      enqueueJobBatch(inputs.map(input => ({ ...input, dependencies, catalog }))),
    dispatch: (plan: Parameters<JobPublisher["dispatch"]>[0]) => dispatchPersistentJob({ plan, dependencies }),
    wake: (input: Parameters<JobPublisher["wake"]>[0]) => wakePersistedJob({ ...input, dependencies }),
  });
}

export function openJobPublisher(app: Pick<AppContext, "platform" | "database">): JobPublisher {
  const { modules, queues } = registeredBackgroundCatalog();
  const owners = new Map(modules.map(module => [module.key, module]));
  const jobs = new Map(modules.map(module => [module.key, memoizeAsync(async () => {
    const contribution = await module.load();
    const definitions = (contribution.jobs ?? []).map(({ definition }) => definition);
    for (const { key } of definitions) {
      if (!namespaceBelongsTo(key, module.key) || findLongestNamespace(key, owners) !== module) {
        throw new TypeError(`Job definition is outside its registered namespace: ${key}`);
      }
    }
    return defineBackgroundDefinitionRegistry(definitions, "Job");
  })]));
  const catalog: JobCatalog = {
    queues,
    async resolveJob(key) {
      const owner = findLongestNamespace(key, owners);
      return owner && (await jobs.get(owner.key)!()).get(key);
    },
  };
  const transport: QueueProducer = {
    send: async (...args) =>
      (await openBackgroundTransport(app)).send(...args),
    sendBatch: async (messages) =>
      sendQueueBatch(await openBackgroundTransport(app), messages, false),
  };
  return createJobPublisher(catalog, {
    getDatabase: () => app.database(),
    getQueueTransport: () => transport,
    dispatchQueueKeys: [...queues.keys()],
  });
}
