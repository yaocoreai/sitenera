

export type BackgroundExecutionContext = Readonly<{
  executionId: string;
  requestId: string;
  triggeredAt: string;
  attempt: number;
  signal: AbortSignal;
  extendLease?: () => Promise<boolean>;
}>;

export type JobExecutionContext = BackgroundExecutionContext &
  Readonly<{
    jobId: string;
    queueKey: string;
    parentJobId?: string;
  }>;

export type SubscriberExecutionContext = BackgroundExecutionContext &
  Readonly<{
    eventId: string;
    deliveryId?: string;
    subscriberKey: string;
  }>;

export type ScheduleExecutionContext = BackgroundExecutionContext &
  Readonly<{
    scheduledAt: string;
    triggerSource: "cron" | "manual" | "recovery";
    reportCleanup?: (counts: { jobs: number; events: number; schedules: number }) => void;
  }>;
