import { requestService } from "../http/function";

export const scheduleReplayableStatuses = [
  "failed",
  "consume_failed",
  "unknown_outcome",
] as const;

export type ScheduleReplayableStatus = (typeof scheduleReplayableStatuses)[number];
export type ScheduleConsumer = "running" | "idle" | "stalled" | "disabled";

export type ScheduleDescriptor = Readonly<{
  key: string;
  revision: number;
  cron: string;
  replaySafety: "safe" | "idempotent" | "manual";
}>;

export type ScheduleRegistry = Readonly<{
  schedules: readonly ScheduleDescriptor[];
}>;

export type ScheduleClock = Readonly<{
  scheduleKey: string;
  revision: number;
  enabled: boolean;
  intervalSeconds: number;
  anchorAt: string;
  nextRunAt: string;
  lastScheduledAt: string | null;
  updatedAt: string;
}>;

export type ScheduleStats = Readonly<{
  total: number;
  byStatus: Readonly<Record<string, number>>;
}>;

export type ScheduleRuntime = Readonly<{
  checkedAt: string;
  enabled: number;
  disabled: number;
  overdue: number;
  oldestOverdueAt: string | null;
  running: number;
  consumer: ScheduleConsumer;
  clocks: readonly ScheduleClock[];
  stats: ScheduleStats;
}>;

export type ScheduleRun = Readonly<{
  id: string;
  scheduleKey: string;
  scheduledAt: string;
  triggerSource: string;
  status: string;
  maxAttempts: number;
  attemptCount: number;
  currentAttemptId: string | null;
  leaseUntil: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}>;

export type ScheduleRunListQuery = Readonly<{
  scheduleKey?: string;
  status?: string;
  cursor?: string;
  limit?: number;
}>;

export type ScheduleRunList = Readonly<{
  items: readonly ScheduleRun[];
  nextCursor?: string;
  limit: number;
  stats: ScheduleStats;
}>;

export type ScheduleTriggerResult = Readonly<{
  accepted: boolean;
  runId: string | null;
  status: string | null;
}>;

export type ScheduleReplayInput = Readonly<{
  statuses: readonly ScheduleReplayableStatus[];
  runId?: string;
  runIds?: readonly string[];
  scheduleKey?: string;
}>;

export type ScheduleReplayResult = Readonly<{
  replayed: number;
  skipped: number;
  failed: number;
  remaining: number;
  limit: number;
}>;

export const scheduleApi = {
  setEnabled: (input: Readonly<{ scheduleKey: string; enabled: boolean }>) =>
    requestService<{ enabled: boolean }>("POST", "admin/schedule/clock-update", input),
  readRegistry: () => requestService<ScheduleRegistry>("GET", "admin/schedule/registry-read"),
  readRuntime: () => requestService<ScheduleRuntime>("GET", "admin/schedule/runtime-read"),
  listRuns: (input: ScheduleRunListQuery = {}) =>
    requestService<ScheduleRunList>("GET", "admin/schedule/run-list", input),
  readRun: (runId: string) =>
    requestService<{ run: ScheduleRun }>("GET", "admin/schedule/run-read", { runId }),
  trigger: (input: Readonly<{ scheduleKey: string; scheduledAt?: string }>) =>
    requestService<ScheduleTriggerResult>("POST", "admin/schedule/run-trigger", input),
  replay: (input: ScheduleReplayInput) =>
    requestService<ScheduleReplayResult>("POST", "admin/schedule/run-replay", input),
};
