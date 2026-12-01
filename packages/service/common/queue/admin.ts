import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { readHostBackgroundHeartbeatSeconds, readOptionalEnvironmentFlag } from "@platform/environment/read.ts";
import { BACKGROUND_DISPATCH_STALE_MS } from "@platform/queue/timing.ts";
import type { AppContext } from "../app/context.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Coordination } from "@platform/coordination/contracts.ts";
import type { RequestContext } from "../route/controller.ts";
import type { Queue } from "./model/contracts.ts";
import { backgroundStaleDispatch, normalizeTimestamp, unreadableInstant } from "./instant.ts";
import { queueJobActiveDedupePredicate } from "./model/sql.ts";
import { queueValidator } from "./validator.ts";

type QueueApp = AppContext & {
  database(): Promise<Database>;
  queue(): Promise<Queue>;
  coordination(): Promise<Coordination>;
};

const wakeLimit = 100;
const cancelReason = "Cancelled from the Queue admin";
const cancellableStatuses = [
  "recorded",
  "dispatching",
  "dispatched",
  "running",
] as const;

const jobColumns = [
  "id",
  "queue_key",
  "job_key",
  "payload",
  "payload_version",
  "status",
  "dedupe_key",
  "idempotency_key",
  "intent_fingerprint",
  "run_at",
  "available_at",
  "not_after",
  "retry_limit",
  "parent_job_id",
  "attempt_count",
  "current_attempt_id",
  "trace_id",
  "dispatched_at",
  "completed_at",
  "lease_until",
  "error_message",
  "created_at",
  "updated_at",
].join(",");

export async function readAdminQueueRegistry(ctx: RequestContext) {
  requireAdmin(ctx);
  try {
    const queue = await appOf(ctx).queue();
    return ctx.json(queue.describe());
  } catch (error) {
    failQueue(ctx, error);
  }
}

export async function readAdminQueueRuntime(ctx: RequestContext) {
  requireAdmin(ctx);
  try {
    const app = appOf(ctx);
    return ctx.json(await readRuntime(app, await app.database()));
  } catch (error) {
    failQueue(ctx, error);
  }
}

export async function listAdminQueueJobs(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(queueValidator.list, ctx.query, "query");
  try {
    return ctx.json(await listJobs(await appOf(ctx).database(), query));
  } catch (error) {
    failQueue(ctx, error);
  }
}

export async function readAdminQueueJob(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(queueValidator.read, ctx.query, "query");
  try {
    const value = await readJob(await appOf(ctx).database(), query.jobId);
    if (!value) ctx.fail(404, "queue_job_not_found", "Queue job not found");
    return ctx.json(value);
  } catch (error) {
    failQueue(ctx, error);
  }
}

export async function replayAdminQueueJobs(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(queueValidator.replay, ctx.body ?? {}, "body");
  try {
    const app = appOf(ctx);
    const database = await app.database();
    const replayed = await replayJobs(database, body);
    const woken = replayed.replayed > 0
      ? await wakeReplayedJobs(database, app, replayed.replayToken)
      : { dispatched: 0, dispatchFailed: 0, waiting: 0 };
    return ctx.json({
      replayed: replayed.replayed,
      dispatched: woken.dispatched,
      dispatchFailed: woken.dispatchFailed,
      waiting: woken.waiting,
    });
  } catch (error) {
    failQueue(ctx, error);
  }
}

export async function cancelAdminQueueJobs(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(queueValidator.cancel, ctx.body ?? {}, "body");
  try {
    return ctx.json(await cancelJobs(await appOf(ctx).database(), body.jobIds));
  } catch (error) {
    failQueue(ctx, error);
  }
}

async function listJobs(
  database: Database,
  query: Readonly<{
    queueKey?: string;
    jobKey?: string;
    status?: string;
    view?: "verification";
    createdFrom?: string;
    cursor?: string;
    limit: number;
  }>,
) {
  const verification = query.view === "verification";
  const predicates: string[] = [];
  const values: unknown[] = [];
  appendEquals(predicates, values, "queue_key", query.queueKey);
  appendEquals(predicates, values, "job_key", query.jobKey);
  appendEquals(predicates, values, "status", query.status);
  if (query.createdFrom) {
    predicates.push("created_at>=?");
    values.push(normalizeTimestamp(query.createdFrom, "Queue creation time"));
  }
  const statsPredicates = [...predicates];
  const statsValues = [...values];
  appendCursor(predicates, values, query.cursor, verification && database.dialect !== "mysql");
  const where = predicates.length ? ` where ${predicates.join(" and ")}` : "";
  const db = orm(database);
  const rows = (
    await db
      .table(fromExpression(`queue_job_records${where}`))
      .selectRaw(verification ? "id,trace_id,status,created_at" : jobColumns)
      .orderByRaw("created_at desc,id desc")
      .limitRaw("?")
      .statement(...values, query.limit + 1)
      .all<Record<string, unknown>>()
  ).results;
  const page = rows.slice(0, query.limit);
  return {
    items: verification ? page.map(row => ({
      id: String(row.id),
      traceId: nullableString(row.trace_id),
      status: String(row.status),
      createdAt: String(row.created_at),
    })) : page.map(mapJob),
    ...(rows.length > query.limit ? { nextCursor: recordCursor(page.at(-1)!) } : {}),
    limit: query.limit,
    ...(verification ? {} : { stats: await readStats(database, statsPredicates, statsValues) }),
  };
}

async function readJob(database: Database, id: string) {
  const db = orm(database);
  const job = await db
    .table("queue_job_records")
    .selectRaw(jobColumns)
    .whereRaw("id=?")
    .statement(id)
    .first<Record<string, unknown>>();
  if (!job) return undefined;
  const attempts = (
    await db
      .table("queue_job_attempts")
      .select("id", "job_id", "status", "started_at", "finished_at", "error_message")
      .where("job_id", id)
      .orderBy("started_at", "desc")
      .orderBy("id", "desc")
      .limit(100)
      .getResult<Record<string, unknown>>()
  ).results;
  return { job: mapJob(job), attempts: attempts.map(mapAttempt) };
}

async function replayJobs(
  database: Database,
  input: Readonly<{
    statuses: readonly string[];
    jobId?: string;
    queueKey?: string;
    jobKey?: string;
  }>,
) {
  const placeholders = input.statuses.map(() => "?").join(",");
  const predicates = [`status in (${placeholders})`];
  const peerPredicates = [`peer.status in (${placeholders})`];
  const values: unknown[] = [...input.statuses];
  const peerValues: unknown[] = [...input.statuses];
  if (input.jobId) {
    predicates.push("id=?");
    peerPredicates.push("peer.id=?");
    values.push(input.jobId);
    peerValues.push(input.jobId);
  }
  if (input.queueKey) {
    predicates.push("queue_key=?");
    peerPredicates.push("peer.queue_key=?");
    values.push(input.queueKey);
    peerValues.push(input.queueKey);
  }
  if (input.jobKey) {
    predicates.push("job_key=?");
    peerPredicates.push("peer.job_key=?");
    values.push(input.jobKey);
    peerValues.push(input.jobKey);
  }
  const group = (alias: string) => `${alias}.queue_key=candidate.queue_key and ${alias}.job_key=candidate.job_key and ${alias}.dedupe_key=candidate.dedupe_key and ${alias}.id<>candidate.id`;
  const newest = input.jobId ? "" : ` and not exists (select 1 from queue_job_records peer where ${group("peer")} and ${peerPredicates.join(" and ")} and (peer.updated_at>candidate.updated_at or (peer.updated_at=candidate.updated_at and peer.id>candidate.id)))`;
  const eligible = `select distinct candidate.id from queue_job_records candidate where ${predicates.join(" and ")}
    and (candidate.dedupe_key is null or (not exists (select 1 from queue_job_records active where ${group("active")} and ${queueJobActiveDedupePredicate})${newest}))`;
  const now = new Date().toISOString();
  const replayToken = crypto.randomUUID();
  const db = orm(database);
  const [result] = await database.batch([
    db
      .table("queue_job_records")
      .updateRaw(
        "status='recorded',attempt_count=0,available_at=?,not_after=case when not_after is not null and not_after<=? then null else not_after end,error_message=null,dispatch_claim_id=?,current_attempt_id=null,lease_until=null,updated_at=?",
      )
      .whereRaw(`status in (${placeholders}) and id in (select eligible.id from (${eligible}) eligible)`)
      .statement(now, now, replayToken, now, ...input.statuses, ...values, ...(input.jobId ? [] : peerValues)),
    db
      .table("queue_job_attempts")
      .where(
        expr.all(
          expr.eq(expr.col("status"), "interrupted"),
          db
            .table("queue_job_records")
            .project(expr.number(1))
            .where(
              expr.all(
                expr.eq(expr.col("id"), expr.col("queue_job_attempts.job_id")),
                expr.eq(expr.col("dispatch_claim_id"), replayToken),
              ),
            )
            .exists(),
        ),
      )
      .update({
        status: "superseded",
        finished_at: expr.coalesce(expr.col("finished_at"), now),
        updated_at: now,
      })
      .statement(),
  ]);
  return { replayed: Number(result?.rowsWritten ?? 0), replayToken };
}

async function wakeReplayedJobs(database: Database, app: QueueApp, replayToken: string) {
  const db = orm(database);
  const marked = await db
    .table("queue_job_records")
    .count("count")
    .where("status", "recorded")
    .where("dispatch_claim_id", replayToken)
    .first<{ count: number }>();
  const rows = (
    await db
      .table("queue_job_records")
      .select("id", "trace_id")
      .where("status", "recorded")
      .where("dispatch_claim_id", replayToken)
      .orderBy("created_at")
      .orderBy("id")
      .limit(wakeLimit)
      .getResult<{ id: string; trace_id: string | null }>()
  ).results;
  await db
    .table("queue_job_records")
    .where("dispatch_claim_id", replayToken)
    .update({ dispatch_claim_id: null })
    .run();
  const total = Number(marked?.count ?? 0);
  let queue: Queue;
  try {
    queue = await app.queue();
  } catch {
    return { dispatched: 0, dispatchFailed: 0, waiting: total };
  }
  let dispatched = 0;
  let dispatchFailed = 0;
  let waiting = Math.max(0, total - rows.length);
  for (const row of rows) {
    try {
      const result = await queue.wake({
        jobId: row.id,
        traceId: row.trace_id ?? crypto.randomUUID(),
      });
      if (result.dispatchOutcome === "accepted" ||
          (result.dispatchOutcome === undefined && result.status === "dispatched")) dispatched += 1;
      else if (result.dispatchOutcome === "unconfirmed" ||
          (result.dispatchOutcome === undefined && result.status === "dispatch_failed")) dispatchFailed += 1;
      else if (
        result.status === "recorded" ||
        result.status === "dispatching" ||
        result.status === "consume_failed"
      ) {
        waiting += 1;
      }
    } catch {
      dispatchFailed += 1;
    }
  }
  return { dispatched, dispatchFailed, waiting };
}

async function cancelJobs(database: Database, jobIds: readonly string[]) {
  const now = new Date().toISOString();
  const statusPlaceholders = cancellableStatuses.map(() => "?").join(",");
  const statements = [];
  for (let offset = 0; offset < jobIds.length; offset += 80) {
    const chunk = jobIds.slice(offset, offset + 80);
    const idPlaceholders = chunk.map(() => "?").join(",");
    const db = orm(database);
    statements.push(db
      .table("queue_job_records")
      .updateRaw(
        "status='cancelled',dispatch_claim_id=null,current_attempt_id=null,lease_until=null,completed_at=coalesce(completed_at,?),cleanup_due_at=?,error_message=?,updated_at=?",
      )
      .whereRaw(`id in (${idPlaceholders}) and status in (${statusPlaceholders})`)
      .statement(now, now, cancelReason, now, ...chunk, ...cancellableStatuses),
    db
      .table("queue_job_attempts")
      .updateRaw("status='cancelled',finished_at=coalesce(finished_at,?),updated_at=?")
      .whereRaw(
        `status in ('running','interrupted') and job_id in (${idPlaceholders}) and exists (select 1 from queue_job_records where id=queue_job_attempts.job_id and status='cancelled' and error_message=? and updated_at=?)`,
      )
      .statement(now, now, ...chunk, cancelReason, now));
  }
  const results = await database.batch(statements);
  return { cancelled: results.reduce((sum, result, index) => sum + (index % 2 === 0 ? Number(result?.rowsWritten ?? 0) : 0), 0) };
}

async function readRuntime(app: QueueApp, database: Database) {
  const now = new Date().toISOString();
  const windowMs = readHostBackgroundHeartbeatSeconds(app.platform.environment) * 2 * 1_000;
  const recentAfter = new Date(Date.parse(now) - windowMs).toISOString();
  const staleDispatchBefore = new Date(Date.parse(now) - BACKGROUND_DISPATCH_STALE_MS).toISOString();
  const db = orm(database);
  const ready = await db
    .table("queue_job_records")
    .selectRaw(
      `count(*) as ready, min(case when ${unreadableInstant("available_at")} then null else available_at end) as oldest`,
    )
    .whereRaw(
      `((status in ('recorded','dispatch_failed','consume_failed') and (available_at<=? or ${unreadableInstant("available_at")})) or (status in ('dispatching','dispatched') and available_at<=?)) and (not_after is null or not_after>?)`,
    )
    .statement(now, now, now)
    .first<{ ready: number; oldest: string | null }>();
  const leased = await db
    .table("queue_job_records")
    .selectRaw("count(*) as count")
    .whereRaw(`status='running' and lease_until>? and not ${unreadableInstant("lease_until")}`)
    .statement(now)
    .first<{ count: number }>();
  const stuck = await db
    .table("queue_job_records")
    .selectRaw("count(*) as count")
    .whereRaw(
      `(status='running' and (lease_until is null or lease_until<=? or ${unreadableInstant("lease_until")})) or ((${backgroundStaleDispatch} or (status in ('recorded','dispatch_failed','consume_failed') and ${unreadableInstant("available_at")})) and (not_after is null or not_after>?))`,
    )
    .statement(now, staleDispatchBefore, staleDispatchBefore, now)
    .first<{ count: number }>();
  const recent = await db
    .table("queue_job_records")
    .count("count")
    .where("updated_at", ">=", recentAfter)
    .whereIn("status", ["dispatching", "dispatched", "running", "completed"])
    .first<{ count: number }>();
  const readyCount = Number(ready?.ready ?? 0);
  const oldestReadyAt = ready?.oldest ?? null;
  const leasedCount = Number(leased?.count ?? 0);
  const consumer = await readConsumer(app, {
    now,
    windowMs,
    ready: readyCount,
    oldestReadyAt,
    leased: leasedCount,
    stuck: Number(stuck?.count ?? 0),
    recent: Number(recent?.count ?? 0),
  });
  return {
    checkedAt: now,
    ready: readyCount,
    oldestReadyAt,
    running: leasedCount,
    consumer,
  };
}

async function readConsumer(
  app: QueueApp,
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

async function heartbeatActive(app: QueueApp, now: string) {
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

async function readStats(
  database: Database,
  predicates: readonly string[],
  values: readonly unknown[],
) {
  const where = predicates.length ? ` where ${predicates.join(" and ")}` : "";
  const db = orm(database);
  const rows = (
    await db
      .table(fromExpression(`queue_job_records${where}`))
      .selectRaw("status,count(*) as count")
      .groupByRaw("status")
      .statement(...values)
      .all<{ status: string; count: number }>()
  ).results;
  return {
    total: rows.reduce((sum, row) => sum + Number(row.count), 0),
    byStatus: Object.fromEntries(rows.map((row) => [row.status, Number(row.count)])),
  };
}

function mapJob(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    queueKey: String(row.queue_key),
    jobKey: String(row.job_key),
    payload: parsePayload(row.payload),
    payloadVersion: Number(row.payload_version ?? 1),
    status: String(row.status),
    dedupeKey: nullableString(row.dedupe_key),
    idempotencyKey: nullableString(row.idempotency_key),
    intentFingerprint: nullableString(row.intent_fingerprint),
    runAt: String(row.run_at),
    availableAt: String(row.available_at),
    notAfter: nullableString(row.not_after),
    maxAttempts: Number(row.retry_limit),
    parentJobId: nullableString(row.parent_job_id),
    attemptCount: Number(row.attempt_count),
    currentAttemptId: nullableString(row.current_attempt_id),
    traceId: nullableString(row.trace_id),
    dispatchedAt: nullableString(row.dispatched_at),
    completedAt: nullableString(row.completed_at),
    leaseUntil: nullableString(row.lease_until),
    errorMessage: nullableString(row.error_message),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapAttempt(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    ...(row.job_id === undefined || row.job_id === null ? {} : { jobId: String(row.job_id) }),
    status: String(row.status),
    startedAt: String(row.started_at),
    finishedAt: nullableString(row.finished_at),
    errorMessage: nullableString(row.error_message),
  };
}

function appendEquals(
  predicates: string[],
  values: unknown[],
  column: string,
  value: string | undefined,
) {
  if (!value) return;
  predicates.push(`${column}=?`);
  values.push(value);
}

function appendCursor(predicates: string[], values: unknown[], cursor: string | undefined, useTuple: boolean) {
  if (!cursor) return;
  const separator = cursor.indexOf("~");
  const createdAt = separator > 0 ? cursor.slice(0, separator) : "";
  const id = separator > 0 ? cursor.slice(separator + 1) : "";
  if (!createdAt || !id || id.includes("~")) throw new TypeError("Invalid Queue cursor");
  if (useTuple) {
    predicates.push("(created_at,id)<(?,?)");
    values.push(createdAt, id);
    return;
  }
  predicates.push("(created_at<? or (created_at=? and id<?))");
  values.push(createdAt, createdAt, id);
}

function recordCursor(row: Record<string, unknown>) {
  return `${row.created_at}~${row.id}`;
}

function parsePayload(value: unknown) {
  try {
    return JSON.parse(String(value));
  } catch {
    return null;
  }
}

function nullableString(value: unknown) {
  return value === undefined || value === null ? null : String(value);
}

function appOf(ctx: RequestContext) {
  return ctx.app as QueueApp;
}

function requireAdmin(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
}

function failQueue(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof TypeError || error instanceof SyntaxError) {
    ctx.fail(400, "queue_validation_failed", error.message);
  }
  throw error;
}

export async function retryQueueJob(app: AppContext, jobId: string, jobKey: string) {
  const queueApp = app as QueueApp;
  const database = await queueApp.database();
  const result = await replayJobs(database, { statuses: ["dead_letter", "unknown_outcome"], jobId, jobKey });
  const wake = result.replayed ? await wakeReplayedJobs(database, queueApp, result.replayToken) : { dispatched: 0, dispatchFailed: 0, waiting: 0 };
  return { replayed: result.replayed, ...wake };
}
