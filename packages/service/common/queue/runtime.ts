import { detailText, log } from "@platform/log/index.ts";
import type { BackgroundCapabilitySource } from "./access.ts";
import { createBackgroundDispatcher } from "./dispatcher.ts";
import type { BackgroundCatalog } from "./catalog.ts";
import type { Database } from "@platform/capability/contracts.ts";
import {
  parseBackgroundTransportEnvelope,
  type BackgroundTransportEnvelope,
  type EventDeliveryEnvelope,
  type QueueConsumeOutcome,
  type QueueDeliveryContext,
  type QueueRuntime,
} from "@platform/queue/transport.ts";
import type { Queue } from "./model/contracts.ts";
import type { Event } from "../event/contracts.ts";
import type { Schedule, ScheduleRunAcceptance } from "../schedule/contracts.ts";
import type { BackgroundPersistenceDependencies } from "./dependencies.ts";
import { runBackgroundCycle, runPersistedSchedule } from "../schedule/service.ts";
import { consumeEventDelivery, publishEvent } from "../event/service.ts";
import { batchPersistentJobReads, consumeJob } from "./job/consume.ts";
import { createJobPublisher } from "./job/publisher.ts";
import { backgroundReplaySafety } from "./error.ts";

export type BackgroundRuntime = Readonly<{
  queue: Queue;
  event: Event;
  schedule: Schedule;
  transport: QueueRuntime;
  consume(
    rawEnvelope: unknown,
    delivery: QueueDeliveryContext,
  ): Promise<QueueConsumeOutcome>;
  createBatchConsumer(): BackgroundRuntime["consume"];
  startConsumers(options?: Readonly<{
    signal?: AbortSignal;
    onError?: (error: unknown) => void;
  }>): Promise<void>;
  close(): Promise<void>;
}>;

export type BackgroundRuntimeHost = Readonly<{
  database: Database | (() => Promise<Database>);
  transport: QueueRuntime;
  catalog: BackgroundCatalog;
  capabilities: BackgroundCapabilitySource;
}>;

export function createBackgroundRuntime(host: BackgroundRuntimeHost): BackgroundRuntime {
  const catalog = host.catalog;
  const database = host.database;
  const backgroundDependencies: BackgroundPersistenceDependencies = {
    getDatabase: typeof database === "function" ? database : () => database,
    getQueueTransport: () => host.transport,
    dispatchQueueKeys: [...catalog.queues.keys()],
  };
  const dispatcher = createBackgroundDispatcher({
    capabilities: host.capabilities,
    resolveHandler: (identity) => catalog.resolveHandler(identity),
    log: (entry) => {
      const failed = entry.status === "failed";
      log[failed ? "error" : "info"]({
        module: "queue",
        feature: "execute",
        message: detailText({
          identity: entry.identity,
          executionId: entry.executionId,
          ...(entry.requestId === undefined ? {} : { requestId: entry.requestId }),
          ...(entry.attempt === undefined ? {} : { attempt: entry.attempt }),
          durationMs: entry.durationMs,
        }),
        error: entry.error,
      });
    },
  });
  const queue: Queue = Object.freeze({
    describe: () => ({
      queues: [...catalog.queues.values()],
      jobs: catalog.manifest
        .filter((entry) => entry.kind === "job")
        .map((entry) => ({
          key: entry.key,
          revision: entry.revision,
          delivery: entry.definition.delivery === "direct"
            ? "direct" as const
            : "persistent" as const,
          defaultQueueKey: String(entry.definition.defaultQueueKey),
          payloadVersion: Number(entry.definition.payloadVersion),
          maxAttempts: Number(entry.definition.maxAttempts),
          replaySafety: backgroundReplaySafety(
            entry.definition.replaySafety,
            entry.key,
          ),
        })),
    }),
    ...createJobPublisher(catalog, backgroundDependencies),
    consume: (
      envelope: Extract<BackgroundTransportEnvelope, { kind: "job" }>,
      delivery: QueueDeliveryContext,
    ) =>
      consumeJob({
        dependencies: backgroundDependencies,
        catalog,
        dispatcher,
        envelope,
        delivery,
      }),
  });
  const event: Event = Object.freeze({
    describe: () => ({
      events: catalog.manifest
        .filter((entry) => entry.kind === "event")
        .map((entry) => ({ key: entry.key, version: entry.revision })),
      subscribers: catalog.manifest
        .filter((entry) => entry.kind === "subscriber")
        .map((entry) => ({
          key: entry.key,
          revision: entry.revision,
          event: {
            key: String(entry.definition.eventKey),
            version: Number(entry.definition.eventVersion),
          },
          maxAttempts: Number(entry.definition.maxAttempts),
          replaySafety: backgroundReplaySafety(
            entry.definition.replaySafety,
            entry.key,
          ),
        })),
    }),
    publish: (input: Parameters<Event["publish"]>[0]) =>
      publishEvent({ ...input, dependencies: backgroundDependencies, catalog, dispatcher }),
    consumeDelivery: (
      envelope: EventDeliveryEnvelope,
      delivery: QueueDeliveryContext,
    ) =>
      consumeEventDelivery({
        dependencies: backgroundDependencies,
        catalog,
        dispatcher,
        envelope,
        delivery,
      }),
  });
  const schedule: Schedule = Object.freeze({
    describe: () => ({
      schedules: catalog.manifest
        .filter((entry) => entry.kind === "schedule")
        .map((entry) => ({
          key: entry.key,
          revision: entry.revision,
          cron: String(entry.definition.cron),
          replaySafety: backgroundReplaySafety(
            entry.definition.replaySafety,
            entry.key,
          ),
        })),
    }),
    async trigger(input: Parameters<Schedule["trigger"]>[0]): Promise<ScheduleRunAcceptance> {
      const definition = await catalog.resolveSchedule(
        typeof input.schedule === "string"
          ? input.schedule
          : input.schedule.key,
      );
      if (typeof input.schedule !== "string" && definition !== input.schedule)
        return { accepted: false, status: "missing" };
      if (!definition) return { accepted: false, status: "missing" };
      return runPersistedSchedule({
        ...input,
        schedule: definition,
        dependencies: backgroundDependencies,
        dispatcher,
      });
    },
    runDue: (input = {}) =>
      runBackgroundCycle({
        ...input,
        dependencies: backgroundDependencies,
        resolveJob: (key) => catalog.resolveJob(key),
        resolveSubscriber: (key) => catalog.resolveSubscriber(key),
        resolveSchedule: (key) => catalog.resolveSchedule(key),
        dispatcher,
      }),
  });
  const consume = async (rawEnvelope: unknown, delivery: QueueDeliveryContext, readJob?: ReturnType<typeof batchPersistentJobReads>) => {
    let envelope: BackgroundTransportEnvelope;
    try {
      envelope = parseBackgroundTransportEnvelope(rawEnvelope);
    } catch {
      const rawQueueKey =
        typeof rawEnvelope === "object" &&
        rawEnvelope !== null &&
        typeof (rawEnvelope as { queueKey?: unknown }).queueKey === "string"
          ? (rawEnvelope as { queueKey: string }).queueKey
          : "default";
      return { status: "dead-letter" as const, queueKey: rawQueueKey };
    }
    if (envelope.kind === "event-delivery") return event.consumeDelivery(envelope, delivery);
    return consumeJob({ dependencies: backgroundDependencies, catalog, dispatcher, envelope, delivery, readJob });
  };
  const runtime: BackgroundRuntime = Object.freeze({
    queue,
    event,
    schedule,
    transport: host.transport,
    consume,
    createBatchConsumer() {
      const readJob = batchPersistentJobReads();
      return (envelope, delivery) => consume(envelope, delivery, readJob);
    },
    async startConsumers(
      options: Readonly<{
        signal?: AbortSignal;
        onError?: (error: unknown) => void;
      }> = {},
    ) {
      await host.transport.startConsumers?.(
        (rawEnvelope, attempt) =>
          runtime.consume(rawEnvelope, {
            attempt,
            ...(options.signal ? { signal: options.signal } : {}),
          }),
        options.onError,
      );
    },
    async close() {
      await host.transport.close?.();
    },
  });
  return runtime;
}
