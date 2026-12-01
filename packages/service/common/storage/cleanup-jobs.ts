import { s, type Infer } from "@platform/schema/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { defineJob } from "../queue/service.ts";
import { defineJobModules, defineScheduleModules } from "../queue/service.ts";
import { defineSchedule } from "../schedule/service.ts";
import type { Storage } from "./contracts.ts";

const canonicalTimestamp = s.transform<string, string>({
  name: "canonical_timestamp",
  transform: (value) => new Date(value).toISOString(),
});
const cleanupExpiredPayload = s.object({
  now: s.string().datetime().transform(canonicalTimestamp),
  limit: s.integer().min(1).max(500),
});
const cleanupSessionPayload = s.object({
  storageKey: s.string().min(1),
  sessionId: s.string().min(1),
  before: s.string().datetime().transform(canonicalTimestamp),
});
const sweepPhysicalDeletesPayload = s.object({
  limit: s.integer().min(1).max(500),
});
type CleanupExpiredPayload = Infer<typeof cleanupExpiredPayload>;
type SweepPhysicalDeletesPayload = Infer<typeof sweepPhysicalDeletesPayload>;

export const storageCleanupUploadSessionJob = defineJob({
  key: "storage.cleanup-upload-session",
  revision: 4,
  delivery: "persistent",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 3,
  replaySafety: "idempotent",
  payload: cleanupSessionPayload,
});

export const storageCleanupExpiredUploadSessionsJob = defineJob({
  key: "storage.cleanup-expired-upload-sessions",
  revision: 4,
  delivery: "persistent",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 3,
  replaySafety: "idempotent",
  payload: cleanupExpiredPayload,
});

export const storageSweepPhysicalDeletesJob = defineJob({
  key: "storage.sweep-physical-deletes",
  revision: 1,
  delivery: "persistent",
  defaultQueueKey: "default",
  payloadVersion: 1,
  maxAttempts: 3,
  replaySafety: "idempotent",
  payload: sweepPhysicalDeletesPayload,
});

export const storageCleanupJobModules = defineJobModules({
  definitions: [
    storageCleanupUploadSessionJob,
    storageCleanupExpiredUploadSessionsJob,
    storageSweepPhysicalDeletesJob,
  ],
  loadHandlers: () => import("./cleanup-job-handlers.ts"),
});

export const storageUploadCleanupSchedule = defineSchedule({
  key: "storage.cleanup-expired-upload-sessions",
  revision: 3,
  cron: "*/15 * * * *",
  replaySafety: "idempotent",
});

export const storagePhysicalDeleteSweepSchedule = defineSchedule({
  key: "storage.sweep-physical-deletes",
  revision: 1,
  cron: "*/30 * * * *",
  replaySafety: "idempotent",
});

export const storageUploadCleanupScheduleModules = defineScheduleModules({
  definitions: [storageUploadCleanupSchedule, storagePhysicalDeleteSweepSchedule],
  loadHandlers: () => import("./cleanup-schedule-handler.ts"),
});

type StorageJobs = Readonly<{
  database: Database;
  storage: Storage;
  queue?: Queue;
}>;

export async function cleanupStorageUploadSession(payload: unknown, capabilities: StorageJobs) {
  const parsed = cleanupSessionPayload.parse(payload);
  const sessions = await uploadSessions(capabilities);
  await sessions.cleanupSession(parsed.sessionId, parsed.before);
}

export async function cleanupExpiredStorageUploadSessions(
  payload: unknown,
  capabilities: StorageJobs,
  traceId: string,
) {
  const parsed = cleanupExpiredPayload.parse(payload);
  const sessions = await uploadSessions(capabilities);
  const pending = await sessions.listPendingCleanup(parsed.now, parsed.limit);
  const queue = requiredQueue(capabilities);
  for (const session of chunk(pending, 5)) {
    await Promise.all(
      session.map((item) =>
        queue.enqueue({
          job: storageCleanupUploadSessionJob,
          payload: {
            storageKey: item.storage_key,
            sessionId: item.id,
            before: parsed.now,
          },
          traceId,
          dedupeKey: `${storageCleanupUploadSessionJob.key}:${item.storage_key}:${item.id}`,
        }),
      ),
    );
  }
  if (pending.length === parsed.limit) {
    await queue.enqueue({
      job: storageCleanupExpiredUploadSessionsJob,
      payload: parsed,
      traceId,
      dedupeKey: `${storageCleanupExpiredUploadSessionsJob.key}:${traceId}:${pending.at(-1)?.id}`,
    });
  }
}

export async function sweepStoragePhysicalDeletes(
  payload: unknown,
  capabilities: StorageJobs,
  traceId: string,
) {
  const parsed = sweepPhysicalDeletesPayload.parse(payload);
  const { createStorageCatalog } = await import("./catalog.ts");
  const result = await createStorageCatalog(capabilities.database, capabilities.storage).sweepPhysicalDeletes(
    parsed.limit,
  );
  if (result.remainingPossible) {
    await requiredQueue(capabilities).enqueue({
      job: storageSweepPhysicalDeletesJob,
      payload: parsed,
      traceId,
      dedupeKey: `${storageSweepPhysicalDeletesJob.key}:${traceId}:${result.lastEntryId ?? "continue"}`,
    });
  }
}

export async function scheduleStorageUploadCleanup(queue: Queue, traceId: string, scheduledAt: string) {
  await queue.enqueue({
    job: storageCleanupExpiredUploadSessionsJob,
    payload: { now: scheduledAt, limit: 100 } satisfies CleanupExpiredPayload,
    traceId,
    dedupeKey: `${storageCleanupExpiredUploadSessionsJob.key}:${traceId}`,
  });
}

export async function scheduleStoragePhysicalDeleteSweep(queue: Queue, traceId: string) {
  await queue.enqueue({
    job: storageSweepPhysicalDeletesJob,
    payload: { limit: 100 } satisfies SweepPhysicalDeletesPayload,
    traceId,
    dedupeKey: `${storageSweepPhysicalDeletesJob.key}:${traceId}`,
  });
}

async function uploadSessions(capabilities: StorageJobs) {
  const { createStorageUploadSessions } = await import("./upload-session.ts");
  return createStorageUploadSessions(capabilities.database, capabilities.storage);
}

function requiredQueue(capabilities: StorageJobs) {
  if (!capabilities.queue) throw new Error("Queue capability is required for upload cleanup");
  return capabilities.queue;
}

function chunk<T>(values: readonly T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    groups.push(values.slice(index, index + size));
  }
  return groups;
}
