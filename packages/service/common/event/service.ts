import type { Database } from "@platform/capability/contracts.ts";
import { detailText, log } from "@platform/log/index.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { createBackgroundDispatcher } from "../queue/service.ts";
import {
  classifyBackgroundError,
  InvalidBackgroundPayloadError,
} from "../queue/service.ts";
import {
  backgroundErrorMessage,
  deferIncompatibleBackgroundDelivery,
  ownedRunningAttempt,
  resolveClaimedAttemptNumber,
  encodeBackgroundPayload,
  sendQueueBatch,
  unconfirmedQueueBatchMessages,
} from "../queue/service.ts";
import { backgroundLeaseUntil, backgroundRetryAvailableAt, backgroundTransportRetry, backgroundTransportDelaySeconds } from "../queue/service.ts";
import type { BackgroundCatalog } from "../queue/service.ts";
import type { BackgroundPersistenceDependencies } from "../queue/service.ts";
import type {
  DirectEventDeliveryEnvelope,
  EventDeliveryEnvelope,
  PersistentEventDeliveryEnvelope,
  QueueConsumeOutcome,
  QueueDeliveryContext,
} from "../queue/service.ts";
import { normalizeTimestamp, unreadableInstant } from "../queue/service.ts";

export { defineEvent } from "./definition.ts";
export type { EventDefinition, EventSubscriberDefinition } from "./definition.ts";
export { defineEventSubscribers, defineEvents } from "./registry.ts";
export type { EventRegistry, SubscriberRegistry } from "./registry.ts";
export {
  cleanCompletedEvents,
  completedEventCountSource,
  eventCleanupSql,
} from "./retention.ts";
export {
  readyEventDeliveryCountQuery,
  dispatchReadyEventDeliveries,
  prepareNormalizeEventAvailableAt,
  reconcileTerminalEventLogs,
  recoverStaleEventDeliveries,
} from "./maintenance.ts";
import { settleEventDeliveries } from "./aggregate.ts";
import {
  eventPayloadSchema,
  parseEventPayload,
  type EventDefinition,
  type EventSubscriberDefinition,
} from "./definition.ts";
import { isDatabaseConstraintError } from "../database/error.ts";

type Dispatcher = ReturnType<typeof createBackgroundDispatcher>;

export async function assertNoUnfinishedEventDeliveries(
  database: Database,
  kind: "event" | "subscriber" | "queue",
  key: string,
  supportedVersions?: readonly number[],
) {
  const db = orm(database);
  const deliveries = db.table("event_deliveries").as("delivery")
    .project(expr.col("delivery.id"))
    .where(expr.in(expr.col("delivery.status"), [
      "recorded", "dispatch_failed", "dispatching", "dispatched",
      "running", "consume_failed", "unknown_outcome",
    ]))
    .limit(1);
  const matching = kind === "event"
    ? deliveries
      .join("event_log", "event", expr.eq(expr.col("event.id"), expr.col("delivery.event_id")))
      .where(expr.eq(expr.col("event.event_key"), key))
    : deliveries.where(expr.eq(expr.col(kind === "queue" ? "delivery.queue_key" : "delivery.subscriber_key"), key));
  const unfinished = kind === "event" && supportedVersions
    ? matching.where(expr.not(expr.in(expr.col("event.event_version"), supportedVersions)))
    : matching;
  if (await unfinished.first()) {
    const action = supportedVersions ? "change supported payload versions for" : "change or retire";
    throw new Error(`Cannot ${action} ${kind}:${key}; unfinished Event deliveries remain`);
  }
}

export async function publishEvent(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    catalog: BackgroundCatalog;
    dispatcher: Dispatcher;
    event: EventDefinition;
    payload: unknown;
    traceId?: string;
    dedupeKey?: string;
    firstAttempt?: "inline";
  }>,
) {
  const event = await input.catalog.resolveEvent(input.event.key);
  if (!event || event !== input.event)
    throw new Error(`Event is not registered: ${input.event.key}`);
  const payload = parseEventPayload(event, input.payload);
  const subscribers = await input.catalog.subscribersForEvent(
    event.key,
    event.version,
  );
  if (event.delivery === "direct") {
    if (input.firstAttempt) throw new TypeError("Inline first attempt requires a persistent Event");
    return publishDirectEvent({
      ...input,
      event,
      payload,
      subscribers,
    });
  }
  const database = await input.dependencies.getDatabase();
  const dedupeKey = input.dedupeKey;
  if (dedupeKey !== undefined && dedupeKey.length > 512) {
    throw new InvalidBackgroundPayloadError("Invalid event dedupeKey");
  }
  if (dedupeKey !== undefined) {
    const existing = await findDedupeEvent(database, event.key, dedupeKey);
    if (existing) return { eventId: existing, deliveries: 0 };
  }
  const eventId = crypto.randomUUID();
  const now = new Date().toISOString();
  const traceId = input.traceId ?? crypto.randomUUID();
  const db = orm(database);
  const statements = [
    db
      .table("event_log")
      .insert({
        id: eventId,
        event_key: event.key,
        event_version: event.version,
        payload: encodeBackgroundPayload(payload),
        delivery_plan: JSON.stringify(subscribers.map(({ key }) => key)),
        status: subscribers.length ? "recorded" : "completed",
        dedupe_key: dedupeKey ?? null,
        occurred_at: now,
        terminal_at: subscribers.length ? null : now,
        cleanup_due_at: subscribers.length ? null : now,
        trace_id: traceId,
        created_at: now,
      })
      .statement(),
  ];
  const deliveries = subscribers.map((subscriber) => ({
    id: crypto.randomUUID(),
    subscriber,
  }));
  for (const delivery of deliveries)
    statements.push(
      db
        .table("event_deliveries")
        .insert({
          id: delivery.id,
          event_id: eventId,
          subscriber_key: delivery.subscriber.key,
          queue_key: delivery.subscriber.queueKey ?? "default",
          status: "dispatched",
          retry_limit: event.maxSubscriberAttempts ?? delivery.subscriber.maxAttempts,
          attempt_count: 0,
          available_at: now,
          dispatched_at: now,
          created_at: now,
          updated_at: now,
        })
        .statement(),
    );
  try {
    await database.batch(statements);
  } catch (error) {
    if (dedupeKey !== undefined && isDatabaseConstraintError(error, "unique", "event_log")) {
      const existing = await findDedupeEvent(database, event.key, dedupeKey);
      if (existing) return { eventId: existing, deliveries: 0 };
    }
    throw error;
  }
  if (input.firstAttempt === "inline") {
    const attempts = await Promise.allSettled(deliveries.map(async (delivery) => {
      const envelope: PersistentEventDeliveryEnvelope = { kind: "event-delivery", delivery: "persistent", deliveryId: delivery.id, traceId };
      const outcome = await consumeEventDelivery({ dependencies: input.dependencies, catalog: input.catalog, dispatcher: input.dispatcher, envelope, delivery: { attempt: 1 } });
      if (outcome.status !== "retry") return null;
      const now = new Date().toISOString();
      const delaySeconds = outcome.retryAt
        ? Date.parse(outcome.retryAt) <= Date.parse(now)
          ? 0
          : backgroundTransportDelaySeconds(outcome.retryAt, now)
        : 1;
      return delaySeconds === undefined ? null : { body: envelope, queueKey: delivery.subscriber.queueKey ?? "default", delaySeconds };
    }));
    const retries = attempts.flatMap((attempt) =>
      attempt.status === "fulfilled" && attempt.value ? [attempt.value] : [],
    );
    if (retries.length) {
      try {
        await sendQueueBatch(input.dependencies.getQueueTransport(), retries);
      } catch {   }
    }
    const failure = attempts.find((attempt) => attempt.status === "rejected");
    if (failure) throw failure.reason;
    return { eventId, deliveries: deliveries.length };
  }
  if (deliveries.length) {
    const groups = new Map<string, typeof deliveries>();
    for (const delivery of deliveries) {
      const queueKey = delivery.subscriber.queueKey ?? "default";
      const group = groups.get(queueKey) ?? [];
      group.push(delivery);
      groups.set(queueKey, group);
    }
    const outcomes = await Promise.all(
      [...groups.entries()].map(async ([queueKey, group]) => {
        const messages = group.map((delivery) => ({
          body: {
            kind: "event-delivery",
            delivery: "persistent",
            deliveryId: delivery.id,
            traceId,
          } satisfies PersistentEventDeliveryEnvelope,
          queueKey,
        }));
        try {
          await sendQueueBatch(input.dependencies.getQueueTransport(), messages);
          return undefined;
        } catch (error) {
          return {
            ids: unconfirmedQueueBatchMessages(error, messages).map(({ body }) => body.deliveryId),
            message: backgroundErrorMessage(error),
          };
        }
      }),
    );
    const failed = outcomes.filter((outcome) => outcome !== undefined);
    if (failed.length) {
      const failedAt = new Date().toISOString();
      const statements = failed.flatMap((outcome) =>
        outcome.ids.map((id) =>
          orm(database)
            .table("event_deliveries")
            .where("id", id)
            .where("status", "dispatched")
            .where("dispatched_at", now)
            .where("updated_at", now)
            .update({
              status: "dispatch_failed",
              dispatched_at: null,
              error_message: outcome.message,
              updated_at: failedAt,
            })
            .statement(),
        ),
      );
      try {
        await database.batch(statements);
      } catch (error) {
        log.error({
          module: "event",
          feature: "publish-settlement",
          message: detailText({ eventId, traceId, unconfirmed: statements.length }),
          error,
        });
      }
    }
  }
  return { eventId, deliveries: deliveries.length };
}

const directEnvelopeBytes = 128_000;

async function publishDirectEvent(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    event: EventDefinition;
    payload: unknown;
    subscribers: readonly EventSubscriberDefinition[];
    traceId?: string;
    dedupeKey?: string;
  }>,
) {
  if (input.dedupeKey !== undefined)
    throw new TypeError("Direct Event does not support dedupeKey");
  const eventId = crypto.randomUUID();
  const traceId = input.traceId ?? crypto.randomUUID();
  const createdAt = new Date().toISOString();
  if (!input.subscribers.length) return { eventId, deliveries: 0 };
  const groups = new Map<string, EventSubscriberDefinition[]>();
  for (const subscriber of input.subscribers) {
    const queueKey = subscriber.queueKey ?? "default";
    const group = groups.get(queueKey) ?? [];
    group.push(subscriber);
    groups.set(queueKey, group);
  }
  const batches = [...groups.entries()].map(([queueKey, group]) => ({
    queueKey,
    messages: group.map((subscriber) => {
      const body: DirectEventDeliveryEnvelope = {
        kind: "event-delivery",
        delivery: "direct",
        eventId,
        eventKey: input.event.key,
        eventVersion: input.event.version,
        subscriberKey: subscriber.key,
        queueKey,
        payload: input.payload,
        traceId,
        createdAt,
      };
      if (new TextEncoder().encode(JSON.stringify(body)).byteLength > directEnvelopeBytes)
        throw new Error("Direct Event envelope exceeds 128000 bytes");
      return { body, queueKey };
    }),
  }));
  const transport = input.dependencies.getQueueTransport();
  await Promise.all(batches.map(batch => sendQueueBatch(transport, batch.messages, false)));
  return { eventId, deliveries: input.subscribers.length };
}

export async function consumeEventDelivery(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    catalog: BackgroundCatalog;
    dispatcher: Dispatcher;
    envelope: EventDeliveryEnvelope;
    delivery: QueueDeliveryContext;
  }>,
): Promise<QueueConsumeOutcome> {
  return input.envelope.delivery === "direct"
    ? consumeDirectEventDelivery(
        input as typeof input & { envelope: DirectEventDeliveryEnvelope },
      )
    : consumePersistentEventDelivery(
        input as typeof input & { envelope: PersistentEventDeliveryEnvelope },
      );
}

async function consumeDirectEventDelivery(
  input: Readonly<{
    catalog: BackgroundCatalog;
    dispatcher: Dispatcher;
    envelope: DirectEventDeliveryEnvelope;
    delivery: QueueDeliveryContext;
  }>,
): Promise<QueueConsumeOutcome> {
  const event = await input.catalog.resolveEvent(input.envelope.eventKey);
  const subscriber = await input.catalog.resolveSubscriber(input.envelope.subscriberKey);
  const queue = input.catalog.queues.get(input.envelope.queueKey);
  const queueKey = subscriber?.queueKey ?? "default";
  if (
    !event ||
    !subscriber ||
    !queue ||
    event.delivery !== "direct" ||
    !eventPayloadSchema(event, input.envelope.eventVersion) ||
    subscriber.event.key !== event.key ||
    queueKey !== input.envelope.queueKey ||
    queue.transport.deadLetter !== true ||
    subscriber.maxAttempts > queue.transport.maxDeliveryAttempts
  ) {
    return { status: "dead-letter", queueKey: input.envelope.queueKey };
  }
  try {
    const payload = parseEventPayload(event, input.envelope.payload, input.envelope.eventVersion);
    await input.dispatcher.dispatch(
      { kind: "subscriber", key: subscriber.key },
      payload,
      {
        executionId: crypto.randomUUID(),
        requestId: input.envelope.traceId,
        triggeredAt: input.envelope.createdAt,
        attempt: input.delivery.attempt,
        signal: input.delivery.signal ?? new AbortController().signal,
        eventId: input.envelope.eventId,
        subscriberKey: subscriber.key,
      },
      "direct",
    );
    return { status: "completed" };
  } catch (error) {
    const outcome = classifyBackgroundError(error, subscriber.replaySafety);
    if (outcome.kind === "interrupted") throw outcome.error;
    if (
      outcome.kind === "failed" ||
      outcome.kind === "unknown-outcome" ||
      input.delivery.attempt >= subscriber.maxAttempts
    ) {
      return { status: "dead-letter", queueKey: input.envelope.queueKey };
    }
    return {
      status: "retry",
      retryAt: backgroundRetryAvailableAt({
        now: new Date().toISOString(),
        attempt: input.delivery.attempt,
        ...(outcome.kind === "retry" && outcome.retryAt
          ? { retryAt: outcome.retryAt }
          : {}),
      }),
    };
  }
}

async function consumePersistentEventDelivery(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    catalog: BackgroundCatalog;
    dispatcher: Dispatcher;
    envelope: PersistentEventDeliveryEnvelope;
    delivery: QueueDeliveryContext;
  }>,
): Promise<QueueConsumeOutcome> {
  const database = await input.dependencies.getDatabase();
  const db = orm(database);
  const row = await db
    .table("event_deliveries")
    .as("delivery")
    .project(
      expr.col("delivery.id"),
      expr.col("delivery.event_id"),
      expr.col("delivery.subscriber_key"),
      expr.col("delivery.status"),
      expr.col("delivery.retry_limit"),
      expr.col("delivery.available_at"),
      expr.col("event.event_key"),
      expr.col("event.event_version"),
      expr.col("event.payload"),
    )
    .join("event_log", "event", expr.eq(expr.col("event.id"), expr.col("delivery.event_id")))
    .where(expr.eq(expr.col("delivery.id"), input.envelope.deliveryId))
    .first<{
      id: string;
      event_id: string;
      subscriber_key: string;
      status: string;
      retry_limit: number;
      available_at: string;
      event_key: string;
      event_version: number;
      payload: string;
    }>();
  if (!row) return { status: "completed" };
  if (["completed", "dead_letter", "unknown_outcome"].includes(row.status)) {
    log.info({ module: "event", feature: "delivery-skipped", message: detailText({ reason: row.status, count: 1 }) });
    return { status: "completed" };
  }
  const startedAt = normalizeTimestamp(
    input.delivery.now ?? new Date().toISOString(),
    "Event consume time",
  );
  if (Date.parse(row.available_at) > Date.parse(startedAt)) {
    const db = orm(database);
    const reverted = await db
      .table("event_deliveries")
      .where("id", row.id)
      .whereIn("status", ["dispatch_failed", "dispatching", "dispatched"])
      .where("available_at", ">", startedAt)
      .update({
        status: "recorded",
        dispatch_claim_id: null,
        dispatched_at: null,
        updated_at: startedAt,
      })
      .run();
    if (reverted.rowsWritten) return { status: "completed" };
  }
  const version = Number(row.event_version);
  const [subscriber, event] = await Promise.all([
    input.catalog.resolveSubscriber(row.subscriber_key),
    input.catalog.resolveEvent(row.event_key),
  ]);
  if (!subscriber || !event || event.delivery !== "persistent" ||
      subscriber.event.key !== event.key || !eventPayloadSchema(event, version)) {
    await deferIncompatibleBackgroundDelivery(
      db.table("event_deliveries").where("id", row.id),
      startedAt,
      `Waiting for a compatible Event consumer: ${row.event_key} v${row.event_version} / ${row.subscriber_key}`,
    );
    return { status: "completed" };
  }
  const attemptId = crypto.randomUUID();
  const owner = ownedRunningAttempt(db.table("event_deliveries").where("id", row.id), attemptId);
  const claimed = await database.batch([
    db
      .table("event_deliveries")
      .updateRaw(
        "status='running',dispatch_claim_id=null,current_attempt_id=?,lease_until=?,attempt_count=attempt_count+1,updated_at=?",
      )
      .whereRaw(
        `id=? and status in ('recorded','dispatch_failed','dispatching','dispatched','consume_failed') and (available_at<=? or ${unreadableInstant("available_at")})`,
      )
      .statement(attemptId, backgroundLeaseUntil(startedAt), startedAt, row.id, startedAt),
    db
      .table("event_delivery_attempts")
      .insertUsing(
        ["id", "delivery_id", "status", "replay_safety", "started_at", "created_at", "updated_at"],
        "select ?,?,'running',?,?,?,? from (select 1) as attempt_guard where exists(select 1 from event_deliveries where id=? and current_attempt_id=?)",
        attemptId,
        row.id,
        subscriber.replaySafety,
        startedAt,
        startedAt,
        startedAt,
        row.id,
        attemptId,
      )
      .statement(),
    owner.record.select("attempt_count")
      .statement(),
  ]);
  if (!claimed[0]?.rowsWritten) {
    log.info({ module: "event", feature: "delivery-skipped", message: detailText({ reason: row.status === "running" ? "running" : "claim_missed", count: 1 }) });
    return { status: "completed" };
  }
  let attemptNumber = Number(row.retry_limit);
  try {
    attemptNumber = await resolveClaimedAttemptNumber(claimed[2], () =>
      owner.record.select("attempt_count")
        .first<{ attempt_count?: unknown }>(),
    );
    await input.dispatcher.dispatch(
      { kind: "subscriber", key: subscriber.key },
      decodePersistedEventPayload(event, row.payload, version),
      {
        executionId: attemptId,
        requestId: input.envelope.traceId,
        triggeredAt: startedAt,
        attempt: attemptNumber,
        signal: input.delivery.signal ?? new AbortController().signal,
        eventId: row.event_id,
        deliveryId: row.id,
        subscriberKey: subscriber.key,
        extendLease: owner.extendLease,
      },
    );
  } catch (error) {
    const outcome = classifyBackgroundError(error, subscriber.replaySafety);
    const interrupted = outcome.kind === "interrupted";
    const unknown = outcome.kind === "unknown-outcome";
    const platformInterrupt =
      interrupted && Boolean(input.delivery.signal?.aborted);
    const terminal =
      outcome.kind === "failed" ||
      (!platformInterrupt && attemptNumber >= Number(row.retry_limit));
    const finished = new Date().toISOString();
    const retryAt = outcome.kind === "retry"
      ? backgroundRetryAvailableAt({
          now: finished,
          attempt: attemptNumber,
          ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}),
        })
      : finished;
    const deliveryStatus = unknown
      ? "unknown_outcome"
      : terminal
        ? "dead_letter"
        : "consume_failed";
    const db = orm(database);
    const terminalEventIds = deliveryStatus === "consume_failed" ? [] : [row.event_id];
    const settled = await settleEventDeliveries(database, terminalEventIds, [
      db
        .table("event_delivery_attempts")
        .where(
          expr.all(
            expr.eq(expr.col("id"), attemptId),
            expr.in(expr.col("status"), ["running", "interrupted"]),
            owner.record.project(expr.number(1)).exists(),
          ),
        )
        .update({
          status: unknown
            ? "unknown_outcome"
            : terminal
              ? "dead_letter"
              : interrupted
                ? "interrupted"
                : "consume_failed",
          finished_at: finished,
          error_message: backgroundErrorMessage(error),
          updated_at: finished,
        })
        .statement(),
      owner.record
        .update({
          status: deliveryStatus,
          current_attempt_id: null,
          lease_until: null,
          error_message: backgroundErrorMessage(error),
          available_at: retryAt,
          updated_at: finished,
          attempt_count: expr.choose(
            expr.eq(platformInterrupt ? 1 : 0, expr.number(1)),
            expr.choose(
              expr.gt(expr.col("attempt_count"), expr.number(1)),
              expr.subtract(expr.col("attempt_count"), expr.number(1)),
              expr.number(0),
            ),
            expr.col("attempt_count"),
          ),
        })
        .statement(),
    ]);
    if (!settled[1]?.rowsWritten) return { status: "completed" };
    if (platformInterrupt) throw outcome.error;
    if (deliveryStatus === "consume_failed") return backgroundTransportRetry(retryAt);
    return { status: "completed" };
  }
  const finished = new Date().toISOString();
  await settleEventDeliveries(database, [row.event_id], [
    db
      .table("event_delivery_attempts")
      .where(
        expr.all(
          expr.eq(expr.col("id"), attemptId),
          expr.in(expr.col("status"), ["running", "interrupted"]),
          owner.record.project(expr.number(1)).exists(),
        ),
      )
      .update({ status: "completed", finished_at: finished, updated_at: finished })
      .statement(),
    owner.record
      .update({
        status: "completed",
        handled_at: finished,
        current_attempt_id: null,
        lease_until: null,
        error_message: null,
        updated_at: finished,
      })
      .statement(),
  ]);
  return { status: "completed" };
}

async function findDedupeEvent(
  database: Database,
  eventKey: string,
  dedupeKey: string,
) {
  const db = orm(database);
  const existing = await db
    .table("event_log")
    .select("id")
    .where("event_key", eventKey)
    .where("dedupe_key", dedupeKey)
    .first<{ id: string }>();
  return existing?.id;
}

function decodePersistedEventPayload(event: EventDefinition, encoded: string, version: number) {
  try {
    return parseEventPayload(event, JSON.parse(encoded), version);
  } catch (error) {
    if (error instanceof InvalidBackgroundPayloadError) throw error;
    throw new InvalidBackgroundPayloadError(
      `Invalid persisted payload for Event ${event.key}`,
      { cause: error },
    );
  }
}

export async function inspectEventByDedupe(database: import("@platform/capability/contracts.ts").Database, eventKey: string, dedupeKey: string) {
  const db = orm(database);
  const event = await db
    .table("event_log")
    .select("id", "status")
    .where("event_key", eventKey)
    .where("dedupe_key", dedupeKey)
    .first<{ id: string; status: string }>();
  if (!event) return null;
  const deliveries = await db
    .table("event_deliveries")
    .select(
      "id",
      "subscriber_key",
      "status",
      "retry_limit",
      "attempt_count",
      "error_message",
      "updated_at",
    )
    .where("event_id", event.id)
    .orderBy("created_at")
    .orderBy("id")
    .getResult<{
      id: string;
      subscriber_key: string;
      status: string;
      retry_limit: number;
      attempt_count: number;
      error_message: string | null;
      updated_at: string;
    }>();
  return { eventId: event.id, status: event.status, deliveries: deliveries.results.map((row) => ({ id: row.id, subscriberKey: row.subscriber_key, status: row.status, maxAttempts: Number(row.retry_limit), attemptCount: Number(row.attempt_count), error: row.error_message, updatedAt: row.updated_at })) };
}

export { retryEventDelivery } from "./admin.ts";

export async function inspectEventDeliveryIdentity(database: import("@platform/capability/contracts.ts").Database, deliveryId: string) {
  const db = orm(database);
  return db
    .table("event_deliveries")
    .as("d")
    .project(expr.col("e.event_key"), expr.col("e.dedupe_key"), expr.col("d.status"))
    .join("event_log", "e", expr.eq(expr.col("e.id"), expr.col("d.event_id")))
    .where(expr.eq(expr.col("d.id"), deliveryId))
    .first<{ event_key: string; dedupe_key: string | null; status: string }>();
}

export async function listFailedEventDeliveries(database: import("@platform/capability/contracts.ts").Database, eventKeys: readonly string[], page: number, pageSize: number) {
  if (!eventKeys.length || eventKeys.length > 20 || !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new TypeError("Invalid failed event delivery query");
  const placeholders = eventKeys.map(() => "?").join(",");
  const db = orm(database);
  const rows = await db
    .table("event_deliveries")
    .as("d")
    .selectRaw("d.id,d.subscriber_key,d.status,d.updated_at,e.event_key,e.dedupe_key")
    .joinRaw("join event_log e on e.id=d.event_id")
    .whereRaw(`e.event_key in (${placeholders}) and d.status in ('dead_letter','unknown_outcome')`)
    .orderByRaw("d.updated_at desc,d.id desc")
    .limitRaw("?")
    .offsetRaw("?")
    .statement(...eventKeys, pageSize + 1, (page - 1) * pageSize)
    .all<{
      id: string;
      subscriber_key: string;
      status: string;
      updated_at: string;
      event_key: string;
      dedupe_key: string | null;
    }>();
  const count = await db
    .table("event_deliveries")
    .as("d")
    .selectRaw("count(*) as total")
    .joinRaw("join event_log e on e.id=d.event_id")
    .whereRaw(`e.event_key in (${placeholders}) and d.status in ('dead_letter','unknown_outcome')`)
    .statement(...eventKeys)
    .first<{ total: number }>();
  return { items: rows.results.slice(0, pageSize), hasNext: rows.results.length > pageSize, total: Number(count?.total ?? 0) };
}
