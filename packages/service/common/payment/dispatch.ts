import type { PersistentJobPlan, Queue } from "../queue/model/contracts.ts";

export async function dispatchPaymentJob(queue: Queue, job: PersistentJobPlan): Promise<void> {
  try {
    await queue.consume({ kind: "job", delivery: "persistent", jobId: job.receipt.jobId, traceId: job.wakeup.traceId }, { attempt: 1 });
  } finally {
    await queue.dispatch(job);
  }
}
