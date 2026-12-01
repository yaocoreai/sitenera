import { requestService } from "../http/function";

export const queueReplayableStatuses = [
  "dispatch_failed",
  "consume_failed",
  "dead_letter",
  "unknown_outcome",
] as const;

export const queueCancellableStatuses = [
  "recorded",
  "dispatching",
  "dispatched",
  "running",
] as const;

export type QueueReplayableStatus = (typeof queueReplayableStatuses)[number];
export type QueueCancellableStatus = (typeof queueCancellableStatuses)[number];
export type QueueConsumer = "running" | "idle" | "stalled" | "disabled";

export type QueueRuntime = Readonly<{
  checkedAt: string;
  ready: number;
  oldestReadyAt: string | null;
  running: number;
  consumer: QueueConsumer;
}>;

export type QueueReplayResult = Readonly<{
  replayed: number;
  dispatched: number;
  dispatchFailed: number;
  waiting: number;
}>;

export type QueueJobStatus =
  | "recorded"
  | "dispatching"
  | "dispatched"
  | "dispatch_failed"
  | "running"
  | "completed"
  | "consume_failed"
  | "dead_letter"
  | "unknown_outcome"
  | (string & {});

export type QueueJob = Readonly<{
  id: string;
  queueKey: string;
  jobKey: string;
  payload: unknown;
  payloadVersion: number;
  status: QueueJobStatus;
  dedupeKey: string | null;
  idempotencyKey: string | null;
  intentFingerprint: string | null;
  runAt: string;
  availableAt: string;
  notAfter: string | null;
  maxAttempts: number;
  parentJobId: string | null;
  attemptCount: number;
  currentAttemptId: string | null;
  traceId: string | null;
  dispatchedAt: string | null;
  completedAt: string | null;
  leaseUntil: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}>;

export type QueueJobAttempt = Readonly<{
  id: string;
  jobId?: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}>;

export type QueueJobDetail = Readonly<{
  job: QueueJob;
  attempts: readonly QueueJobAttempt[];
}>;

export type QueueJobListQuery = Readonly<{
  queueKey?: string;
  jobKey?: string;
  status?: string;
  cursor?: string;
  limit?: number;
}>;

export type QueueJobList = Readonly<{
  items: readonly QueueJob[];
  nextCursor?: string;
  limit: number;
  stats: Readonly<{
    total: number;
    byStatus: Readonly<Record<string, number>>;
  }>;
}>;

export type QueueDefinition = Readonly<{
  key: string;
  revision?: number;
  transport: Readonly<{
    maxDeliveryAttempts: number;
    deadLetter?: boolean;
  }>;
}>;

export type JobDefinition = Readonly<{
  key: string;
  revision: number;
  delivery: "persistent" | "direct";
  defaultQueueKey: string;
  payloadVersion: number;
  maxAttempts: number;
  replaySafety: "safe" | "idempotent" | "manual";
}>;

export type QueueRegistry = Readonly<{
  queues: readonly QueueDefinition[];
  jobs: readonly JobDefinition[];
}>;

export type QueueReplayInput = Readonly<{
  statuses: readonly QueueReplayableStatus[];
  jobId?: string;
  queueKey?: string;
  jobKey?: string;
}>;

export const queueApi = {
  readRegistry: () => requestService<QueueRegistry>("GET", "admin/queue/registry-read"),
  readRuntime: () => requestService<QueueRuntime>("GET", "admin/queue/runtime-read"),
  listJobs: (input: QueueJobListQuery = {}) =>
    requestService<QueueJobList>("GET", "admin/queue/job-list", input),
  readJob: (jobId: string) =>
    requestService<QueueJobDetail>("GET", "admin/queue/job-read", { jobId }),
  replay: (input: QueueReplayInput) =>
    requestService<QueueReplayResult>("POST", "admin/queue/job-replay", input),
  cancel: (jobIds: readonly string[]) =>
    requestService<{ cancelled: number }>("POST", "admin/queue/job-cancel", { jobIds }),
};
