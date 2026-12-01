import type { Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { log } from "@platform/log/index.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { createBackgroundDispatcher } from "../queue/service.ts";
import { classifyBackgroundError, PermanentBackgroundError } from "../queue/service.ts";
import { backgroundErrorMessage } from "../queue/service.ts";
import type { BackgroundPersistenceDependencies } from "../queue/service.ts";
import {
  BACKGROUND_SCHEDULE_MAX_ATTEMPTS,
  backgroundLeaseUntil,
  ownedRunningAttempt,
} from "../queue/service.ts";
import { normalizeTimestamp } from "../queue/service.ts";
import type { ScheduleDefinition, ScheduleTriggerSource } from "./definition.ts";

export { defineSchedule } from "./definition.ts";
export type { ScheduleDefinition, ScheduleTrigger } from "./definition.ts";
export { defineSchedules } from "./registry.ts";
export type { ScheduleRegistry } from "./registry.ts";
export { cleanCompletedSchedules, completedScheduleCountSource, scheduleCleanupSql } from "./retention.ts";

type BackgroundCycle = typeof import("./cycle.ts").runBackgroundCycle;

export function runBackgroundCycle(input: Parameters<BackgroundCycle>[0]): ReturnType<BackgroundCycle> {
  return import("./cycle.ts").then((loaded) => loaded.runBackgroundCycle(input));
}
import type { ScheduleRunAcceptance } from "./contracts.ts";

type Dispatcher = ReturnType<typeof createBackgroundDispatcher>;

async function persistedScheduleStatus(
  database: Database,
  scheduleKey: string,
  scheduledAt: string,
): Promise<
  | "running"
  | "completed"
  | "unknown_outcome"
  | "failed"
  | "consume_failed"
  | "missing"
> {
  const db = orm(database);
  const existing = await db
    .table("schedule_runs")
    .select("status")
    .where("schedule_key", scheduleKey)
    .where("scheduled_at", scheduledAt)
    .first<{ status: string }>();
  const status = existing?.status;
  if (
    status === "running" ||
    status === "completed" ||
    status === "unknown_outcome" ||
    status === "failed" ||
    status === "consume_failed"
  )
    return status;
  return "missing";
}

async function claimScheduleRun(
  database: Database,
  input: Readonly<{
    runId: string;
    scheduleKey: string;
    scheduleRevision: number;
    scheduledAt: string;
    triggerSource: ScheduleTriggerSource;
    attemptId: string;
    replaySafety: ScheduleDefinition["replaySafety"];
    leaseUntil: string;
    now: string;
    reopen: string;
    requireDueClock?: boolean;
  }>,
) {
  const db = orm(database);
  const clockPredicate = "exists (select 1 from schedule_definitions where schedule_key=? and enabled=1 and next_run_at=? and revision=?)";
  const clockBindings = input.requireDueClock
    ? [input.scheduleKey, input.scheduledAt, input.scheduleRevision]
    : [];
  const reopened = await db
    .table("schedule_runs")
    .updateRaw(
      "status='running',trigger_source=?,attempt_count=case when ?='cron' then attempt_count+1 else 1 end,current_attempt_id=?,attempt_replay_safety=?,replay_safety_attempt_id=?,lease_until=?,error_message=null,updated_at=?",
    )
    .whereRaw(`schedule_key=? and scheduled_at=? and status in ${input.reopen}${input.requireDueClock ? " and " + clockPredicate : ""}`)
    .statement(
      input.triggerSource,
      input.triggerSource,
      input.attemptId,
      input.replaySafety,
      input.attemptId,
      input.leaseUntil,
      input.now,
      input.scheduleKey,
      input.scheduledAt,
      ...clockBindings,
    )
    .run();
  if (reopened.rowsWritten) return true;
  try {
    const inserted = await db.table("schedule_runs").insertUsing(
      ["id", "schedule_key", "scheduled_at", "trigger_source", "status", "attempt_count",
        "current_attempt_id", "attempt_replay_safety", "replay_safety_attempt_id", "lease_until", "created_at", "updated_at"],
      "select ?,?,?,?,'running',1,?,?,?,?,?,?" + (input.requireDueClock ? " where " + clockPredicate : ""),
      input.runId, input.scheduleKey, input.scheduledAt, input.triggerSource,
      input.attemptId, input.replaySafety, input.attemptId, input.leaseUntil, input.now, input.now, ...clockBindings,
    ).statement().run();
    return Number(inserted.rowsWritten) > 0;
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique", "schedule_runs")) return false;
    throw error;
  }
}

export async function runPersistedSchedule(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    dispatcher: Dispatcher;
    schedule: ScheduleDefinition;
    scheduledAt: string;
    traceId: string;
    triggerSource: ScheduleTriggerSource;
    signal?: AbortSignal;
    requireDueClock?: boolean;
    reportCleanup?: import("../queue/context.ts").ScheduleExecutionContext["reportCleanup"];
    reportClaim?: () => void;
  }>,
): Promise<ScheduleRunAcceptance> {
  const scheduledAt = normalizeTimestamp(input.scheduledAt, "Schedule timestamp");
  const database = await input.dependencies.getDatabase();
  const candidateRunId = crypto.randomUUID();
  const attemptId = crypto.randomUUID();
  const now = new Date().toISOString();
  const reopen = input.triggerSource === "cron"
    ? "('consume_failed')"
    : "('failed','consume_failed','unknown_outcome')";
  const claimed = await claimScheduleRun(database, {
    runId: candidateRunId,
    scheduleKey: input.schedule.key,
    scheduleRevision: input.schedule.revision ?? 1,
    scheduledAt,
    triggerSource: input.triggerSource,
    attemptId,
    replaySafety: input.schedule.replaySafety,
    leaseUntil: backgroundLeaseUntil(now),
    now,
    reopen,
    requireDueClock: input.requireDueClock,
  });
  if (!claimed)
    return {
      accepted: false,
      status: await persistedScheduleStatus(database, input.schedule.key, scheduledAt),
    };
  input.reportClaim?.();
  const db = orm(database);
  const owner = ownedRunningAttempt(
    db.table("schedule_runs").where("schedule_key", input.schedule.key).where("scheduled_at", scheduledAt),
    attemptId,
  );
  const persisted = await owner.record.select("id", "attempt_count")
    .first<{ id: string; attempt_count: number }>();
  if (!persisted) {
    const recoveredAt = new Date().toISOString();
    await owner.record
      .update({
        status: expr.choose(
          expr.gte(expr.col("attempt_count"), BACKGROUND_SCHEDULE_MAX_ATTEMPTS),
          "failed",
          "consume_failed",
        ),
        error_message: "Schedule run was not persisted",
        current_attempt_id: null,
        lease_until: null,
        updated_at: recoveredAt,
      })
      .run();
    return {
      accepted: false,
      status: await persistedScheduleStatus(
        database,
        input.schedule.key,
        scheduledAt,
      ),
    };
  }
  const runId = persisted.id;
  const attemptNumber = Number(persisted.attempt_count);
  try {
    await input.dispatcher.dispatch(
      { kind: "schedule", key: input.schedule.key },
      {
        scheduledAt,
        triggerSource: input.triggerSource,
      },
      {
        executionId: attemptId,
        requestId: input.traceId,
        triggeredAt: now,
        reportCleanup: input.reportCleanup,
        attempt: attemptNumber,
        signal: input.signal ?? new AbortController().signal,
        scheduledAt,
        triggerSource: input.triggerSource,
        extendLease: owner.extendLease,
      },
    );
  } catch (error) {
    const outcome = classifyBackgroundError(error, input.schedule.replaySafety);
    const interrupted = outcome.kind === "interrupted";
    const platformInterrupt = interrupted && Boolean(input.signal?.aborted);
    const exhausted =
      (outcome.kind === "retry" || (interrupted && !platformInterrupt)) &&
      attemptNumber >= BACKGROUND_SCHEDULE_MAX_ATTEMPTS;
    const status =
      outcome.kind === "unknown-outcome"
        ? "unknown_outcome"
        : exhausted || outcome.kind === "failed"
          ? "failed"
          : "consume_failed";
    const settled = await owner.record
      .update({
        status: status,
        error_message: backgroundErrorMessage(error),
        current_attempt_id: null,
        lease_until: null,
        attempt_count: expr.choose(
          expr.eq(platformInterrupt ? 1 : 0, expr.number(1)),
          expr.choose(
            expr.gt(expr.col("attempt_count"), expr.number(1)),
            expr.subtract(expr.col("attempt_count"), expr.number(1)),
            expr.number(0),
          ),
          expr.col("attempt_count"),
        ),
        updated_at: new Date().toISOString(),
      })
      .run();
    if (!settled.rowsWritten)
      return {
        accepted: false,
        status: await persistedScheduleStatus(database, input.schedule.key, scheduledAt),
      };
    if (input.requireDueClock && status === "failed") return { accepted: false, status };
    if (exhausted)
      throw new PermanentBackgroundError(
        `Schedule ${input.schedule.key} reached its retry limit: ${backgroundErrorMessage(error)}`,
        { cause: error },
      );
    throw error;
  }
  const completedAt = new Date().toISOString();
  try {
    const completed = await owner.record
      .update({
        status: "completed",
        completed_at: completedAt,
        current_attempt_id: null,
        lease_until: null,
        updated_at: completedAt,
      })
      .run();
    if (!completed.rowsWritten)
      return {
        accepted: false,
        status: await persistedScheduleStatus(database, input.schedule.key, scheduledAt),
      };
    return { accepted: true, runId };
  } catch (error) {
    log.error({
      module: "schedule",
      feature: "completion",
      message: `schedule=${input.schedule.key} scheduledAt=${scheduledAt}`,
      error,
    });
    throw error;
  }
}
