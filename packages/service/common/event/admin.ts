import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { readHostBackgroundHeartbeatSeconds, readOptionalEnvironmentFlag } from "@platform/environment/read.ts";
import type { AppContext } from "../app/context.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Coordination } from "@platform/coordination/contracts.ts";
import { detailText, log } from "@platform/log/index.ts";
import { BACKGROUND_DISPATCH_STALE_MS, backgroundStaleDispatch, unreadableInstant } from "../queue/service.ts";
import type { BackgroundHost } from "../queue/service.ts";
import { backgroundErrorMessage, sendQueueBatch, unconfirmedQueueBatchMessages } from "../queue/service.ts";
import type { RequestContext } from "../route/controller.ts";
import type { EventDeliveryEnvelope } from "../queue/service.ts";
import type { Event } from "./contracts.ts";
import { eventValidator } from "./validator.ts";

type DeliveryMessage = Readonly<{
  body: EventDeliveryEnvelope;
  queueKey: string;
}>;

type EventApp = AppContext & {
  database(): Promise<Database>;
  coordination(): Promise<Coordination>;
  event(): Promise<Event>;
  dispatchEventDeliveries?(messages: readonly DeliveryMessage[]): Promise<void>;
};

const wakeLimit = 100;
const claimChunk = 80;

const deliveryColumns = [
  "delivery.id as id",
  "delivery.event_id as event_id",
  "event.event_key as event_key",
  "event.event_version as event_version",
  "event.status as event_status",
  "delivery.subscriber_key as subscriber_key",
  "delivery.queue_key as queue_key",
  "delivery.status as status",
  "delivery.retry_limit as retry_limit",
  "delivery.attempt_count as attempt_count",
  "delivery.available_at as available_at",
  "delivery.current_attempt_id as current_attempt_id",
  "delivery.lease_until as lease_until",
  "delivery.dispatched_at as dispatched_at",
  "delivery.handled_at as handled_at",
  "delivery.error_message as error_message",
  "delivery.created_at as created_at",
  "delivery.updated_at as updated_at",
].join(",");

export async function readAdminEventRegistry(ctx: RequestContext) {
  requireAdmin(ctx);
  try {
    return ctx.json((await appOf(ctx).event()).describe());
  } catch (error) {
    failEvent(ctx, error);
  }
}

export async function readAdminEventRuntime(ctx: RequestContext) {
  requireAdmin(ctx);
  try {
    const app = appOf(ctx);
    return ctx.json(await readRuntime(app, await app.database()));
  } catch (error) {
    failEvent(ctx, error);
  }
}

export async function listAdminEventDeliveries(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(eventValidator.list, ctx.query, "query");
  try {
    return ctx.json(await listDeliveries(await appOf(ctx).database(), query));
  } catch (error) {
    failEvent(ctx, error);
  }
}

export async function readAdminEventDelivery(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(eventValidator.read, ctx.query, "query");
  try {
    const value = await readDelivery(await appOf(ctx).database(), query.deliveryId);
    if (!value) ctx.fail(404, "event_delivery_not_found", "Event delivery not found");
    return ctx.json(value);
  } catch (error) {
    failEvent(ctx, error);
  }
}

export async function replayAdminEventDeliveries(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(eventValidator.replay, ctx.body ?? {}, "body");
  try {
    const app = appOf(ctx);
    const database = await app.database();
    const replayed = await replayDeliveries(database, body);
    const woken: { dispatched: number; dispatchFailed: number; waiting: number } = replayed.replayed > 0
      ? await wakeReplayedDeliveries(database, app, replayed.replayToken)
      : { dispatched: 0, dispatchFailed: 0, waiting: 0 };
    return ctx.json({
      replayed: replayed.replayed,
      dispatched: woken.dispatched,
      dispatchFailed: woken.dispatchFailed,
      waiting: woken.waiting,
    });
  } catch (error) {
    failEvent(ctx, error);
  }
}

async function listDeliveries(
  database: Database,
  query: Readonly<{
    eventKey?: string;
    subscriberKey?: string;
    eventId?: string;
    status?: string;
    cursor?: string;
    limit: number;
  }>,
) {
  const predicates: string[] = [];
  const values: unknown[] = [];
  appendDeliveryFilters(predicates, values, query);
  const statsPredicates = [...predicates];
  const statsValues = [...values];
  appendCursor(predicates, values, query.cursor);
  const where = predicates.length ? ` where ${predicates.join(" and ")}` : "";
  const db = orm(database);
  const rows = (
    await db
      .table("event_deliveries")
      .as("delivery")
      .selectRaw(deliveryColumns)
      .joinRaw(`join event_log event on event.id=delivery.event_id${where}`)
      .orderByRaw("delivery.created_at desc,delivery.id desc")
      .limitRaw("?")
      .statement(...values, query.limit + 1)
      .all<Record<string, unknown>>()
  ).results;
  const page = rows.slice(0, query.limit);
  return {
    items: page.map(mapDelivery),
    ...(rows.length > query.limit ? { nextCursor: recordCursor(page.at(-1)!) } : {}),
    limit: query.limit,
    stats: await readJoinedStats(database, statsPredicates, statsValues),
  };
}

async function readDelivery(database: Database, id: string) {
  const db = orm(database);
  const delivery = await db
    .table("event_deliveries")
    .as("delivery")
    .selectRaw(deliveryColumns)
    .joinRaw("join event_log event on event.id=delivery.event_id")
    .whereRaw("delivery.id=?")
    .statement(id)
    .first<Record<string, unknown>>();
  if (!delivery) return undefined;
  const event = await db
    .table("event_log")
    .select(
      "id",
      "event_key",
      "event_version",
      "payload",
      "delivery_plan",
      "status",
      "dedupe_key",
      "occurred_at",
      "trace_id",
      "created_at",
    )
    .where("id", String(delivery.event_id))
    .first<Record<string, unknown>>();
  const attempts = (
    await db
      .table("event_delivery_attempts")
      .select("id", "delivery_id", "status", "started_at", "finished_at", "error_message")
      .where("delivery_id", id)
      .orderBy("started_at", "desc")
      .orderBy("id", "desc")
      .limit(100)
      .getResult<Record<string, unknown>>()
  ).results;
  return {
    delivery: mapDelivery(delivery),
    ...(event ? { event: mapEvent(event) } : {}),
    attempts: attempts.map(mapAttempt),
  };
}

async function replayDeliveries(
  database: Database,
  input: Readonly<{
    statuses: readonly string[];
    deliveryId?: string;
    deliveryIds?: readonly string[];
    eventId?: string;
    eventKey?: string;
    subscriberKey?: string;
  }>,
) {
  const predicates = [`status in (${input.statuses.map(() => "?").join(",")})`];
  const values: unknown[] = [...input.statuses];
  if (!input.deliveryIds?.length && input.deliveryId) {
    predicates.push("id=?");
    values.push(input.deliveryId);
  }
  if (input.eventId) {
    predicates.push("event_id=?");
    values.push(input.eventId);
  }
  if (input.subscriberKey) {
    predicates.push("subscriber_key=?");
    values.push(input.subscriberKey);
  }
  if (input.eventKey) {
    predicates.push(
      "exists (select 1 from event_log where id=event_deliveries.event_id and event_key=?)",
    );
    values.push(input.eventKey);
  }
  const now = new Date().toISOString();
  const replayToken = crypto.randomUUID();
  const chunks = input.deliveryIds?.length ? chunk(input.deliveryIds, 80) : [undefined];
  const statements = chunks.map((chunk) => {
    const idClause = chunk ? ` and id in (${chunk.map(() => "?").join(",")})` : "";
    const db = orm(database);
    return db
      .table("event_deliveries")
      .updateRaw(
        "status='recorded',attempt_count=0,available_at=?,error_message=null,dispatch_claim_id=?,current_attempt_id=null,lease_until=null,dispatched_at=null,handled_at=null,updated_at=?",
      )
      .whereRaw(`${predicates.join(" and ")}${idClause}`)
      .statement(now, replayToken, now, ...values, ...(chunk ?? []));
  });
  const db = orm(database);
  const results = await database.batch([
    ...statements,
    db
      .table("event_log")
      .where(
        db
          .table("event_deliveries")
          .project(expr.col("event_id"))
          .where(expr.eq(expr.col("dispatch_claim_id"), replayToken))
          .contains(expr.col("id")),
      )
      .update({ status: "recorded", terminal_at: null, cleanup_due_at: null })
      .statement(),
  ]);
  return { replayed: results.slice(0, statements.length).reduce((sum, result) => sum + Number(result?.rowsWritten ?? 0), 0), replayToken };
}

async function wakeReplayedDeliveries(database: Database, app: EventApp, replayToken: string) {
  const db = orm(database);
  const marked = await db
    .table("event_deliveries")
    .count("count")
    .where("status", "recorded")
    .where("dispatch_claim_id", replayToken)
    .first<{ count: number }>();
  const total = Number(marked?.count ?? 0);
  const rows = (
    await db
      .table("event_deliveries")
      .as("delivery")
      .project(
        { expression: expr.col("delivery.id"), as: "id" },
        { expression: expr.col("delivery.queue_key"), as: "queue_key" },
        { expression: expr.col("event.trace_id"), as: "trace_id" },
      )
      .join("event_log", "event", expr.eq(expr.col("event.id"), expr.col("delivery.event_id")))
      .where(
        expr.all(
          expr.eq(expr.col("delivery.status"), "recorded"),
          expr.eq(expr.col("delivery.dispatch_claim_id"), replayToken),
        ),
      )
      .orderByExpression(expr.col("delivery.created_at"))
      .orderByExpression(expr.col("delivery.id"))
      .limit(wakeLimit)
      .getResult<{ id: string; queue_key: string; trace_id: string | null }>()
  ).results;
  let sender: (messages: readonly DeliveryMessage[]) => Promise<void>;
  try {
    sender = await senderFor(app);
  } catch {
    await clearClaim(database, replayToken);
    return { dispatched: 0, dispatchFailed: 0, waiting: total };
  }
  const now = new Date().toISOString();
  const claimed = await claimDeliveries(database, rows.map((row) => row.id), replayToken, now);
  await db
    .table("event_deliveries")
    .where("dispatch_claim_id", replayToken)
    .where("status", "recorded")
    .update({ dispatch_claim_id: null })
    .run();
  const claimedRows = rows.filter((row) => claimed.has(row.id));
  const waiting = Math.max(0, total - claimedRows.length);
  if (!claimedRows.length) return { dispatched: 0, dispatchFailed: 0, waiting };
  const groups = new Map<string, typeof claimedRows>();
  for (const row of claimedRows) {
    const group = groups.get(row.queue_key) ?? [];
    group.push(row);
    groups.set(row.queue_key, group);
  }
  const results = await Promise.all(
    [...groups.entries()].map(async ([queueKey, group]) => {
      const messages = group.map((row) => ({
        queueKey,
        body: {
          kind: "event-delivery" as const,
          delivery: "persistent" as const,
          deliveryId: row.id,
          traceId: row.trace_id || `event:${row.id}`,
        },
      }));
      try {
        await sender(messages);
        return [{ ok: true as const, ids: group.map((row) => row.id) }];
      } catch (error) {
        const pending = unconfirmedQueueBatchMessages(error, messages).map(({ body }) => body.deliveryId);
        const pendingIds = new Set(pending);
        return [
          { ok: true as const, ids: group.filter((row) => !pendingIds.has(row.id)).map((row) => row.id) },
          { ok: false as const, ids: pending, message: backgroundErrorMessage(error) },
        ];
      }
    }),
  );
  const outcomes = results.flat();
  const dispatched = outcomes.reduce((count, outcome) => count + (outcome.ok ? outcome.ids.length : 0), 0);
  const dispatchFailed = outcomes.reduce((count, outcome) => count + (!outcome.ok ? outcome.ids.length : 0), 0);
  const acceptedStatements = outcomes.filter((outcome) => outcome.ok).flatMap((outcome) =>
    chunk(outcome.ids, claimChunk).map((ids) =>
      orm(database)
        .table("event_deliveries")
        .updateRaw(
          "status='dispatched',dispatch_claim_id=null,dispatched_at=?,error_message=null,updated_at=?",
        )
        .whereRaw(
          `id in (${placeholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`,
        )
        .statement(now, now, ...ids, replayToken),
    ),
  );
  const unconfirmedStatements = outcomes.filter((outcome) => !outcome.ok).flatMap((outcome) =>
    chunk(outcome.ids, claimChunk).map((ids) =>
      orm(database)
        .table("event_deliveries")
        .updateRaw("status='dispatch_failed',dispatch_claim_id=null,error_message=?,updated_at=?")
        .whereRaw(
          `id in (${placeholders(ids.length)}) and status='dispatching' and dispatch_claim_id=?`,
        )
        .statement(outcome.message, now, ...ids, replayToken),
    ),
  );
  try {
    await database.batch([...acceptedStatements, ...unconfirmedStatements]);
  } catch (error) {
    const message = detailText({ replayToken, dispatched, dispatchFailed, waiting });
    log.error({ module: "event", feature: "replay-settlement", message, error });
    if (unconfirmedStatements.length) {
      try {
        await database.batch(unconfirmedStatements);
      } catch (recoveryError) {
        log.error({ module: "event", feature: "replay-settlement-recovery", message, error: recoveryError });
      }
    }
  }
  return { dispatched, dispatchFailed, waiting };
}

async function claimDeliveries(
  database: Database,
  ids: readonly string[],
  replayToken: string,
  now: string,
) {
  const claimed = new Set<string>();
  const chunks = chunk(ids, claimChunk);
  if (!chunks.length) return claimed;
  const results = await database.batch(
    chunks.map((part) =>
      orm(database)
        .table("event_deliveries")
        .updateRaw("status='dispatching',updated_at=?")
        .whereRaw(`id in (${placeholders(part.length)}) and status='recorded' and dispatch_claim_id=?`)
        .statement(now, ...part, replayToken),
    ),
  );
  const written = results.reduce((sum, item) => sum + Number(item?.rowsWritten ?? 0), 0);
  if (written >= ids.length) {
    for (const id of ids) claimed.add(id);
    return claimed;
  }
  for (const part of chunks) {
    const db = orm(database);
    const confirmed = await db
      .table("event_deliveries")
      .selectRaw("id")
      .whereRaw(
        `id in (${placeholders(part.length)}) and status='dispatching' and dispatch_claim_id=?`,
      )
      .statement(...part, replayToken)
      .all<{ id: string }>();
    for (const row of confirmed.results) claimed.add(row.id);
  }
  return claimed;
}

async function senderFor(app: EventApp) {
  if (app.dispatchEventDeliveries) return app.dispatchEventDeliveries.bind(app);
  const { openBackgroundRuntime } = await import("../queue/service.ts");
  const runtime = await openBackgroundRuntime(app as BackgroundHost);
  return async (messages: readonly DeliveryMessage[]) => {
    await sendQueueBatch(runtime.transport, messages);
  };
}

async function clearClaim(database: Database, replayToken: string) {
  const db = orm(database);
  await db
    .table("event_deliveries")
    .where("dispatch_claim_id", replayToken)
    .update({ dispatch_claim_id: null })
    .run();
}

async function readRuntime(app: EventApp, database: Database) {
  const now = new Date().toISOString();
  const windowMs = readHostBackgroundHeartbeatSeconds(app.platform.environment) * 2 * 1_000;
  const recentAfter = new Date(Date.parse(now) - windowMs).toISOString();
  const staleDispatchBefore = new Date(Date.parse(now) - BACKGROUND_DISPATCH_STALE_MS).toISOString();
  const db = orm(database);
  const ready = await db
    .table("event_deliveries")
    .selectRaw(
      `count(*) as ready, min(case when ${unreadableInstant("available_at")} then null else available_at end) as oldest`,
    )
    .whereRaw(
      `(status in ('recorded','dispatch_failed','consume_failed') and (available_at<=? or ${unreadableInstant("available_at")})) or (status in ('dispatching','dispatched') and available_at<=?)`,
    )
    .statement(now, now)
    .first<{ ready: number; oldest: string | null }>();
  const leased = await db
    .table("event_deliveries")
    .selectRaw("count(*) as count")
    .whereRaw(`status='running' and lease_until>? and not ${unreadableInstant("lease_until")}`)
    .statement(now)
    .first<{ count: number }>();
  const stuck = await db
    .table("event_deliveries")
    .selectRaw("count(*) as count")
    .whereRaw(
      `(status='running' and (lease_until is null or lease_until<=? or ${unreadableInstant("lease_until")})) or ${backgroundStaleDispatch} or (status in ('recorded','dispatch_failed','consume_failed') and ${unreadableInstant("available_at")})`,
    )
    .statement(now, staleDispatchBefore, staleDispatchBefore)
    .first<{ count: number }>();
  const recent = await db
    .table("event_deliveries")
    .count("count")
    .where("updated_at", ">=", recentAfter)
    .whereIn("status", ["dispatching", "dispatched", "running", "completed"])
    .first<{ count: number }>();
  const readyCount = Number(ready?.ready ?? 0);
  const oldestReadyAt = ready?.oldest ?? null;
  const running = Number(leased?.count ?? 0);
  const consumer = await readConsumer(app, {
    now,
    windowMs,
    ready: readyCount,
    oldestReadyAt,
    leased: running,
    stuck: Number(stuck?.count ?? 0),
    recent: Number(recent?.count ?? 0),
  });
  return {
    checkedAt: now,
    ready: readyCount,
    oldestReadyAt,
    running,
    consumer,
    deliveries: await readTableStats(database, "event_deliveries"),
    events: await readTableStats(database, "event_log"),
  };
}

async function readConsumer(
  app: EventApp,
  input: Readonly<{
    now: string;
    windowMs: number;
    ready: number;
    oldestReadyAt: string | null;
    leased: number;
    stuck: number;
    recent: number;
  }>,
) {
  const consumerEnabled = readOptionalEnvironmentFlag(
    app.platform.environment,
    "QUEUE_CONSUMER_ENABLED",
  );
  if (input.stuck > 0) return "stalled" as const;
  if (input.leased > 0 || await heartbeatActive(app, input.now)) return "running" as const;
  if (consumerEnabled === false && app.platform.deployment !== "workers") return "disabled" as const;
  const oldestAt = input.oldestReadyAt ? Date.parse(input.oldestReadyAt) : Number.NaN;
  const waitingMs = Number.isFinite(oldestAt) ? Date.parse(input.now) - oldestAt : 0;
  if (input.ready > 0 && waitingMs > input.windowMs) return "stalled" as const;
  if (input.recent > 0) return "running" as const;
  return "idle" as const;
}

async function heartbeatActive(app: EventApp, now: string) {
  if (typeof app.coordination !== "function") return false;
  try {
    const diagnostics = await (await app.coordination()).diagnostics();
    return diagnostics.claims.some(
      (claim) => claim.resourceName === "background:heartbeat" && Date.parse(claim.expiresAt) > Date.parse(now),
    );
  } catch {
    return false;
  }
}

async function readJoinedStats(
  database: Database,
  predicates: readonly string[],
  values: readonly unknown[],
) {
  const where = predicates.length ? ` where ${predicates.join(" and ")}` : "";
  const db = orm(database);
  const rows = (
    await db
      .table("event_deliveries")
      .as("delivery")
      .selectRaw("delivery.status as status,count(*) as count")
      .joinRaw(`join event_log event on event.id=delivery.event_id${where}`)
      .groupByRaw("delivery.status")
      .statement(...values)
      .all<{ status: string; count: number }>()
  ).results;
  return statsFrom(rows);
}

async function readTableStats(database: Database, table: "event_deliveries" | "event_log") {
  const db = orm(database);
  const rows = (
    await db
      .table(fromExpression(table))
      .selectRaw("status,count(*) as count")
      .groupByRaw("status")
      .getResult<{ status: string; count: number }>()
  ).results;
  return statsFrom(rows);
}

function statsFrom(rows: readonly { status: string; count: number }[]) {
  return {
    total: rows.reduce((sum, row) => sum + Number(row.count), 0),
    byStatus: Object.fromEntries(rows.map((row) => [row.status, Number(row.count)])),
  };
}

function mapDelivery(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    eventId: String(row.event_id),
    eventKey: String(row.event_key),
    eventVersion: Number(row.event_version ?? 1),
    eventStatus: String(row.event_status),
    subscriberKey: String(row.subscriber_key),
    queueKey: String(row.queue_key),
    status: String(row.status),
    maxAttempts: Number(row.retry_limit),
    attemptCount: Number(row.attempt_count),
    availableAt: String(row.available_at),
    currentAttemptId: nullableString(row.current_attempt_id),
    leaseUntil: nullableString(row.lease_until),
    dispatchedAt: nullableString(row.dispatched_at),
    handledAt: nullableString(row.handled_at),
    errorMessage: nullableString(row.error_message),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapEvent(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    eventKey: String(row.event_key),
    eventVersion: Number(row.event_version ?? 1),
    payload: parseJson(row.payload),
    deliveryPlan: parseJson(row.delivery_plan),
    status: String(row.status),
    dedupeKey: nullableString(row.dedupe_key),
    occurredAt: String(row.occurred_at),
    traceId: nullableString(row.trace_id),
    createdAt: String(row.created_at),
  };
}

function mapAttempt(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    deliveryId: String(row.delivery_id),
    status: String(row.status),
    startedAt: String(row.started_at),
    finishedAt: nullableString(row.finished_at),
    errorMessage: nullableString(row.error_message),
  };
}

function appendDeliveryFilters(
  predicates: string[],
  values: unknown[],
  query: Readonly<{
    eventKey?: string;
    subscriberKey?: string;
    eventId?: string;
    status?: string;
  }>,
) {
  if (query.eventKey) {
    predicates.push("event.event_key=?");
    values.push(query.eventKey);
  }
  if (query.subscriberKey) {
    predicates.push("delivery.subscriber_key=?");
    values.push(query.subscriberKey);
  }
  if (query.eventId) {
    predicates.push("delivery.event_id=?");
    values.push(query.eventId);
  }
  if (query.status) {
    predicates.push("delivery.status=?");
    values.push(query.status);
  }
}

function appendCursor(predicates: string[], values: unknown[], cursor: string | undefined) {
  if (!cursor) return;
  const separator = cursor.indexOf("~");
  const createdAt = separator > 0 ? cursor.slice(0, separator) : "";
  const id = separator > 0 ? cursor.slice(separator + 1) : "";
  if (!createdAt || !id || id.includes("~")) throw new TypeError("Invalid Event cursor");
  predicates.push("(delivery.created_at<? or (delivery.created_at=? and delivery.id<?))");
  values.push(createdAt, createdAt, id);
}

function recordCursor(row: Record<string, unknown>) {
  return `${row.created_at}~${row.id}`;
}

function parseJson(value: unknown) {
  try {
    return JSON.parse(String(value));
  } catch {
    return null;
  }
}

function nullableString(value: unknown) {
  return value === undefined || value === null ? null : String(value);
}

function placeholders(count: number) {
  return Array.from({ length: count }, () => "?").join(",");
}

function chunk<T>(items: readonly T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function appOf(ctx: RequestContext) {
  return ctx.app as EventApp;
}

function requireAdmin(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
}

function failEvent(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof TypeError || error instanceof SyntaxError) {
    ctx.fail(400, "event_validation_failed", error.message);
  }
  throw error;
}

export async function retryEventDelivery(app: AppContext, deliveryId: string) {
  const eventApp = app as EventApp;
  const database = await eventApp.database();
  const result = await replayDeliveries(database, { statuses: ["dead_letter", "unknown_outcome"], deliveryId });
  const wake = result.replayed ? await wakeReplayedDeliveries(database, eventApp, result.replayToken) : { dispatched: 0, dispatchFailed: 0, waiting: 0 };
  return { replayed: result.replayed, ...wake };
}
