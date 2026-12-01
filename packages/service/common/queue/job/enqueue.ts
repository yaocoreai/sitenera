import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { expr } from "@platform/database/expression.ts";
import { JobIdempotencyConflictError } from "../error.ts";
import {
  backgroundDelaySeconds,
  backgroundErrorMessage,
  encodeBackgroundPayload,
  sendQueueBatch,
  sendQueueMessage,
} from "../persistence.ts";
import { backgroundTransportDelaySeconds } from "@platform/queue/timing.ts";
import type { BackgroundCatalog } from "../catalog.ts";
import type { BackgroundPersistenceDependencies } from "../dependencies.ts";
import { assertBackgroundDefinitionKey } from "../definition-key.ts";
import { parseJobPayload, type JobDefinition } from "./definition.ts";
import type { QueueDefinition } from "../model/definition.ts";
import { unconfirmedQueueBatchMessages, type DirectJobEnvelope, type PersistentJobEnvelope } from "@platform/queue/transport.ts";
import type {
  EnqueueJobInput,
  EnqueueReceipt,
  PersistentJobCancellationPlan,
  PersistentJobPlan,
} from "../model/contracts.ts";
import { normalizeTimestamp } from "../instant.ts";
import { assertDirectQueue } from "./shared.ts";
import { persistedJobStatusAfterFastPath } from "./dispatch.ts";

export type JobCatalog = Pick<BackgroundCatalog, "queues" | "resolveJob">;

async function registeredJob(catalog: JobCatalog, requested: JobDefinition) {
  const job = await catalog.resolveJob(requested.key);
  if (!job) throw new Error(`Job is not registered: ${requested.key}`);
  if ((job.revision ?? 1) !== (requested.revision ?? 1) ||
      job.payloadVersion !== requested.payloadVersion || job.delivery !== requested.delivery ||
      job.defaultQueueKey !== requested.defaultQueueKey || job.maxAttempts !== requested.maxAttempts ||
      job.replaySafety !== requested.replaySafety) {
    throw new Error(`Job definition does not match registration: ${requested.key}`);
  }
  return job;
}

type JobSubmission<T> = EnqueueJobInput<T> & Readonly<{
  dependencies: BackgroundPersistenceDependencies;
  catalog: JobCatalog;
}>;

type ExistingJob = { id: string; queue_key: string; trace_id: string | null; intent_fingerprint: string | null };
const maximumImmediateJobBatchSize = 32;

async function validateJobSubmission<T>(input: JobSubmission<T>) {
  const job = await registeredJob(input.catalog, input.job);
  const queue = resolveJobQueue(input.catalog, job, input.queueKey);
  const payload = parseJobPayload(job, {
    version: job.payloadVersion,
    payload: input.payload,
  });
  const dedupeKey = optionalKey(input.dedupeKey, "Job dedupeKey");
  const idempotencyKey = optionalKey(
    input.idempotencyKey,
    "Job idempotencyKey",
  );
  const intentFingerprint = optionalIntentFingerprint(input.intentFingerprint);
  if (dedupeKey && idempotencyKey)
    throw new TypeError("Job dedupeKey and idempotencyKey are mutually exclusive");
  if (intentFingerprint && !idempotencyKey)
    throw new TypeError("Job intentFingerprint requires idempotencyKey");
  const maxAttempts = resolveMaxAttempts(job, input.maxAttempts);
  return { job, queue, payload, dedupeKey, idempotencyKey, intentFingerprint, maxAttempts };
}

export async function enqueueJob<TPayload>(input: JobSubmission<TPayload>): Promise<EnqueueReceipt> {
  const submission = await validateJobSubmission(input);
  const { job, queue, payload, dedupeKey, idempotencyKey, intentFingerprint, maxAttempts } = submission;
  if (job.delivery === "direct") {
    const id = crypto.randomUUID();
    const traceId = input.traceId ?? crypto.randomUUID();
    assertDirectQueue(job, queue);
    if (idempotencyKey)
      throw new TypeError("Direct Job does not support idempotencyKey");
    if (input.notAfter !== undefined)
      throw new TypeError("Direct Job does not support notAfter");
    if (intentFingerprint)
      throw new TypeError("Direct Job does not support intentFingerprint");
    if (input.maxAttempts !== undefined && maxAttempts !== job.maxAttempts)
      throw new TypeError("Direct Job does not support maxAttempts override");
    const envelope: DirectJobEnvelope = {
      kind: "job",
      delivery: "direct",
      jobId: id,
      jobKey: job.key,
      queueKey: queue.key,
      payloadVersion: job.payloadVersion,
      payload,
      ...(dedupeKey ? { dedupeKey } : {}),
      traceId,
      createdAt: new Date().toISOString(),
    };
    if (new TextEncoder().encode(JSON.stringify(envelope)).byteLength > 128_000)
      throw new Error("Direct Job envelope exceeds 128000 bytes");
    await input.dependencies.getQueueTransport().send(envelope, {
      queueKey: queue.key,
      ...(input.runAt
        ? { delaySeconds: backgroundDelaySeconds(input.runAt) }
        : {}),
    });
    return {
      jobId: id,
      jobKey: job.key,
      queueKey: queue.key,
      delivery: "direct",
      status: "dispatched",
    };
  }
  const now = new Date().toISOString();
  const runAt = normalizeTimestamp(input.runAt ?? now, "Job runAt");
  const immediate = Date.parse(runAt) <= Date.parse(now);
  const delaySeconds = immediate ? undefined : backgroundTransportDelaySeconds(runAt, now);
  const transportReady = immediate || delaySeconds !== undefined;
  const plan = await buildPersistentJobPlan(input, submission, now, runAt, transportReady ? "dispatched" : "recorded");
  if (plan.receipt.status === "duplicate") return plan.receipt;
  const database = await input.dependencies.getDatabase();
  try {
    await database.batch(plan.statements);
  } catch (error) {
    const duplicate = await concurrentDuplicate({
      dependencies: input.dependencies,
      jobKey: job.key,
      queueKey: plan.receipt.queueKey,
      idempotencyKey,
      dedupeKey,
      intentFingerprint: plan.wakeup.intentFingerprint,
    });
    if (!duplicate) throw error;
    return {
      jobId: duplicate.id,
      jobKey: job.key,
      queueKey: duplicate.queue_key,
      delivery: "persistent",
      status: "duplicate",
    };
  }
  if (!transportReady) {
    return { ...plan.receipt, status: "recorded" };
  }
  try {
    await sendQueueMessage(
      input.dependencies.getQueueTransport(),
      {
        kind: "job",
        delivery: "persistent",
        jobId: plan.receipt.jobId,
        traceId: plan.wakeup.traceId,
      } satisfies PersistentJobEnvelope,
      {
        queueKey: plan.receipt.queueKey,
        ...(delaySeconds === undefined ? {} : { delaySeconds }),
      },
    );
    return { ...plan.receipt, status: "dispatched" };
  } catch (error) {
    const failedAt = new Date().toISOString();
    const failed = await markFastPathDispatchFailed(database, plan.receipt.jobId, now, failedAt, backgroundErrorMessage(error)).run();
    if (!failed.rowsWritten) {
      return {
        ...plan.receipt,
        status: await persistedJobStatusAfterFastPath(
          database,
          plan.receipt.jobId,
        ),
      };
    }
    return { ...plan.receipt, status: "dispatch_failed" };
  }
}

export async function preparePersistentJob<TPayload>(input: JobSubmission<TPayload>): Promise<PersistentJobPlan> {
  const submission = await validateJobSubmission(input);
  if (submission.job.delivery !== "persistent")
    throw new TypeError("Only Persistent Job can be prepared");
  const now = new Date().toISOString();
  const runAt = normalizeTimestamp(input.runAt ?? now, "Job runAt");
  return await buildPersistentJobPlan(input, submission, now, runAt, "recorded");
}

function markFastPathDispatchFailed(database: Database, jobId: string, dispatchedAt: string, failedAt: string, error: string) {
  return orm(database).table("queue_job_records").where("id", jobId).where("status", "dispatched")
    .where("dispatched_at", dispatchedAt).where("updated_at", dispatchedAt)
    .update({ status: "dispatch_failed", dispatch_claim_id: null, dispatched_at: null, error_message: error, updated_at: failedAt });
}

export async function enqueueJobBatch<TPayload>(inputs: readonly JobSubmission<TPayload>[]): Promise<readonly EnqueueReceipt[]> {
  const enqueueIndividually = async () => {
    const receipts = [];
    for (const input of inputs) receipts.push(await enqueueJob(input));
    return receipts;
  };
  if (!inputs.length) return [];
  const first = inputs[0]!;
  if (inputs.length < 2 || inputs.length > maximumImmediateJobBatchSize || inputs.some(input =>
    input.dependencies !== first.dependencies || input.catalog !== first.catalog || input.job.key !== first.job.key ||
    input.job.delivery !== "persistent" || input.runAt !== undefined || !input.idempotencyKey)) {
    return enqueueIndividually();
  }
  const submissions = await Promise.all(inputs.map(validateJobSubmission));
  const keys = submissions.map(submission => submission.idempotencyKey!);
  if (new Set(keys).size !== keys.length) return enqueueIndividually();
  const database = await first.dependencies.getDatabase();
  const db = orm(database);
  const rows = await db.table("queue_job_records").select("id", "queue_key", "trace_id", "intent_fingerprint", "idempotency_key")
    .where("job_key", first.job.key).whereIn("idempotency_key", keys).statement().all<ExistingJob & { idempotency_key: string }>();
  const existing = new Map(rows.results.map(row => [row.idempotency_key, row]));
  const now = new Date().toISOString();
  const plans = await Promise.all(inputs.map((input, index) => buildPersistentJobPlan(input, submissions[index]!, now, now,
    "dispatched", { database, existing: existing.get(keys[index]!) ?? null })));
  const fresh = plans.filter(plan => plan.receipt.status !== "duplicate");
  if (!fresh.length) return plans.map(plan => plan.receipt);
  try {
    await database.batch(fresh.flatMap(plan => plan.statements));
  } catch {
    return enqueueIndividually();
  }
  const messages = fresh.map(plan => ({ queueKey: plan.receipt.queueKey, body: {
    kind: "job", delivery: "persistent", jobId: plan.wakeup.jobId, traceId: plan.wakeup.traceId,
  } satisfies PersistentJobEnvelope }));
  const statuses = new Map<string, EnqueueReceipt["status"]>();
  try {
    await sendQueueBatch(first.dependencies.getQueueTransport(), messages);
  } catch (error) {
    const unconfirmed = unconfirmedQueueBatchMessages(error, messages);
    const failedAt = new Date().toISOString();
    const message = backgroundErrorMessage(error);
    const results = await database.batch(unconfirmed.map(({ body }) => markFastPathDispatchFailed(database, body.jobId, now, failedAt, message).statement()));
    await Promise.all(unconfirmed.map(async ({ body }, index) => statuses.set(body.jobId,
      results[index]?.rowsWritten ? "dispatch_failed" : await persistedJobStatusAfterFastPath(database, body.jobId))));
  }
  return plans.map(({ receipt }) => receipt.status === "duplicate" ? receipt :
    { ...receipt, status: statuses.get(receipt.jobId) ?? "dispatched" });
}

async function buildPersistentJobPlan<TPayload>(
  input: JobSubmission<TPayload>,
  submission: Awaited<ReturnType<typeof validateJobSubmission>>,
  now: string,
  runAt: string,
  initialStatus: "recorded" | "dispatched",
  batch?: Readonly<{ database: Database; existing: ExistingJob | null }>,
): Promise<PersistentJobPlan> {
  const { job, queue, payload, dedupeKey, idempotencyKey, intentFingerprint: callerIntentFingerprint, maxAttempts } = submission;
  if (idempotencyKey && !callerIntentFingerprint)
    throw new TypeError("Job idempotencyKey requires intentFingerprint");
  const encodedPayload = encodeBackgroundPayload(payload);
  const database = batch?.database ?? await input.dependencies.getDatabase();
  const notAfter = input.notAfter === undefined
    ? undefined
    : normalizeTimestamp(input.notAfter, "Job notAfter");
  const intentFingerprint = idempotencyKey && callerIntentFingerprint
    ? await jobIntentFingerprint({
        jobKey: job.key,
        queueKey: queue.key,
        payloadVersion: job.payloadVersion,
        callerIntentFingerprint,
        requestedRunAt: input.runAt === undefined ? undefined : runAt,
        notAfter,
        parentJobId: input.parentJobId,
        maxAttempts,
      })
    : undefined;
  const traceId = optionalKey(input.traceId, "Job traceId") ?? crypto.randomUUID();
  const db = orm(database);
  const existing = batch ? batch.existing : idempotencyKey
    ? await db
      .table("queue_job_records")
      .select("id", "queue_key", "trace_id", "intent_fingerprint")
      .where("job_key", job.key)
      .where("idempotency_key", idempotencyKey)
      .limit(1)
      .first<{
        id: string;
        queue_key: string;
        trace_id: string | null;
        intent_fingerprint: string | null;
      }>()
    : dedupeKey
      ? await db
        .table("queue_job_records")
        .select("id", "queue_key", "trace_id", "intent_fingerprint")
        .where("queue_key", queue.key)
        .where("job_key", job.key)
        .where("dedupe_key", dedupeKey)
        .whereIn("status", [
          "recorded",
          "dispatch_failed",
          "dispatching",
          "dispatched",
          "running",
          "consume_failed",
          "unknown_outcome",
        ])
        .orderBy("created_at", "desc")
        .limit(1)
        .first<{
          id: string;
          queue_key: string;
          trace_id: string | null;
          intent_fingerprint: string | null;
        }>()
      : null;
  if (
    existing &&
    idempotencyKey &&
    existing.intent_fingerprint !== null &&
    existing.intent_fingerprint !== intentFingerprint
  )
    throw new JobIdempotencyConflictError(job.key, idempotencyKey);
  if (existing)
    return persistentPlan({
      jobId: existing.id,
      jobKey: job.key,
      queueKey: existing.queue_key,
      traceId: existing.trace_id ?? traceId,
      intentFingerprint: existing.intent_fingerprint ?? undefined,
      status: "duplicate",
      statements: [],
    });
  if (notAfter && Date.parse(notAfter) <= Date.parse(runAt))
    throw new TypeError("Job notAfter must be later than runAt");
  if (notAfter && Date.parse(notAfter) <= Date.parse(now))
    throw new TypeError("Job notAfter must be in the future for new work");
  const jobId = idempotencyKey
    ? await deterministicJobId(job.key, idempotencyKey)
    : crypto.randomUUID();
  const dispatchedAt = initialStatus === "dispatched" ? now : null;
  const statement = db
    .table("queue_job_records")
    .insert({
      id: jobId,
      queue_key: queue.key,
      job_key: job.key,
      payload: encodedPayload,
      payload_version: job.payloadVersion,
      status: initialStatus,
      dedupe_key: dedupeKey ?? null,
      idempotency_key: idempotencyKey ?? null,
      intent_fingerprint: intentFingerprint ?? null,
      parent_job_id: input.parentJobId ?? null,
      run_at: runAt,
      available_at: runAt,
      not_after: notAfter ?? null,
      retry_limit: maxAttempts,
      attempt_count: 0,
      replay_safety: job.replaySafety,
      trace_id: traceId,
      dispatched_at: dispatchedAt,
      created_at: now,
      updated_at: now,
    })
    .statement();
  return persistentPlan({
    jobId,
    jobKey: job.key,
    queueKey: queue.key,
    traceId,
    intentFingerprint,
    status: "recorded",
    statements: [statement],
  });
}

export async function preparePersistentJobCancellation(input: Readonly<{
  dependencies: BackgroundPersistenceDependencies;
  jobId: string;
  reason: string;
}>): Promise<PersistentJobCancellationPlan> {
  const jobId = persistentJobId(input.jobId);
  const reason = cancellationReason(input.reason);
  const db = orm(await input.dependencies.getDatabase());
  const now = new Date().toISOString();
  return Object.freeze({
    jobId,
    statements: Object.freeze([
      db
        .table("queue_job_records")
        .where(
          expr.all(
            expr.eq(expr.col("id"), jobId),
            expr.in(expr.col("status"), [
              "recorded",
              "dispatch_failed",
              "dispatching",
              "dispatched",
              "consume_failed",
            ]),
          ),
        )
        .update({
          status: "cancelled",
          cleanup_due_at: now,
          dispatch_claim_id: null,
          current_attempt_id: null,
          lease_until: null,
          completed_at: expr.coalesce(expr.col("completed_at"), now),
          error_message: reason,
          updated_at: now,
        })
        .statement(),
      db
        .table("queue_job_records")
        .select("status")
        .where("id", jobId)
        .statement(),
    ]),
  });
}

async function concurrentDuplicate(input: Readonly<{
  dependencies: BackgroundPersistenceDependencies;
  jobKey: string;
  queueKey: string;
  idempotencyKey?: string;
  dedupeKey?: string;
  intentFingerprint?: string;
}>) {
  if (!input.idempotencyKey && !input.dedupeKey) return undefined;
  const db = orm(await input.dependencies.getDatabase());
  const row = input.idempotencyKey
    ? await db
      .table("queue_job_records")
      .select("id", "queue_key", "intent_fingerprint")
      .where("job_key", input.jobKey)
      .where("idempotency_key", input.idempotencyKey)
      .limit(1)
      .first<{
        id: string;
        queue_key: string;
        intent_fingerprint: string | null;
      }>()
    : await db
      .table("queue_job_records")
      .select("id", "queue_key", "intent_fingerprint")
      .where("queue_key", input.queueKey)
      .where("job_key", input.jobKey)
      .where("dedupe_key", input.dedupeKey)
      .whereIn("status", [
        "recorded",
        "dispatch_failed",
        "dispatching",
        "dispatched",
        "running",
        "consume_failed",
        "unknown_outcome",
      ])
      .orderBy("created_at", "desc")
      .limit(1)
      .first<{
        id: string;
        queue_key: string;
        intent_fingerprint: string | null;
      }>();
  if (
    row &&
    input.idempotencyKey &&
    row.intent_fingerprint !== null &&
    row.intent_fingerprint !== input.intentFingerprint
  )
    throw new JobIdempotencyConflictError(
      input.jobKey,
      input.idempotencyKey,
    );
  return row ?? undefined;
}

function persistentPlan(input: Readonly<{
  jobId: string;
  jobKey: string;
  queueKey: string;
  traceId: string;
  intentFingerprint?: string;
  status: "recorded" | "duplicate";
  statements: PersistentJobPlan["statements"];
}>): PersistentJobPlan {
  return Object.freeze({
    receipt: Object.freeze({
      jobId: input.jobId,
      jobKey: input.jobKey,
      queueKey: input.queueKey,
      delivery: "persistent" as const,
      status: input.status,
    }),
    statements: Object.freeze([...input.statements]),
    wakeup: Object.freeze({
      jobId: input.jobId,
      traceId: input.traceId,
      ...(input.intentFingerprint
        ? { intentFingerprint: input.intentFingerprint }
        : {}),
    }),
  });
}

function resolveMaxAttempts(job: JobDefinition, value?: number) {
  if (value === undefined) return job.maxAttempts;
  if (!Number.isSafeInteger(value) || value < 1 || value > job.maxAttempts)
    throw new TypeError(
      `Invalid maxAttempts for ${job.key}; expected 1-${job.maxAttempts}`,
    );
  return value;
}

function resolveJobQueue(
  catalog: JobCatalog,
  job: JobDefinition,
  requestedQueueKey?: string,
): QueueDefinition {
  const key = requestedQueueKey ?? job.defaultQueueKey;
  assertBackgroundDefinitionKey(key);
  const queue = catalog.queues.get(key);
  if (!queue) throw new TypeError(`Unknown Queue ${key} for Job ${job.key}`);
  return queue;
}

function optionalKey(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  if (!value || value.length > 512 || !/^[A-Za-z0-9._:/-]+$/.test(value))
    throw new TypeError(`Invalid ${name}`);
  return value;
}

function optionalIntentFingerprint(value: string | undefined) {
  if (value === undefined) return undefined;
  if (!/^[a-f0-9]{64}$/.test(value))
    throw new TypeError("Invalid Job intentFingerprint; expected SHA-256 hex");
  return value;
}

function persistentJobId(value: string) {
  if (
    !value ||
    value.length > 255 ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)
  )
    throw new TypeError("Invalid Persistent Job ID");
  return value;
}

function cancellationReason(value: string) {
  const reason = value.trim();
  if (!reason || reason.length > 2_000)
    throw new TypeError("Invalid Persistent Job cancellation reason");
  return reason;
}

async function deterministicJobId(jobKey: string, idempotencyKey: string) {
  return `job-${await sha256(`${jobKey}:${idempotencyKey}`)}`;
}

async function jobIntentFingerprint(input: Readonly<{
  jobKey: string;
  queueKey: string;
  payloadVersion: number;
  callerIntentFingerprint: string;
  requestedRunAt?: string;
  notAfter?: string;
  parentJobId?: string;
  maxAttempts: number;
}>) {
  return sha256(JSON.stringify({
    jobKey: input.jobKey,
    queueKey: input.queueKey,
    payloadVersion: input.payloadVersion,
    callerIntentFingerprint: input.callerIntentFingerprint,
    runAt: input.requestedRunAt ?? null,
    notAfter: input.notAfter ?? null,
    parentJobId: input.parentJobId ?? null,
    maxAttempts: input.maxAttempts,
  }));
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
