import { detailText, log } from "@platform/log/index.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { expr } from "@platform/database/expression.ts";
import type { createBackgroundDispatcher } from "../dispatcher.ts";
import {
  classifyBackgroundError,
  InvalidBackgroundPayloadError,
  storedReplaySafety,
} from "../error.ts";
import {
  backgroundErrorMessage,
  isWorkersPlatformLimitError,
  resolveClaimedAttemptNumber,
  ownedRunningAttempt,
} from "../persistence.ts";
import { backgroundLeaseUntil, backgroundRetryAvailableAt, backgroundTransportRetry } from "@platform/queue/timing.ts";
import type { BackgroundCatalog } from "../catalog.ts";
import type { BackgroundPersistenceDependencies } from "../dependencies.ts";
import { jobPayloadSchema, parseJobPayload, type JobDefinition } from "./definition.ts";
import { deferIncompatibleBackgroundDelivery } from "../compatibility.ts";
import type {
  DirectJobEnvelope,
  PersistentJobEnvelope,
  QueueConsumeOutcome,
  QueueDeliveryContext,
} from "@platform/queue/transport.ts";
import { unreadableInstant } from "../instant.ts";
import { normalizeTimestamp } from "../instant.ts";
import { assertDirectQueue, expirePendingJob } from "./shared.ts";

type Dispatcher = ReturnType<typeof createBackgroundDispatcher>;
type PersistedJob = {
  id: string; queue_key: string; job_key: string; payload: string; payload_version: number; status: string;
  available_at: string; not_after: string | null; retry_limit: number; replay_safety: string; parent_job_id?: string;
};
type ReadJob = (database: Database, id: string) => Promise<PersistedJob | null>;
const maximumJobReadBatchSize = 24;

function persistedJobs(database: Database) {
  return orm(database).table("queue_job_records").select("id", "queue_key", "job_key", "payload", "payload_version",
    "status", "available_at", "not_after", "retry_limit", "replay_safety", "parent_job_id");
}

async function readPersistedJob(database: Database, id: string) {
  return persistedJobs(database).where("id", id).first<PersistedJob>();
}

export function batchPersistentJobReads(): ReadJob {
  type Pending = { id: string; result: PromiseWithResolvers<PersistedJob | null> };
  const pending = new Map<Database, Pending[]>();
  async function read(database: Database, batch: readonly Pending[]) {
    if (batch.length > 1) {
      try {
        const ids = [...new Set(batch.map(item => item.id))];
        const rows = await persistedJobs(database).whereIn("id", ids).statement().all<PersistedJob>();
        const byId = new Map(rows.results.map(row => [row.id, row]));
        for (const { id, result } of batch) result.resolve(byId.get(id) ?? null);
        return;
      } catch (error) {
        if (isWorkersPlatformLimitError(error)) {
          for (const { result } of batch) result.reject(error);
          return;
        }
      }
    }
    for (const { id, result } of batch) result.resolve(readPersistedJob(database, id));
  }
  return (database, id) => {
    const result = Promise.withResolvers<PersistedJob | null>();
    const waiting = pending.get(database);
    if (waiting) waiting.push({ id, result });
    else {
      const batch = [{ id, result }];
      pending.set(database, batch);
      queueMicrotask(() => {
        pending.delete(database);
        for (let offset = 0; offset < batch.length; offset += maximumJobReadBatchSize) {
          void read(database, batch.slice(offset, offset + maximumJobReadBatchSize));
        }
      });
    }
    return result.promise;
  };
}

export async function consumeJob(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    catalog: BackgroundCatalog;
    dispatcher: Dispatcher;
    envelope: PersistentJobEnvelope | DirectJobEnvelope;
    delivery: QueueDeliveryContext;
    readJob?: ReadJob;
  }>,
): Promise<QueueConsumeOutcome> {
  return input.envelope.delivery === "direct"
    ? consumeDirectJob(input as typeof input & { envelope: DirectJobEnvelope })
    : consumePersistentJob(
        input as typeof input & { envelope: PersistentJobEnvelope },
      );
}

async function consumeDirectJob(
  input: Readonly<{
    catalog: BackgroundCatalog;
    dispatcher: Dispatcher;
    envelope: DirectJobEnvelope;
    delivery: QueueDeliveryContext;
  }>,
) {
  const job = await input.catalog.resolveJob(input.envelope.jobKey);
  const queue = input.catalog.queues.get(input.envelope.queueKey);
  if (!job || !queue || job.delivery !== "direct")
    return {
      status: "dead-letter" as const,
      queueKey: input.envelope.queueKey,
    };
  try {
    assertDirectQueue(job, queue);
  } catch {
    return {
      status: "dead-letter" as const,
      queueKey: input.envelope.queueKey,
    };
  }
  try {
    const payload = parseJobPayload(job, {
      version: input.envelope.payloadVersion,
      payload: input.envelope.payload,
    });
    await input.dispatcher.dispatch(
      { kind: "job", key: job.key },
      payload,
      jobContext(input.envelope, input.delivery),
      "direct",
    );
    return { status: "completed" as const };
  } catch (error) {
    const outcome = classifyBackgroundError(error, job.replaySafety);
    if (outcome.kind === "interrupted") throw outcome.error;
    if (
      outcome.kind === "failed" ||
      outcome.kind === "unknown-outcome" ||
      input.delivery.attempt >= job.maxAttempts
    )
      return {
        status: "dead-letter" as const,
        queueKey: input.envelope.queueKey,
      };
    return {
      status: "retry" as const,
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

async function consumePersistentJob(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    catalog: BackgroundCatalog;
    dispatcher: Dispatcher;
    envelope: PersistentJobEnvelope;
    delivery: QueueDeliveryContext;
    readJob?: ReadJob;
  }>,
) {
  const database = await input.dependencies.getDatabase();
  const db = orm(database);
  const row = await (input.readJob ?? readPersistedJob)(database, input.envelope.jobId);
  if (!row) return { status: "completed" as const };
  if (
    ["completed", "dead_letter", "unknown_outcome", "expired", "cancelled"]
      .includes(row.status)
  ) {
    log.info({ module: "queue", feature: "delivery-skipped", message: detailText({ reason: row.status, count: 1 }) });
    return { status: "completed" as const };
  }
  const receivedAt = normalizeTimestamp(
    input.delivery.now ?? new Date().toISOString(),
    "Job consume time",
  );
  if (row.not_after && Date.parse(row.not_after) <= Date.parse(receivedAt)) {
    const settled = await expirePendingJob(database, row.id, receivedAt);
    if (settled) return { status: "completed" as const };
  }
  if (Date.parse(row.available_at) > Date.parse(receivedAt)) {
    const db = orm(database);
    const reverted = await db
      .table("queue_job_records")
      .where("id", row.id)
      .whereIn("status", ["dispatch_failed", "dispatching", "dispatched"])
      .where("available_at", ">", receivedAt)
      .update({
        status: "recorded",
        dispatch_claim_id: null,
        dispatched_at: null,
        updated_at: receivedAt,
      })
      .run();
    if (reverted.rowsWritten) return { status: "completed" as const };
  }
  const job = await input.catalog.resolveJob(row.job_key);
  if (!job || job.delivery !== "persistent" || !jobPayloadSchema(job, Number(row.payload_version))) {
    await deferIncompatibleBackgroundDelivery(
      db.table("queue_job_records").where("id", row.id),
      receivedAt,
      `Waiting for a compatible Job consumer: ${row.job_key} v${row.payload_version}`,
    );
    return { status: "completed" as const };
  }
  const attemptId = crypto.randomUUID();
  const startedAt = receivedAt;
  const owner = ownedRunningAttempt(db.table("queue_job_records").where("id", row.id), attemptId);
  const claimed = await database.batch([
    db
      .table("queue_job_records")
      .updateRaw(
        "status='running',dispatch_claim_id=null,current_attempt_id=?,lease_until=?,attempt_count=attempt_count+1,updated_at=?",
      )
      .whereRaw(
        `id=? and status in ('recorded','dispatch_failed','dispatching','dispatched','consume_failed') and (available_at<=? or ${unreadableInstant("available_at")}) and (not_after is null or not_after>?)`,
      )
      .statement(attemptId, backgroundLeaseUntil(startedAt), startedAt, row.id, startedAt, startedAt),
    db
      .table("queue_job_attempts")
      .insertUsing(
        ["id", "job_id", "status", "started_at", "created_at", "updated_at"],
        "select ?,?,'running',?,?,? from (select 1) as attempt_guard where exists(select 1 from queue_job_records where id=? and current_attempt_id=?)",
        attemptId,
        row.id,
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
    log.info({ module: "queue", feature: "delivery-skipped", message: detailText({ reason: row.status === "running" ? "running" : "claim_missed", count: 1 }) });
    await expirePendingJob(database, row.id, startedAt);
    return { status: "completed" as const };
  }
  const replaySafety = storedReplaySafety(row.replay_safety);
  let attemptNumber = Number(row.retry_limit);
  try {
    attemptNumber = await resolveClaimedAttemptNumber(claimed[2], () =>
      owner.record.select("attempt_count")
        .first<{ attempt_count?: unknown }>(),
    );
    const payload = decodePersistedJobPayload(
      job,
      Number(row.payload_version),
      row.payload,
    );
    await input.dispatcher.dispatch({ kind: "job", key: job.key }, payload, {
      executionId: attemptId,
      requestId: input.envelope.traceId,
      triggeredAt: startedAt,
      attempt: attemptNumber,
      signal: input.delivery.signal ?? new AbortController().signal,
      jobId: row.id,
      queueKey: row.queue_key,
      ...(row.parent_job_id ? { parentJobId: row.parent_job_id } : {}),
      extendLease: owner.extendLease,
    });
  } catch (error) {
    const outcome = classifyBackgroundError(error, replaySafety);
    const interrupted = outcome.kind === "interrupted";
    const unknown = outcome.kind === "unknown-outcome";
    const finished = new Date().toISOString();
    const retryAt = outcome.kind === "retry"
      ? backgroundRetryAvailableAt({
          now: finished,
          attempt: attemptNumber,
          ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}),
        })
      : finished;
    const deadlineReached =
      row.not_after !== null && row.not_after <= finished;
    const platformInterrupt =
      interrupted && Boolean(input.delivery.signal?.aborted);
    const uncertainDeadline =
      interrupted && replaySafety === "manual" && deadlineReached;
    const terminal =
      outcome.kind === "failed" ||
      (!platformInterrupt &&
        !uncertainDeadline &&
        attemptNumber >= Number(row.retry_limit));
    const expired =
      !interrupted &&
      !terminal &&
      !unknown &&
      row.not_after !== null &&
      row.not_after <= retryAt;
    const recordStatus = uncertainDeadline || unknown
      ? "unknown_outcome"
      : terminal
        ? "dead_letter"
        : expired
          ? "expired"
          : "consume_failed";
    const attemptStatus = uncertainDeadline || unknown
      ? "unknown_outcome"
      : terminal
        ? "dead_letter"
        : interrupted
          ? "interrupted"
          : "consume_failed";
    const db = orm(database);
    const settled = await database.batch([
      db
        .table("queue_job_attempts")
        .where(
          expr.all(
            expr.eq(expr.col("id"), attemptId),
            expr.in(expr.col("status"), ["running", "interrupted"]),
            owner.record.project(expr.number(1)).exists(),
          ),
        )
        .update({
          status: attemptStatus,
          finished_at: finished,
          error_message: backgroundErrorMessage(error),
          updated_at: finished,
        })
        .statement(),
      owner.record
        .update({
          status: recordStatus,
          current_attempt_id: null,
          lease_until: null,
          error_message: backgroundErrorMessage(error),
          available_at: retryAt,
          completed_at: expr.choose(
            expr.eq(recordStatus, "expired"),
            finished,
            expr.col("completed_at"),
          ),
          updated_at: finished,
          attempt_count: expr.choose(
            expr.eq(platformInterrupt && !uncertainDeadline ? 1 : 0, expr.number(1)),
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
    if (!settled[1]?.rowsWritten) return { status: "completed" as const };
    if (platformInterrupt && !uncertainDeadline) throw outcome.error;
    if (recordStatus === "consume_failed") return backgroundTransportRetry(retryAt);
    return { status: "completed" as const };
  }
  const finished = new Date().toISOString();
  await database.batch([
    db
      .table("queue_job_attempts")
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
        completed_at: finished,
        cleanup_due_at: finished,
        current_attempt_id: null,
        lease_until: null,
        error_message: null,
        updated_at: finished,
      })
      .statement(),
  ]);
  return { status: "completed" as const };
}

function decodePersistedJobPayload(
  job: JobDefinition,
  version: number,
  encodedPayload: string,
) {
  try {
    return parseJobPayload(job, {
      version,
      payload: JSON.parse(encodedPayload),
    });
  } catch (error) {
    if (error instanceof InvalidBackgroundPayloadError) throw error;
    throw new InvalidBackgroundPayloadError(
      `Invalid persisted payload for Job ${job.key}`,
      { cause: error },
    );
  }
}

function jobContext(
  envelope: DirectJobEnvelope,
  delivery: QueueDeliveryContext,
) {
  return {
    executionId: crypto.randomUUID(),
    requestId: envelope.traceId,
    triggeredAt: envelope.createdAt,
    attempt: delivery.attempt,
    signal: delivery.signal ?? new AbortController().signal,
    jobId: envelope.jobId,
    queueKey: envelope.queueKey,
  };
}
