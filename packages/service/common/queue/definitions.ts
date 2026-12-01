import {
  defineEvents,
  defineEventSubscribers,
  type EventRegistry,
  type SubscriberRegistry,
} from "../event/service.ts";
import { defineJobs, type JobRegistry } from "./job/registry.ts";
import type { QueueRegistry } from "./model/registry.ts";
import type { ScheduleRegistry } from "../schedule/service.ts";
import { defineSchedules } from "../schedule/service.ts";
import {
  backgroundIdentityKey,
  type BackgroundHandlerIdentity,
} from "./handler.ts";
import type {
  BackgroundHandlerLoader,
  JobModule,
  ScheduleModule,
  SubscriberModule,
} from "./module.ts";
import {
  loadBackgroundContributions,
  type BackgroundModule,
} from "./contribution.ts";

export type BackgroundDefinitions = Readonly<{
  queues: QueueRegistry;
  jobs: JobRegistry;
  events: EventRegistry;
  subscribers: SubscriberRegistry;
  schedules: ScheduleRegistry;
  handlers: ReadonlyMap<string, BackgroundHandlerLoader<any, any>>;
}>;

export function defineBackground(
  input: Readonly<{
    queues: QueueRegistry;
    jobs: readonly JobModule<any>[];
    events: EventRegistry;
    subscribers: readonly SubscriberModule<any>[];
    schedules: readonly ScheduleModule[];
  }>,
): BackgroundDefinitions {
  const jobs = defineJobs(input.jobs.map(({ definition }) => definition));
  const subscribers = defineEventSubscribers(
    input.subscribers.map(({ definition }) => definition),
  );
  const schedules = defineSchedules(
    input.schedules.map(({ definition }) => definition),
  );
  const handlers = new Map<string, BackgroundHandlerLoader<any, any>>();
  for (const [kind, modules] of [
    ["job", input.jobs],
    ["subscriber", input.subscribers],
    ["schedule", input.schedules],
  ] as const) {
    for (const module of modules) {
      const identity = backgroundIdentityKey({
        kind,
        key: module.definition.key,
      } as BackgroundHandlerIdentity);
      if (handlers.has(identity))
        throw new Error(`Duplicate Background Handler: ${identity}`);
      handlers.set(identity, module.loadHandler);
    }
  }
  const defaultQueue = input.queues.get("default");
  if (!defaultQueue)
    throw new Error("Background requires a default Queue");
  for (const job of jobs.values()) {
    const queue = input.queues.get(job.defaultQueueKey);
    if (!queue)
      throw new Error(
        `Unknown default Queue ${job.defaultQueueKey} for Job ${job.key}`,
      );
    if (
      job.delivery === "direct" &&
      job.maxAttempts > queue.transport.maxDeliveryAttempts
    )
      throw new Error(
        `Direct Job ${job.key} maxAttempts exceeds Queue ${queue.key} transport attempts`,
      );
    if (job.delivery === "direct" && queue.transport.deadLetter !== true)
      throw new Error(
        `Direct Job ${job.key} requires a dead-letter Queue`,
      );
    if (job.delivery === "direct" && job.replaySafety === "manual")
      throw new Error(
        `Manual-replay Job ${job.key} requires persistent delivery`,
      );
  }
  for (const subscriber of subscribers.values()) {
    const event = input.events.get(subscriber.event.key);
    if (!event || event !== subscriber.event)
      throw new Error(
        `Unknown Event ${subscriber.event.key}@${subscriber.event.version} for Subscriber ${subscriber.key}`,
      );
    const queueKey = subscriber.queueKey ?? "default";
    const queue = input.queues.get(queueKey);
    if (!queue)
      throw new Error(
        `Unknown Queue ${queueKey} for Subscriber ${subscriber.key}`,
      );
    if (event.delivery !== "direct") continue;
    if (subscriber.replaySafety === "manual")
      throw new Error(
        `Manual-replay Subscriber ${subscriber.key} requires persistent delivery`,
      );
    if (subscriber.maxAttempts > queue.transport.maxDeliveryAttempts)
      throw new Error(
        `Direct Subscriber ${subscriber.key} maxAttempts exceeds Queue ${queue.key} transport attempts`,
      );
    if (queue.transport.deadLetter !== true)
      throw new Error(
        `Direct Subscriber ${subscriber.key} requires a dead-letter Queue`,
      );
  }
  if (subscribers.size) {
    if (!defaultQueue)
      throw new Error("Event Subscribers require a default Queue");
  }
  return Object.freeze({
    queues: input.queues,
    jobs,
    events: input.events,
    subscribers,
    schedules,
    handlers,
  });
}

export async function loadBackgroundDefinitions(input: Readonly<{
  queues: QueueRegistry;
  modules: readonly BackgroundModule[];
  verifyHandlers?: boolean;
}>): Promise<BackgroundDefinitions> {
  const loaded = await loadBackgroundContributions(input.modules, {
    verifyHandlers: input.verifyHandlers,
  });
  return defineBackground({
    queues: input.queues,
    jobs: loaded.flatMap(({ contribution }) => contribution.jobs ?? []),
    events: defineEvents(
      loaded.flatMap(({ contribution }) => contribution.events ?? []),
    ),
    subscribers: loaded.flatMap(
      ({ contribution }) => contribution.subscribers ?? [],
    ),
    schedules: loaded.flatMap(
      ({ contribution }) => contribution.schedules ?? [],
    ),
  });
}
