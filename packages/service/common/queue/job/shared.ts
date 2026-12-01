import type { Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import type { QueueDefinition } from "../model/definition.ts";
import type { JobDefinition } from "./definition.ts";

export function assertDirectQueue(job: JobDefinition, queue: QueueDefinition) {
  if (queue.transport.deadLetter !== true)
    throw new TypeError(`Direct Job ${job.key} requires a dead-letter Queue`);
  if (job.maxAttempts > queue.transport.maxDeliveryAttempts)
    throw new TypeError(
      `Direct Job ${job.key} maxAttempts exceeds Queue ${queue.key} transport attempts`,
    );
}

const pendingJobStatuses = ["recorded", "dispatch_failed", "dispatching", "dispatched", "consume_failed"];
const pendingStatusList = pendingJobStatuses.map(status => "'" + status + "'").join(",");

export async function expirePendingJob(
  database: Database,
  jobId: string,
  now: string,
) {
  return settleDueJobs(database, now, [jobId]);
}

export async function expireDueJobs(
  database: Database,
  now: string,
  limit = 100,
) {
  const due = await orm(database).table("queue_job_records")
    .whereIn("status", pendingJobStatuses)
    .where("not_after", "<=", now)
    .orderBy("not_after").orderBy("id").limit(limit)
    .select("id").get<{ id: string }>();
  const ids = due.map(row => row.id);
  for (let offset = 0; offset < ids.length; offset += 97) {
    await settleDueJobs(database, now, ids.slice(offset, offset + 97));
  }
}

async function settleDueJobs(
  database: Database,
  now: string,
  ids: readonly string[],
) {
  const idPredicate = ` and id in (${ids.map(() => "?").join(",")})`;
  const db = orm(database);
  const settled = await database.batch([
    db
      .table("queue_job_records")
      .updateRaw(
        "status='unknown_outcome',dispatch_claim_id=null,current_attempt_id=null,lease_until=null,error_message='Interrupted Job reached its deadline',updated_at=?",
      )
      .whereRaw(
        `status in (${pendingStatusList}) and not_after is not null and not_after<=? and replay_safety='manual' and attempt_count=0 and exists (select 1 from queue_job_attempts where job_id=queue_job_records.id and status='interrupted')${idPredicate}`,
      )
      .statement(now, now, ...ids),
    db
      .table("queue_job_records")
      .updateRaw(
        "status='expired',dispatch_claim_id=null,current_attempt_id=null,lease_until=null,completed_at=coalesce(completed_at,?),error_message=case when attempt_count=0 and not exists(select 1 from queue_job_attempts where job_id=queue_job_records.id) then 'Job expired before execution' else 'Job expired before another attempt' end,updated_at=?",
      )
      .whereRaw(
        `status in (${pendingStatusList}) and not_after is not null and not_after<=?${idPredicate}`,
      )
      .statement(now, now, now, ...ids),
  ]);
  if (settled[0]?.rowsWritten) return "unknown_outcome" as const;
  if (settled[1]?.rowsWritten) return "expired" as const;
}
