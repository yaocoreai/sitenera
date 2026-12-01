import type { ScheduleDefinition } from "../schedule/service.ts";
import { defineScheduleHandler } from "./handler.ts";
import type { JobDefinition } from "./job/definition.ts";
import type { Queue } from "./model/contracts.ts";

export function defineScheduledJobHandler<T>(
  schedule: ScheduleDefinition,
  job: JobDefinition<T>,
  payload: (scheduledAt: string) => T,
) {
  return defineScheduleHandler(schedule, {
    required: ["queue"],
    create(capabilities) {
      const queue = capabilities.get("queue") as Queue;
      return async ({ scheduledAt }, context) => {
        await enqueueScheduledJob(queue, schedule, job, scheduledAt, payload(scheduledAt), context.requestId);
      };
    },
  });
}

export async function enqueueScheduledJob<T>(
  queue: Queue,
  schedule: ScheduleDefinition,
  job: JobDefinition<T>,
  scheduledAt: string,
  payload: T,
  traceId: string,
) {
  const intent = `${schedule.key}:${scheduledAt}`;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(intent));
  await queue.enqueue({
    job,
    payload,
    idempotencyKey: intent,
    intentFingerprint: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join(""),
    traceId,
  });
}
