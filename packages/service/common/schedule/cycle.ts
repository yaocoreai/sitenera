import { expr } from "@platform/database/expression.ts";
import { orm } from "@platform/database/builder.ts";
import { detailText, errorText, log } from "@platform/log/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { ScheduleDefinition } from "./definition.ts";
import type { JobDefinition } from "../queue/service.ts";
import type { EventSubscriberDefinition } from "../event/service.ts";
import {
  readyEventDeliveryCountQuery,
  dispatchReadyEventDeliveries,
  recoverStaleEventDeliveries,
} from "../event/service.ts";
import type { createBackgroundDispatcher } from "../queue/service.ts";
import type { BackgroundPersistenceDependencies } from "../queue/service.ts";
import { isReadablePersistedInstant } from "./sync.ts";
import { runPersistedSchedule } from "./service.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import { expireDueJobs } from "../queue/service.ts";
import {
  backgroundRecoverableScheduleFirst,
  backgroundStaleLease,
  normalizeTimestamp,
  observedBackgroundAttempt,
  storedReplaySafety,
} from "../queue/service.ts";
import {
  readyQueueJobsQuery,
  dispatchReadyQueueJobs,
  recoverStaleQueueJobs,
} from "../queue/service.ts";
import { BACKGROUND_SCHEDULE_MAX_ATTEMPTS } from "../queue/service.ts";
import type { BackgroundCycleResult, BackgroundDrainControl } from "./contracts.ts";

const MAX_CYCLE_BATCH = 100;
const SCHEDULE_CONCURRENCY = 8;
const eventFirstTransports = new WeakSet<object>();

export async function runBackgroundCycle(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    resolveSchedule(key: string): Promise<ScheduleDefinition | undefined>;
    resolveJob(key: string): Promise<JobDefinition | undefined>;
    resolveSubscriber(
      key: string,
    ): Promise<EventSubscriberDefinition | undefined>;
    now?: string;
    scheduleThrough?: string;
    limit?: number;
    maxPasses?: number;
    skipSchedules?: boolean;
    catchupOnly?: boolean;
    recoverStale?: boolean;
    signal?: AbortSignal;
    drain?: BackgroundDrainControl;
    dispatcher: ReturnType<typeof createBackgroundDispatcher>;
  }>,
): Promise<BackgroundCycleResult> {
  const database = await input.dependencies.getDatabase(),
    now = normalizeTimestamp(
      input.now ?? new Date().toISOString(),
      "Background cycle time",
    ),
    scheduleThrough = input.scheduleThrough === undefined
      ? now
      : normalizeTimestamp(input.scheduleThrough, "Schedule cutoff"),
    limit = Math.min(
      MAX_CYCLE_BATCH,
      Math.max(1, input.limit ?? MAX_CYCLE_BATCH),
    ),
    maxPasses = Math.min(20, Math.max(1, Math.trunc(input.maxPasses ?? 1)));
  const drain: BackgroundDrainControl = input.drain ?? {
    failedQueueKeys: new Set<string>(),
    stop: { current: false },
  };
  if (!drainStopped(drain)) {
    await expireDueJobs(database, now, limit);
  }
  const cleaned = { jobs: 0, events: 0, schedules: 0 };
  let schedulesClaimed = 0,
    schedulesDispatched = 0,
    schedulesFailed = 0;
  let scheduleSlots =
    input.skipSchedules || input.catchupOnly || drainStopped(drain) ? 0 : limit;
  let scheduleCursor: { at: string; key: string } | undefined;
  let schedulePage = 0;
  let scheduleLimited = false;
  while (scheduleSlots > 0 && !scheduleLimited && !input.signal?.aborted && !drainStopped(drain)) {
    const db = orm(database);
    const page = await runBackgroundStep(
      () => (scheduleCursor ? db
        .table("schedule_definitions")
        .selectRaw("schedule_key,revision,next_run_at,interval_seconds")
        .whereRaw(
          "enabled=1 and next_run_at<=? and (next_run_at>? or (next_run_at=? and schedule_key>?))",
        )
        .orderByRaw("next_run_at,schedule_key")
        .limitRaw("?") : db
          .table("schedule_definitions")
          .selectRaw("schedule_key,revision,next_run_at,interval_seconds")
          .whereRaw("enabled=1 and next_run_at<=?")
          .orderByRaw("next_run_at,schedule_key")
          .limitRaw("?")).statement()
        .bind(
          ...(scheduleCursor
            ? [scheduleThrough, scheduleCursor.at, scheduleCursor.at, scheduleCursor.key, scheduleSlots]
            : [scheduleThrough, scheduleSlots]),
        )
        .all<{
          schedule_key: string;
          revision: number;
          next_run_at: string;
          interval_seconds: number;
        }>(),
      "schedule",
      "scan-limited",
      schedulePage++,
      drain,
    );
    if (!page) {
      scheduleLimited = true;
      break;
    }
    const due = page.results;
    if (!due.length) break;
    const runnable: Array<{
      row: (typeof due)[number];
      schedule: ScheduleDefinition;
    }> = [];
    for (const row of due) {
      scheduleCursor = { at: row.next_run_at, key: row.schedule_key };
      if (input.signal?.aborted || drainStopped(drain)) break;
      if (!isReadablePersistedInstant(row.next_run_at)) {
        const repaired = await runBackgroundStep(
          () => disableScheduleClock(database, row, now),
          "schedule",
          "clock-repair-limited",
          schedulePage - 1,
          drain,
          { schedule: row.schedule_key, scheduledAt: row.next_run_at },
        );
        if (!repaired) {
          scheduleLimited = true;
          break;
        }
        continue;
      }
      const resolvedSchedule = await tryResolveDefinition(
        "schedule",
        row.schedule_key,
        () => input.resolveSchedule(row.schedule_key),
      );
      if (!resolvedSchedule.ok) continue;
      const schedule = resolvedSchedule.value;
      if (!schedule || (schedule.revision ?? 1) !== Number(row.revision)) continue;
      runnable.push({ row, schedule });
    }
    await mapBounded(runnable, SCHEDULE_CONCURRENCY, async ({ row, schedule }) => {
      if (scheduleLimited || input.signal?.aborted || drainStopped(drain)) return;
      let charged = false;
      let claimedHere = false;
      try {
        const run = await runPersistedSchedule({
          dependencies: input.dependencies,
          schedule,
          scheduledAt: row.next_run_at,
          traceId: `schedule:${row.schedule_key}:${row.next_run_at}`,
          triggerSource: "cron",
          requireDueClock: true,
          dispatcher: input.dispatcher,
          reportClaim() {
            claimedHere = true;
            schedulesClaimed += 1;
          },
          reportCleanup(counts) {
            cleaned.jobs += counts.jobs;
            cleaned.events += counts.events;
            cleaned.schedules += counts.schedules;
          },
          signal: input.signal,
        });
        if (!run.accepted && (run.status === "running" || run.status === "missing")) return;
        scheduleSlots -= 1;
        charged = true;
        if (run.accepted) {
          schedulesDispatched += 1;
          await advanceSchedule(database, row, scheduleThrough, now);
        } else if (
          run.status === "completed" ||
          run.status === "unknown_outcome" ||
          run.status === "failed"
        ) {
          if (run.status === "failed" && claimedHere) schedulesFailed += 1;
          await advanceSchedule(database, row, scheduleThrough, now);
        }
      } catch (error) {
        if (isWorkersPlatformLimitError(error)) {
          scheduleLimited = true;
          drain.stop.current = true;
        }
        if (!charged) {
          scheduleSlots -= 1;
          schedulesFailed += 1;
        }
        if (charged || !claimedHere) {
          log.error({
            module: "schedule",
            feature: charged ? "advance" : "claim",
            message: `schedule=${row.schedule_key} scheduledAt=${row.next_run_at}`,
            error,
          });
        }
      }
    });
  }
  const recovered = scheduleLimited || (input.catchupOnly && !input.recoverStale)
    ? { queue: 0, events: 0, platformLimited: scheduleLimited }
    : await drainRecoverStale(
        database,
        now,
        limit,
        maxPasses,
        {
          resolveJob: input.resolveJob,
          resolveSubscriber: input.resolveSubscriber,
          resolveSchedule: input.resolveSchedule,
        },
        input.signal,
        drain,
      );
  const caughtUp = recovered.platformLimited
    ? { queue: { dispatched: 0, failed: 0 }, events: { dispatched: 0, failed: 0 }, interrupted: true }
    : await drainCatchup(
        input.dependencies,
        input.now === undefined ? undefined : now,
        limit,
        maxPasses,
        input.signal,
        drain,
      );
  const queue = caughtUp.queue;
  const events = caughtUp.events;
  const dispatchQueues = input.dependencies.dispatchQueueKeys?.filter((key) =>
    !drain.failedQueueKeys.has(key),
  );
  let backlog;
  if (!caughtUp.interrupted) {
    try {
      backlog = await readBackgroundBacklog(
        database,
        input.now === undefined ? new Date().toISOString() : now,
        dispatchQueues,
        input.scheduleThrough === undefined ? undefined : scheduleThrough,
      );
    } catch (error) {
      if (!isWorkersPlatformLimitError(error)) throw error;
      drain.stop.current = true;
      log.warn({
        module: "schedule",
        feature: "backlog-unavailable",
        message: detailText({ reason: "platform_limit", scheduleThrough }),
        error: errorText(error),
      });
    }
  }
  const result = {
    ...(backlog ? {} : { backlogUnavailable: true as const }),
    schedulesClaimed,
    schedulesDispatched,
    schedulesFailed,
    schedulesOverdue: Number(backlog?.overdue ?? 0),
    eventsRecovered: recovered.events,
    eventsDispatched: events.dispatched,
    eventsDispatchFailed: events.failed,
    eventsReady: Number(backlog?.events_ready ?? 0),
    queueRecovered: recovered.queue,
    queueDispatched: queue.dispatched,
    queueDispatchFailed: queue.failed,
    queueReady: Number(backlog?.jobs_ready ?? 0),
    queueOldestReadyAt: backlog?.oldest ?? null,
    jobsCleaned: cleaned.jobs,
    eventsCleaned: cleaned.events,
    schedulesCleaned: cleaned.schedules,
  };
  if (Object.values(result).some((value) => typeof value === "number" && value > 0)) {
    log.info({ module: "schedule", feature: "cycle", message: detailText(result) });
  }
  return result;
}

export function readBackgroundBacklog(
  database: Database,
  now: string,
  queueKeys?: readonly string[],
  scheduleThrough = now,
) {
  const overdue = orm(database).table("schedule_definitions")
    .count().where("enabled", 1).where("next_run_at", "<=", scheduleThrough);
  return readyQueueJobsQuery(database, now, queueKeys)
    .project(
      { expression: expr.aggregate("count"), as: "jobs_ready" },
      { expression: expr.aggregate("min", expr.col("available_at")), as: "oldest" },
      { expression: readyEventDeliveryCountQuery(database, now, queueKeys).scalar(), as: "events_ready" },
      { expression: overdue.scalar(), as: "overdue" },
    )
    .first<{ jobs_ready: number; oldest: string | null; events_ready: number; overdue: number }>();
}

async function advanceSchedule(
  database: Database,
  row: Readonly<{
    schedule_key: string;
    revision: number;
    next_run_at: string;
    interval_seconds: number;
  }>,
  scheduleThrough: string,
  now: string,
) {
  const next = nextScheduleAt(row.next_run_at, row.interval_seconds, scheduleThrough);
  if (!next) {
    await disableScheduleClock(database, row, now);
    return;
  }
  const db = orm(database);
  await db
    .table("schedule_definitions")
    .where("schedule_key", row.schedule_key)
    .where("revision", row.revision)
    .where("next_run_at", row.next_run_at)
    .update({ last_scheduled_at: next.scheduledAt, next_run_at: next.next, updated_at: now })
    .run();
}

function disableScheduleClock(
  database: Database,
  row: Readonly<{ schedule_key: string; revision: number; next_run_at: string }>,
  now: string,
) {
  return orm(database)
    .table("schedule_definitions")
    .where("schedule_key", row.schedule_key)
    .where("revision", row.revision)
    .where("next_run_at", row.next_run_at)
    .update({ enabled: 0, updated_at: now })
    .run();
}

async function tryResolveDefinition<T>(
  kind: string,
  key: string,
  resolve: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await resolve() };
  } catch (error) {
    log.error({ module: kind, feature: "resolve", message: key, error: errorText(error) });
    return { ok: false };
  }
}

function nextScheduleAt(
  scheduledAt: string,
  intervalSeconds: number,
  now: string,
) {
  const intervalMs = Number(intervalSeconds) * 1_000;
  const scheduledMs = Date.parse(scheduledAt);
  const nowMs = Date.parse(now);
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs <= 0 ||
    !Number.isFinite(scheduledMs) ||
    !Number.isFinite(nowMs)
  )
    return undefined;
  const elapsedIntervals = Math.floor(
    Math.max(0, nowMs - scheduledMs) / intervalMs,
  );
  const nextMs = scheduledMs + (elapsedIntervals + 1) * intervalMs;
  const next = new Date(nextMs);
  if (!Number.isFinite(next.getTime())) return undefined;
  return { scheduledAt, next: next.toISOString() };
}

const recoverableScheduleFirst = backgroundRecoverableScheduleFirst;

const staleLease = backgroundStaleLease;

async function recoverStaleScheduleRuns(
  database: Database,
  now: string,
  limit: number,
  resolveSchedule: (key: string) => Promise<ScheduleDefinition | undefined>,
) {
  const db = orm(database);
  const schedules = (
    await db
      .table("schedule_runs")
      .selectRaw("id,schedule_key,attempt_count,current_attempt_id,attempt_replay_safety,replay_safety_attempt_id")
      .whereRaw(`status='running' and ${staleLease}`)
      .orderByRaw(`${recoverableScheduleFirst},updated_at,id`)
      .limitRaw("?")
      .statement(now, limit)
      .all<{
        id: string;
        schedule_key: string;
        attempt_count: number;
        current_attempt_id: string | null;
        attempt_replay_safety: string | null;
        replay_safety_attempt_id: string | null;
      }>()
  ).results;
  const scheduleStatements: ReturnType<Database["prepare"]>[] = [];
  for (const row of schedules) {
    let replaySafety = storedReplaySafety(row.attempt_replay_safety);
    if (row.current_attempt_id == null || row.current_attempt_id !== row.replay_safety_attempt_id) {
      const resolved = await tryResolveDefinition("schedule", row.schedule_key, () =>
        resolveSchedule(row.schedule_key),
      );
      if (!resolved.ok) continue;
      replaySafety = resolved.value?.replaySafety ?? "manual";
    }
    const db = orm(database);
    const observed = observedBackgroundAttempt(row.current_attempt_id);
    scheduleStatements.push(
      db
        .table("schedule_runs")
        .updateRaw(
          "status=?,error_message='Stale execution recovered',current_attempt_id=null,lease_until=null,updated_at=?",
        )
        .whereRaw(`id=? and status='running' and ${observed.predicate} and ${staleLease}`)
        .statement(
          replaySafety === "manual"
            ? "unknown_outcome"
            : Number(row.attempt_count) >= BACKGROUND_SCHEDULE_MAX_ATTEMPTS
              ? "failed"
              : "consume_failed",
          now,
          row.id,
          ...observed.bindings,
          now,
        ),
    );
  }
  const results = scheduleStatements.length ? await database.batch(scheduleStatements) : [];
  return {
    recovered: results.reduce((total, result) => total + Number(result.rowsWritten ?? 0), 0),
    selected: schedules.length,
  };
}


async function drainRecoverStale(
  database: Database,
  now: string,
  limit: number,
  maxPasses: number,
  resolve: Readonly<{
    resolveJob(key: string): Promise<JobDefinition | undefined>;
    resolveSubscriber(
      key: string,
    ): Promise<EventSubscriberDefinition | undefined>;
    resolveSchedule(key: string): Promise<ScheduleDefinition | undefined>;
  }>,
  signal?: AbortSignal,
  drain?: BackgroundDrainControl,
) {
  const progress = { queue: 0, event: 0, schedule: 0 };
  const steps = [
    { name: "queue", run: () => recoverStaleQueueJobs(database, now, limit, resolve.resolveJob) },
    { name: "event", run: () => recoverStaleEventDeliveries(database, now, limit, resolve.resolveSubscriber) },
    { name: "schedule", run: () => recoverStaleScheduleRuns(database, now, limit, resolve.resolveSchedule) },
  ] as const;
  let platformLimited = false;
  for (let pass = 0; pass < maxPasses && !signal?.aborted && !platformLimited; pass += 1) {
    if (drainStopped(drain)) break;
    let saturated = false;
    let recovered = 0;
    for (const step of steps) {
      if (drainStopped(drain) || signal?.aborted) break;
      const result = await runBackgroundStep(step.run, step.name, "recovery-limited", pass, drain);
      if (!result) {
        platformLimited = true;
        break;
      }
      progress[step.name] += result.recovered;
      recovered += result.recovered;
      saturated ||= result.selected >= limit;
    }
    if (!saturated || recovered === 0) break;
  }
  return { queue: progress.queue, events: progress.event, platformLimited };
}

async function drainCatchup(
  dependencies: BackgroundPersistenceDependencies,
  now: string | undefined,
  limit: number,
  maxPasses: number,
  signal?: AbortSignal,
  drain?: BackgroundDrainControl,
) {
  const queue = {
    name: "queue",
    run: () => dispatchReadyQueueJobs(dependencies, now, limit, signal, drain),
    progress: { dispatched: 0, failed: 0 },
    open: true,
    previousProgress: false,
  };
  const events = {
    name: "event",
    run: () => dispatchReadyEventDeliveries(dependencies, now ?? new Date().toISOString(), limit, signal, drain),
    progress: { dispatched: 0, failed: 0 },
    open: true,
    previousProgress: false,
  };
  const transport = dependencies.getQueueTransport();
  const eventFirst = transport.availableCatchupSlots !== undefined && eventFirstTransports.has(transport);
  const steps = eventFirst ? [events, queue] : [queue, events];
  let interrupted = false;
  for (let pass = 0; pass < maxPasses && !signal?.aborted && !interrupted && (queue.open || events.open); pass += 1) {
    if (drainStopped(drain)) break;
    for (const module of steps) {
      if (drainStopped(drain) || signal?.aborted) break;
      if (!module.open) continue;
      const step = await runBackgroundStep(module.run, module.name, "catchup-limited", pass, drain);
      if (!step) {
        interrupted = true;
        break;
      }
      module.progress.dispatched += step.dispatched;
      module.progress.failed += step.failed;
      if (step.interrupted) {
        interrupted = true;
        break;
      }
      const progress = step.dispatched + step.failed > 0;
      module.open = step.saturated && !drainStopped(drain) && (progress || module.previousProgress);
      module.previousProgress = progress;
    }
  }
  if (transport.availableCatchupSlots && queue.progress.dispatched + events.progress.dispatched > 0) {
    if (eventFirst) eventFirstTransports.delete(transport);
    else eventFirstTransports.add(transport);
  }
  return {
    queue: queue.progress,
    events: events.progress,
    interrupted,
  };
}

async function runBackgroundStep<TResult>(
  run: () => Promise<TResult>,
  module: string,
  feature: string,
  pass: number,
  drain?: BackgroundDrainControl,
  details?: { schedule: string; scheduledAt: string },
): Promise<TResult | undefined> {
  try {
    return await run();
  } catch (error) {
    if (!isWorkersPlatformLimitError(error)) throw error;
    if (drain) drain.stop.current = true;
    log.warn({ module, feature, message: detailText({ pass: pass + 1, ...details }), error });
    return undefined;
  }
}

function drainStopped(drain?: BackgroundDrainControl) {
  if (!drain) return false;
  if (drain.stop.current) return true;
  return drain.drainUntilMs !== undefined && Date.now() >= drain.drainUntilMs;
}

async function mapBounded<T>(
  items: readonly T[],
  concurrency: number,
  run: (item: T) => Promise<void>,
) {
  if (!items.length) return;
  let cursor = 0;
  const workers = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (cursor < items.length) {
        const item = items[cursor];
        cursor += 1;
        if (item === undefined) break;
        await run(item);
      }
    }),
  );
}
