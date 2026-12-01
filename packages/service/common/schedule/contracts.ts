import type { ScheduleDefinition, ScheduleTriggerSource } from "./definition.ts";
import type { BackgroundReplaySafety } from "../queue/service.ts";

export type ScheduleDescriptor = Readonly<{
  key: string;
  revision: number;
  cron: string;
  replaySafety: BackgroundReplaySafety;
}>;

export type ScheduleRunAcceptance = Readonly<
  | { accepted: true; runId: string }
  | {
      accepted: false;
      status:
        | "running"
        | "completed"
        | "unknown_outcome"
        | "failed"
        | "consume_failed"
        | "missing";
    }
>;

export type BackgroundDrainControl = {
  drainUntilMs?: number;
  failedQueueKeys: Set<string>;
  stop: { current: boolean };
};

export type BackgroundCycleResult = Readonly<{
  backlogUnavailable?: true;
  schedulesClaimed: number;
  schedulesDispatched: number;
  schedulesFailed: number;
  schedulesOverdue: number;
  eventsRecovered: number;
  eventsDispatched: number;
  eventsDispatchFailed: number;
  eventsReady: number;
  queueRecovered: number;
  queueDispatched: number;
  queueDispatchFailed: number;
  queueReady: number;
  queueOldestReadyAt: string | null;
  jobsCleaned: number;
  eventsCleaned: number;
  schedulesCleaned: number;
}>;

export interface Schedule {
  describe(): Readonly<{ schedules: readonly ScheduleDescriptor[] }>;
  trigger(
    input: Readonly<{
      schedule: ScheduleDefinition | string;
      scheduledAt: string;
      triggerSource: ScheduleTriggerSource;
      traceId: string;
    }>,
  ): Promise<ScheduleRunAcceptance>;
  runDue(
    input?: Readonly<{
      now?: string;
      scheduleThrough?: string;
      limit?: number;
      maxPasses?: number;
      skipSchedules?: boolean;
      catchupOnly?: boolean;
      recoverStale?: boolean;
      signal?: AbortSignal;
      drain?: BackgroundDrainControl;
    }>,
  ): Promise<BackgroundCycleResult>;
}
