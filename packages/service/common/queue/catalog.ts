import type {
  EventDefinition,
  EventSubscriberDefinition,
} from "../event/service.ts";
import type { JobDefinition } from "./job/definition.ts";
import {
  createRuntimeManifest,
  type BackgroundRuntimeManifestEntry,
} from "./manifest.ts";
import type { QueueRegistry } from "./model/registry.ts";
import type { ScheduleDefinition } from "../schedule/service.ts";
import {
  backgroundIdentityKey,
  type BackgroundHandlerIdentity,
} from "./handler.ts";
import type { BackgroundHandlerLoader } from "./module.ts";
import type { BackgroundDefinitions } from "./definitions.ts";

export type BackgroundCatalog = Readonly<{
  queues: QueueRegistry;
  manifest: readonly BackgroundRuntimeManifestEntry[];
  resolveJob(key: string): Promise<JobDefinition | undefined>;
  resolveEvent(key: string): Promise<EventDefinition | undefined>;
  resolveSubscriber(
    key: string,
  ): Promise<EventSubscriberDefinition | undefined>;
  resolveSchedule(key: string): Promise<ScheduleDefinition | undefined>;
  subscribersForEvent(
    key: string,
    version: number,
  ): Promise<readonly EventSubscriberDefinition[]>;
  resolveHandler(
    identity: BackgroundHandlerIdentity,
  ): Promise<BackgroundHandlerLoader<any, any> | undefined>;
}>;

export function createStaticBackgroundCatalog(
  definitions: BackgroundDefinitions,
): BackgroundCatalog {
  const manifest = createRuntimeManifest(definitions);
  return Object.freeze({
    queues: definitions.queues,
    manifest: Object.freeze(manifest),
    resolveJob: async (key) => definitions.jobs.get(key),
    resolveEvent: async (key) => definitions.events.get(key),
    resolveSubscriber: async (key) => definitions.subscribers.get(key),
    resolveSchedule: async (key) => definitions.schedules.get(key),
    subscribersForEvent: async (key, version) =>
      Object.freeze(
        [...definitions.subscribers.values()].filter(
          (value) => value.event.key === key && value.event.version === version,
        ),
      ),
    resolveHandler: async (identity) =>
      definitions.handlers.get(backgroundIdentityKey(identity)),
  });
}
