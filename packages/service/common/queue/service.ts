import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { BackgroundHost } from "./open.ts";
import type { BackgroundModule } from "./contribution.ts";
import type { BackgroundDefinitions } from "./definitions.ts";
import type { QueueRegistry } from "./model/registry.ts";

export async function openBackgroundRuntime(app: BackgroundHost) {
  const { openBackgroundRuntime: open } = await import("./open.ts");
  return open(app);
}

export async function prepareJobPublisherTransport(app: BackgroundHost) {
  const { openBackgroundTransport } = await import("./transport-runtime.ts");
  await openBackgroundTransport(app);
}

export async function inspectQueueJob(database: Database, jobId: string) {
  const db = orm(database);
  const row = await db
    .table("queue_job_records")
    .select("id", "job_key", "status", "retry_limit", "attempt_count", "error_message")
    .where("id", jobId)
    .first<{
      id: string;
      job_key: string;
      status: string;
      retry_limit: number;
      attempt_count: number;
      error_message: string | null;
    }>();
  return row ? { id: row.id, key: row.job_key, status: row.status, maxAttempts: Number(row.retry_limit), attemptCount: Number(row.attempt_count), error: row.error_message } : null;
}

export async function listFailedQueueJobs(database: Database, jobKey: string, page: number, pageSize: number) {
  if (!jobKey || !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new TypeError("Invalid failed queue job query");
  const db = orm(database);
  const rows = await db
    .table("queue_job_records")
    .select("id", "status", "updated_at")
    .where("job_key", jobKey)
    .whereIn("status", ["dead_letter", "unknown_outcome"])
    .orderBy("updated_at", "desc")
    .orderBy("id", "desc")
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize)
    .getResult<{ id: string; status: string; updated_at: string }>();
  const count = await db
    .table("queue_job_records")
    .count("total")
    .where("job_key", jobKey)
    .whereIn("status", ["dead_letter", "unknown_outcome"])
    .first<{ total: number }>();
  return { items: rows.results.slice(0, pageSize), hasNext: rows.results.length > pageSize, total: Number(count?.total ?? 0) };
}

export { retryQueueJob } from "./admin.ts";
export { assertNamespaceKey } from "./namespace.ts";
export { isWorkersPlatformLimitError } from "./error.ts";
export { defineBackgroundContribution, defineBackgroundModule, defineBackgroundModules } from "./contribution.ts";
export { defaultQueueDefinition } from "./default.ts";
export { defineQueue } from "./model/definition.ts";
export {
  deferIncompatibleBackgroundDelivery,
  validateCompatibleBackgroundPayloads,
} from "./compatibility.ts";
export type { CompatibleBackgroundPayloads } from "./compatibility.ts";
export { defineQueues } from "./model/registry.ts";
export { defineJobModules, defineScheduleModules } from "./module.ts";
export { defineScheduledJobHandler, enqueueScheduledJob } from "./scheduled-job.ts";
export { defineJobHandler, defineScheduleHandler } from "./handler.ts";
export { defineBackgroundHandlers } from "./handler-registry.ts";
export { defineJob } from "./job/definition.ts";
export type { JobDefinition } from "./job/definition.ts";
export { expireDueJobs } from "./job/shared.ts";
export {
  assertBackgroundReplaySafety,
  classifyBackgroundError,
  InvalidBackgroundPayloadError,
  PermanentBackgroundError,
  storedReplaySafety,
} from "./error.ts";
export type { BackgroundReplaySafety } from "./error.ts";
export {
  backgroundErrorMessage,
  encodeBackgroundPayload,
  ownedRunningAttempt,
  resolveClaimedAttemptNumber,
  sendQueueBatch,
} from "./persistence.ts";
export {
  backgroundRecoverableFirst,
  backgroundRecoverableScheduleFirst,
  backgroundStaleDispatch,
  backgroundStaleLease,
  backgroundStaleUpdatedAt,
  backgroundWaitingStatuses,
  normalizeTimestamp,
  observedBackgroundAttempt,
  unreadableInstant,
} from "./instant.ts";
export {
  BACKGROUND_DISPATCH_STALE_MS,
  BACKGROUND_FAIR_LANE,
  BACKGROUND_SCHEDULE_MAX_ATTEMPTS,
  backgroundLeaseUntil,
  backgroundRetryAvailableAt,
  backgroundTransportDelaySeconds,
  backgroundTransportRetry,
} from "@platform/queue/timing.ts";
export type { BackgroundHost } from "./open.ts";
export type {
  DirectEventDeliveryEnvelope,
  EventDeliveryEnvelope,
  PersistentEventDeliveryEnvelope,
  QueueConsumeOutcome,
  QueueDeliveryContext,
} from "@platform/queue/transport.ts";
export { QueueBatchSendError, unconfirmedQueueBatchMessages } from "@platform/queue/transport.ts";
export type { BackgroundPersistenceDependencies } from "./dependencies.ts";
export type { createBackgroundDispatcher } from "./dispatcher.ts";
export type { BackgroundCatalog } from "./catalog.ts";
export { assertBackgroundDefinitionKey, assertBackgroundDefinitionRevision } from "./definition-key.ts";
export { catchupQueueScope, chronologicalCandidates } from "./candidate-page.ts";
export { catchupClaimPredicate, dispatchPersistentCatchup } from "./catchup.ts";
export { tryResolveBackgroundDefinition } from "./resolve.ts";
export { defineBackgroundDefinitionRegistry } from "./definition-registry.ts";
export type { ReadonlyRegistry } from "./registry.ts";
export { completionChunkSize, prepareCompletionCountStatements } from "./completion.ts";
export type { CompletionCountSource } from "./completion.ts";
export {
  readyQueueJobsQuery,
  dispatchReadyQueueJobs,
  prepareNormalizeQueueAvailableAt,
  recoverStaleQueueJobs,
} from "./maintenance.ts";
export {
  assertNoUnfinishedJobs,
  assertNoUnfinishedJobsInQueue,
  prepareRetireBackgroundDefinition,
  prepareReviseBackgroundDefinition,
  prepareInsertBackgroundDefinition,
  activeScheduleRegistration,
  readActiveBackgroundDefinitions,
  readActiveJobRevisionTime,
  readBackgroundDefinitionVersions,
  readBackgroundDefinitions,
} from "./definition-store.ts";
export type { PersistedBackgroundDefinitionRow } from "./definition-store.ts";
export { createBackgroundDefinitionManifest } from "./manifest.ts";
export type { BackgroundDefinitionManifestEntry } from "./manifest.ts";
export type { BackgroundDefinitions };

export async function cleanCompletedBackgroundRecords(database: Database, limit: number) {
  const { cleanCompletedBackgroundRecords: clean } = await import("./retention.ts");
  return clean(database, limit);
}

export async function loadBackgroundDefinitions(input: Readonly<{
  queues: QueueRegistry;
  modules: readonly BackgroundModule[];
  verifyHandlers?: boolean;
}>): Promise<BackgroundDefinitions> {
  const { loadBackgroundDefinitions: load } = await import("./definitions.ts");
  return load(input);
}
