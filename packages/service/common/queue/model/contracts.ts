import type { JobDefinition } from "../job/definition.ts";
import type { QueueDefinition } from "./definition.ts";
import type {
  BackgroundTransportEnvelope,
  QueueConsumeOutcome,
  QueueDeliveryContext,
} from "@platform/queue/transport.ts";
import type { BackgroundReplaySafety } from "../error.ts";
import type { DatabaseStatement } from "@platform/capability/contracts.ts";

export type EnqueueReceipt = Readonly<{
  jobId: string;
  jobKey: string;
  queueKey: string;
  delivery: "persistent" | "direct";
  status:
    | "recorded"
    | "dispatching"
    | "dispatched"
    | "dispatch_failed"
    | "duplicate"
    | "expired"
    | "cancelled"
    | "running"
    | "completed"
    | "consume_failed"
    | "dead_letter"
    | "unknown_outcome"
    | "missing";
}>;

export type EnqueueJobInput<TPayload> = Readonly<{
  job: JobDefinition<TPayload>;
  payload: TPayload;
  queueKey?: string;
  traceId?: string;
  dedupeKey?: string;
  idempotencyKey?: string;
  /**
   * Stable SHA-256 fingerprint of the caller-owned business intent. Required
   * with idempotencyKey. Common Job combines it with framework-owned Job and
   * scheduling metadata before persisting the final fingerprint.
   */
  intentFingerprint?: string;
  runAt?: string;
  notAfter?: string;
  parentJobId?: string;
  maxAttempts?: number;
}>;

export type PersistentJobPlan = Readonly<{
  receipt: EnqueueReceipt;
  statements: readonly DatabaseStatement[];
  wakeup: Readonly<{
    jobId: string;
    traceId: string;
    intentFingerprint?: string;
  }>;
}>;

export type PersistentJobCancellationPlan = Readonly<{
  jobId: string;
  statements: readonly DatabaseStatement[];
}>;

export type JobDescriptor = Readonly<{
  key: string;
  revision: number;
  delivery: "persistent" | "direct";
  defaultQueueKey: string;
  payloadVersion: number;
  maxAttempts: number;
  replaySafety: BackgroundReplaySafety;
}>;

export type JobWakeResult = Readonly<{
  jobId: string;
  status: string;
  dispatchOutcome?: "accepted" | "unconfirmed";
}>;

export interface JobPublisher {
  prepare<TPayload>(input: EnqueueJobInput<TPayload>): Promise<PersistentJobPlan>;
  prepareCancel(
    input: Readonly<{ jobId: string; reason: string }>,
  ): Promise<PersistentJobCancellationPlan>;
  enqueue<TPayload>(input: EnqueueJobInput<TPayload>): Promise<EnqueueReceipt>;
  enqueueBatch?<TPayload>(input: readonly EnqueueJobInput<TPayload>[]): Promise<readonly EnqueueReceipt[]>;
  dispatch(plan: PersistentJobPlan): Promise<void>;
  wake(
    input: Readonly<{
      jobId: string;
      traceId: string;
      now?: string;
    }>,
  ): Promise<JobWakeResult>;
}

export interface Queue extends JobPublisher {
  describe(): Readonly<{
    queues: readonly QueueDefinition[];
    jobs: readonly JobDescriptor[];
  }>;
  consume(
    envelope: Extract<BackgroundTransportEnvelope, { kind: "job" }>,
    delivery: QueueDeliveryContext,
  ): Promise<QueueConsumeOutcome>;
}
