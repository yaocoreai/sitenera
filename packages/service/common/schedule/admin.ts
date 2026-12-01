import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { readHostBackgroundHeartbeatSeconds, readOptionalEnvironmentFlag } from "@platform/environment/read.ts";
import type { AppContext } from "../app/context.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Coordination } from "@platform/coordination/contracts.ts";
import { unreadableInstant } from "../queue/service.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import { BACKGROUND_SCHEDULE_MAX_ATTEMPTS } from "../queue/service.ts";
import type { RequestContext } from "../route/controller.ts";
import type { Schedule } from "./contracts.ts";
import { computeScheduleCronTiming } from "./sync.ts";
import { scheduleValidator } from "./validator.ts";

type ScheduleApp = AppContext & {
  database(): Promise<Database>;
  coordination(): Promise<Coordination>;
  schedule(): Promise<Schedule>;
};

const replayLimit = 20;

const runColumns = [
  "id",
  "schedule_key",
  "scheduled_at",
  "trigger_source",
  "status",
  "attempt_count",
  "current_attempt_id",
  "lease_until",
  "completed_at",
  "error_message",
  "created_at",
  "updated_at",
].join(",");

export async function readAdminScheduleRegistry(ctx: RequestContext) {
  requireAdmin(ctx);
  try {
    return ctx.json((await appOf(ctx).schedule()).describe());
  } catch (error) {
    failSchedule(ctx, error);
  }
}

export async function readAdminScheduleRuntime(ctx: RequestContext) {
  requireAdmin(ctx);
  try {
    const app = appOf(ctx);
    return ctx.json(await readRuntime(app, await app.database()));
  } catch (error) {
    failSchedule(ctx, error);
  }
}

export async function listAdminScheduleRuns(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(scheduleValidator.list, ctx.query, "query");
  try {
    return ctx.json(await listRuns(await appOf(ctx).database(), query));
  } catch (error) {
    failSchedule(ctx, error);
  }
}

export async function readAdminScheduleRun(ctx: RequestContext) {
  requireAdmin(ctx);
  const query = ctx.parse(scheduleValidator.read, ctx.query, "query");
  try {
    const value = await readRun(await appOf(ctx).database(), query.runId);
    if (!value) ctx.fail(404, "schedule_run_not_found", "Schedule run not found");
    return ctx.json(value);
  } catch (error) {
    failSchedule(ctx, error);
  }
}

export async function updateAdminScheduleClock(ctx: RequestContext) {
  requireAdmin(ctx);
  const { scheduleKey, enabled } = ctx.parse(scheduleValidator.clock, ctx.body ?? {}, "body");
  const app = appOf(ctx);
  const definition = (await app.schedule()).describe().schedules.find(item => item.key === scheduleKey);
  if (!definition) ctx.fail(404, "schedule_not_found", "Schedule not found");
  const now = new Date().toISOString();
  const db = orm(await app.database());
  const clock = () => db.table("schedule_definitions").where("schedule_key", scheduleKey)
    .where("revision", definition.revision);
  const timing = computeScheduleCronTiming(definition.cron, now);
  if (enabled) {
    await clock().where("enabled", 0).update({
      enabled: 1, paused: 0, interval_seconds: timing.intervalSeconds,
      anchor_at: timing.anchorAt, next_run_at: timing.nextRunAt, updated_at: now,
    }).run();
  } else {
    await clock().update({ enabled: 0, paused: 1, updated_at: now }).run();
  }
  const row = await clock().select("enabled").first<{ enabled: number }>();
  if (!row) ctx.fail(409, "schedule_clock_unavailable", "Schedule clock is not synchronized");
  return ctx.json({ enabled: Number(row.enabled) === 1 });
}

export async function triggerAdminScheduleRun(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(scheduleValidator.trigger, ctx.body ?? {}, "body");
  try {
    const schedule = await appOf(ctx).schedule();
    const result = await schedule.trigger({
      schedule: body.scheduleKey,
      scheduledAt: body.scheduledAt ?? new Date().toISOString(),
      triggerSource: "manual",
      traceId: ctx.requestId,
    });
    if (result.accepted) {
      return ctx.json({ accepted: true, runId: result.runId, status: null });
    }
    return ctx.json({ accepted: false, runId: null, status: result.status });
  } catch (error) {
    failSchedule(ctx, error);
  }
}

export async function replayAdminScheduleRuns(ctx: RequestContext) {
  requireAdmin(ctx);
  const body = ctx.parse(scheduleValidator.replay, ctx.body ?? {}, "body");
  try {
    const app = appOf(ctx);
    return ctx.json(await replayRuns(await app.database(), await app.schedule(), body));
  } catch (error) {
    failSchedule(ctx, error);
  }
}

async function listRuns(
  database: Database,
  query: Readonly<{
    scheduleKey?: string;
    status?: string;
    cursor?: string;
    limit: number;
  }>,
) {
  const predicates: string[] = [];
  const values: unknown[] = [];
  appendEquals(predicates, values, "schedule_key", query.scheduleKey);
  appendEquals(predicates, values, "status", query.status);
  const statsPredicates = [...predicates];
  const statsValues = [...values];
  appendCursor(predicates, values, query.cursor);
  const where = predicates.length ? ` where ${predicates.join(" and ")}` : "";
  const db = orm(database);
  const rows = (
    await db
      .table(fromExpression(`schedule_runs${where}`))
      .selectRaw(runColumns)
      .orderByRaw("created_at desc,id desc")
      .limitRaw("?")
      .statement(...values, query.limit + 1)
      .all<Record<string, unknown>>()
  ).results;
  const page = rows.slice(0, query.limit);
  return {
    items: page.map(mapRun),
    ...(rows.length > query.limit ? { nextCursor: recordCursor(page.at(-1)!) } : {}),
    limit: query.limit,
    stats: await readStats(database, "schedule_runs", statsPredicates, statsValues),
  };
}

async function readRun(database: Database, id: string) {
  const db = orm(database);
  const row = await db
    .table("schedule_runs")
    .selectRaw(runColumns)
    .whereRaw("id=?")
    .statement(id)
    .first<Record<string, unknown>>();
  return row ? { run: mapRun(row) } : undefined;
}

async function replayRuns(
  database: Database,
  schedule: Schedule,
  input: Readonly<{
    statuses: readonly string[];
    runId?: string;
    runIds?: readonly string[];
    scheduleKey?: string;
  }>,
) {
  const predicates = [`status in (${input.statuses.map(() => "?").join(",")})`];
  const values: unknown[] = [...input.statuses];
  if (input.runIds?.length) {
    predicates.push(`id in (${input.runIds.map(() => "?").join(",")})`);
    values.push(...input.runIds);
  } else if (input.runId) {
    predicates.push("id=?");
    values.push(input.runId);
  }
  if (input.scheduleKey) {
    predicates.push("schedule_key=?");
    values.push(input.scheduleKey);
  }
  const where = predicates.join(" and ");
  const db = orm(database);
  const counted = await db
    .table("schedule_runs")
    .selectRaw("count(*) as count")
    .whereRaw(where)
    .statement(...values)
    .first<{ count: number }>();
  const rows = (
    await db
      .table("schedule_runs")
      .selectRaw("id,schedule_key,scheduled_at")
      .whereRaw(where)
      .orderByRaw("updated_at,id")
      .limitRaw("?")
      .statement(...values, replayLimit)
      .all<{ id: string; schedule_key: string; scheduled_at: string }>()
  ).results;
  let replayed = 0;
  let skipped = 0;
  let failed = 0;
  let attempted = 0;
  for (const row of rows) {
    attempted += 1;
    try {
      const result = await schedule.trigger({
        schedule: row.schedule_key,
        scheduledAt: row.scheduled_at,
        triggerSource: "manual",
        traceId: crypto.randomUUID(),
      });
      if (result.accepted) replayed += 1;
      else skipped += 1;
    } catch (error) {
      failed += 1;
      if (isWorkersPlatformLimitError(error)) break;
    }
  }
  return {
    replayed,
    skipped,
    failed,
    remaining: Math.max(0, Number(counted?.count ?? 0) - attempted),
    limit: replayLimit,
  };
}

async function readRuntime(app: ScheduleApp, database: Database) {
  const now = new Date().toISOString();
  const windowMs = readHostBackgroundHeartbeatSeconds(app.platform.environment) * 2 * 1_000;
  const recentAfter = new Date(Date.parse(now) - windowMs).toISOString();
  const db = orm(database);
  const overdue = await db
    .table("schedule_definitions")
    .selectRaw(
      `count(*) as ready, min(case when ${unreadableInstant("next_run_at")} then null else next_run_at end) as oldest`,
    )
    .whereRaw(`enabled=1 and (next_run_at<=? or ${unreadableInstant("next_run_at")})`)
    .statement(now)
    .first<{ ready: number; oldest: string | null }>();
  const clocks = await db
    .table("schedule_definitions")
    .project(
      {
        expression: expr.aggregate(
          "sum",
          expr.choose(expr.eq(expr.col("enabled"), expr.number(1)), expr.number(1), expr.number(0)),
        ),
        as: "enabled",
      },
      {
        expression: expr.aggregate(
          "sum",
          expr.choose(expr.eq(expr.col("enabled"), expr.number(1)), expr.number(0), expr.number(1)),
        ),
        as: "disabled",
      },
    )
    .first<{ enabled: number | null; disabled: number | null }>();
  const leased = await db
    .table("schedule_runs")
    .selectRaw("count(*) as count")
    .whereRaw(`status='running' and lease_until>? and not ${unreadableInstant("lease_until")}`)
    .statement(now)
    .first<{ count: number }>();
  const stuckRuns = await db
    .table("schedule_runs")
    .selectRaw("count(*) as count")
    .whereRaw(
      `status='running' and (lease_until is null or lease_until<=? or ${unreadableInstant("lease_until")})`,
    )
    .statement(now)
    .first<{ count: number }>();
  const stuckClocks = await db
    .table("schedule_definitions")
    .selectRaw("count(*) as count")
    .whereRaw(`enabled=1 and ${unreadableInstant("next_run_at")}`)
    .first<{ count: number }>();
  const recent = await db
    .table("schedule_runs")
    .count("count")
    .where("updated_at", ">=", recentAfter)
    .whereIn("status", ["running", "completed"])
    .first<{ count: number }>();
  const definitions = (
    await db
      .table("schedule_definitions")
      .select(
        "schedule_key",
        "revision",
        "enabled",
        "interval_seconds",
        "anchor_at",
        "next_run_at",
        "last_scheduled_at",
        "updated_at",
      )
      .orderBy("schedule_key")
      .getResult<Record<string, unknown>>()
  ).results;
  const overdueCount = Number(overdue?.ready ?? 0);
  const oldestOverdueAt = overdue?.oldest ?? null;
  const running = Number(leased?.count ?? 0);
  const consumer = await readConsumer(app, {
    now,
    windowMs,
    ready: overdueCount,
    oldestReadyAt: oldestOverdueAt,
    leased: running,
    stuck: Number(stuckRuns?.count ?? 0) + Number(stuckClocks?.count ?? 0),
    recent: Number(recent?.count ?? 0),
  });
  return {
    checkedAt: now,
    enabled: Number(clocks?.enabled ?? 0),
    disabled: Number(clocks?.disabled ?? 0),
    overdue: overdueCount,
    oldestOverdueAt,
    running,
    consumer,
    clocks: definitions.map(mapClock),
    stats: await readStats(database, "schedule_runs", [], []),
  };
}

async function readConsumer(
  app: ScheduleApp,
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

async function heartbeatActive(app: ScheduleApp, now: string) {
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
  table: "schedule_runs",
  predicates: readonly string[],
  values: readonly unknown[],
) {
  const where = predicates.length ? ` where ${predicates.join(" and ")}` : "";
  const db = orm(database);
  const rows = (
    await db
      .table(fromExpression(`${table}${where}`))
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

function mapRun(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    scheduleKey: String(row.schedule_key),
    scheduledAt: String(row.scheduled_at),
    triggerSource: String(row.trigger_source),
    status: String(row.status),
    maxAttempts: BACKGROUND_SCHEDULE_MAX_ATTEMPTS,
    attemptCount: Number(row.attempt_count),
    currentAttemptId: nullableString(row.current_attempt_id),
    leaseUntil: nullableString(row.lease_until),
    completedAt: nullableString(row.completed_at),
    errorMessage: nullableString(row.error_message),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapClock(row: Record<string, unknown>) {
  return {
    scheduleKey: String(row.schedule_key),
    revision: Number(row.revision),
    enabled: Number(row.enabled) === 1,
    intervalSeconds: Number(row.interval_seconds),
    anchorAt: String(row.anchor_at),
    nextRunAt: String(row.next_run_at),
    lastScheduledAt: nullableString(row.last_scheduled_at),
    updatedAt: String(row.updated_at),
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

function appendCursor(predicates: string[], values: unknown[], cursor: string | undefined) {
  if (!cursor) return;
  const separator = cursor.indexOf("~");
  const createdAt = separator > 0 ? cursor.slice(0, separator) : "";
  const id = separator > 0 ? cursor.slice(separator + 1) : "";
  if (!createdAt || !id || id.includes("~")) throw new TypeError("Invalid Schedule cursor");
  predicates.push("(created_at<? or (created_at=? and id<?))");
  values.push(createdAt, createdAt, id);
}

function recordCursor(row: Record<string, unknown>) {
  return `${row.created_at}~${row.id}`;
}

function nullableString(value: unknown) {
  return value === undefined || value === null ? null : String(value);
}

function appOf(ctx: RequestContext) {
  return ctx.app as ScheduleApp;
}

function requireAdmin(ctx: RequestContext) {
  const auth = ctx.state.auth;
  if (!auth || auth.audience !== "admin") {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
}

function failSchedule(ctx: RequestContext, error: unknown): never {
  if (error instanceof ServiceFailure) throw error;
  if (error instanceof TypeError || error instanceof SyntaxError) {
    ctx.fail(400, "schedule_validation_failed", error.message);
  }
  throw error;
}
