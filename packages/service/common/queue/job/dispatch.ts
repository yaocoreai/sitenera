import type { Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { log } from "@platform/log/index.ts";
import { backgroundErrorMessage, sendQueueMessage } from "../persistence.ts";
import { backgroundTransportDelaySeconds } from "@platform/queue/timing.ts";
import type { BackgroundPersistenceDependencies } from "../dependencies.ts";
import type { PersistentJobEnvelope } from "@platform/queue/transport.ts";
import type { EnqueueReceipt, JobWakeResult, PersistentJobPlan } from "../model/contracts.ts";

const receiptStatuses = new Set<EnqueueReceipt["status"]>([
  "recorded",
  "dispatching",
  "dispatched",
  "dispatch_failed",
  "duplicate",
  "expired",
  "cancelled",
  "running",
  "completed",
  "consume_failed",
  "dead_letter",
  "unknown_outcome",
  "missing",
]);

function receiptStatus(status: string): EnqueueReceipt["status"] {
  return receiptStatuses.has(status as EnqueueReceipt["status"])
    ? (status as EnqueueReceipt["status"])
    : "recorded";
}
import { normalizeTimestamp, unreadableInstant } from "../instant.ts";
import { expirePendingJob } from "./shared.ts";

export async function dispatchPersistentJob(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    plan: PersistentJobPlan;
  }>,
): Promise<void> {
  await dispatchPersistentJobPlan(input.dependencies, input.plan);
}

export async function dispatchPersistentJobPlan(
  dependencies: BackgroundPersistenceDependencies,
  plan: PersistentJobPlan,
): Promise<EnqueueReceipt> {
  if (plan.receipt.delivery !== "persistent")
    throw new TypeError("Only Persistent Job plans can be dispatched");
  if (plan.receipt.status === "duplicate") return plan.receipt;
  const db = orm(await dependencies.getDatabase());
  const row = await db
    .table("queue_job_records")
    .select("status", "queue_key", "trace_id", "available_at", "not_after", "intent_fingerprint")
    .where("id", plan.receipt.jobId)
    .first<{
      status: string;
      queue_key: string;
      trace_id: string | null;
      available_at: string;
      not_after: string | null;
      intent_fingerprint: string | null;
    }>();
  if (!row)
    throw new Error(`Prepared Job was not persisted: ${plan.receipt.jobId}`);
  if (
    plan.wakeup.intentFingerprint &&
    row.intent_fingerprint !== plan.wakeup.intentFingerprint
  )
    throw new Error(
      `Prepared Job intent fingerprint does not match persisted state: ${plan.receipt.jobId}`,
    );
  if (!['recorded', 'dispatch_failed', 'consume_failed'].includes(row.status))
    return { ...plan.receipt, status: receiptStatus(row.status) };
  const result = await wakeLoadedPersistedJob({
    dependencies,
    jobId: plan.receipt.jobId,
    traceId: row.trace_id ?? plan.wakeup.traceId,
    row,
  });
  return { ...plan.receipt, status: receiptStatus(result.status) };
}

export async function wakePersistedJob(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    jobId: string;
    traceId: string;
    now?: string;
  }>,
): Promise<JobWakeResult> {
  const database = await input.dependencies.getDatabase();
  const db = orm(database);
  const row = await db
    .table("queue_job_records")
    .select("status", "queue_key", "trace_id", "available_at", "not_after")
    .where("id", input.jobId)
    .first<{
      status: string;
      queue_key: string;
      trace_id: string | null;
      available_at: string;
      not_after: string | null;
    }>();
  if (!row) return { jobId: input.jobId, status: "missing" };
  return wakeLoadedPersistedJob({
    ...input,
    row,
  });
}

async function wakeLoadedPersistedJob(
  input: Readonly<{
    dependencies: BackgroundPersistenceDependencies;
    jobId: string;
    traceId: string;
    now?: string;
    row: Readonly<{
      status: string;
      queue_key: string;
      trace_id: string | null;
      available_at: string;
      not_after: string | null;
    }>;
  }>,
): Promise<JobWakeResult> {
  const database = await input.dependencies.getDatabase();
  const now = normalizeTimestamp(
    input.now ?? new Date().toISOString(),
    "Job wake time",
  );
  const row = input.row;
  if (row.status === "expired" || row.status === "cancelled")
    return { jobId: input.jobId, status: row.status };
  if (!['recorded', 'dispatch_failed', 'consume_failed'].includes(row.status))
    return { jobId: input.jobId, status: row.status };
  if (row.not_after && Date.parse(row.not_after) <= Date.parse(now)) {
    const settled = await expirePendingJob(database, input.jobId, now);
    if (settled) return { jobId: input.jobId, status: settled };
  }
  const delaySeconds =
    Date.parse(row.available_at) > Date.parse(now) && row.available_at > now
      ? backgroundTransportDelaySeconds(row.available_at, now)
      : undefined;
  if (
    Date.parse(row.available_at) > Date.parse(now) &&
    row.available_at > now &&
    delaySeconds === undefined
  ) {
    return { jobId: input.jobId, status: row.status };
  }
  const claimId = crypto.randomUUID();
  const db = orm(database);
  const claimed = delaySeconds === undefined
    ? await db
      .table("queue_job_records")
      .updateRaw("status='dispatching',dispatch_claim_id=?,updated_at=?")
      .whereRaw(
        `id=? and status in ('recorded','dispatch_failed','consume_failed') and (available_at<=? or ${unreadableInstant("available_at")}) and (not_after is null or not_after>?)`,
      )
      .statement(claimId, now, input.jobId, now, now)
      .run()
    : await db
      .table("queue_job_records")
      .where(
        expr.all(
          expr.eq(expr.col("id"), input.jobId),
          expr.eq(expr.col("available_at"), row.available_at),
          expr.in(expr.col("status"), ["recorded", "dispatch_failed", "consume_failed"]),
          expr.any(expr.isNull(expr.col("not_after")), expr.gt(expr.col("not_after"), now)),
        ),
      )
      .update({ status: "dispatching", dispatch_claim_id: claimId, updated_at: now })
      .run();
  if (!claimed.rowsWritten)
    return {
      jobId: input.jobId,
      status: await persistedJobStatus(database, input.jobId),
    };
  let outcome: {
    status: "dispatched" | "dispatch_failed";
    dispatchOutcome: "accepted" | "unconfirmed";
    errorMessage: string | null;
  };
  try {
    await sendQueueMessage(
      input.dependencies.getQueueTransport(),
      {
        kind: "job",
        delivery: "persistent",
        jobId: input.jobId,
        traceId: row.trace_id ?? input.traceId,
      } satisfies PersistentJobEnvelope,
      {
        queueKey: row.queue_key,
        ...(delaySeconds === undefined ? {} : { delaySeconds }),
      },
    );
    outcome = { status: "dispatched", dispatchOutcome: "accepted", errorMessage: null };
  } catch (error) {
    outcome = { status: "dispatch_failed", dispatchOutcome: "unconfirmed", errorMessage: backgroundErrorMessage(error) };
  }
  const updatedAt = input.now === undefined ? new Date().toISOString() : now;
  try {
    const settled = await db
      .table("queue_job_records")
      .where("id", input.jobId)
      .where("status", "dispatching")
      .where("dispatch_claim_id", claimId)
      .update({
        status: outcome.status,
        dispatch_claim_id: null,
        ...(outcome.dispatchOutcome === "accepted" ? { dispatched_at: updatedAt } : {}),
        error_message: outcome.errorMessage,
        updated_at: updatedAt,
      })
      .run();
    return {
      jobId: input.jobId,
      status: settled.rowsWritten ? outcome.status : await persistedJobStatus(database, input.jobId),
      dispatchOutcome: outcome.dispatchOutcome,
    };
  } catch (error) {
    log.error({
      module: "queue",
      feature: "dispatch-settlement",
      message: `jobId=${input.jobId} outcome=${outcome.dispatchOutcome}`,
      error,
    });
    return { jobId: input.jobId, status: "dispatching", dispatchOutcome: outcome.dispatchOutcome };
  }
}

async function persistedJobStatus(
  database: Database,
  jobId: string,
) {
  const db = orm(database);
  const current = await db
    .table("queue_job_records")
    .select("status")
    .where("id", jobId)
    .first<{ status: string }>();
  return current?.status ?? "missing";
}

export async function persistedJobStatusAfterFastPath(
  database: Database,
  jobId: string,
): Promise<EnqueueReceipt["status"]> {
  return receiptStatus(await persistedJobStatus(database, jobId));
}
