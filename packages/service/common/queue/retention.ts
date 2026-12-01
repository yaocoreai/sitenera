import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { completionChunkSize, completionCountSql, prepareCompletionCountStatements } from "./completion.ts";
import {
  cleanCompletedEvents,
  completedEventCountSource,
  eventCleanupSql,
} from "../event/service.ts";
import {
  cleanCompletedSchedules,
  completedScheduleCountSource,
  scheduleCleanupSql,
} from "../schedule/service.ts";

const selectDueJobPage =
  "select id,status,case when idempotency_key is null then 0 else 1 end as keyed from queue_job_records where cleanup_due_at<=? order by cleanup_due_at,id limit ?";
const claimCompletedJobs = (idPlaceholders = "?") =>
  orm()
    .table("queue_job_records")
    .updateRaw("error_message=?")
    .whereRaw(`id in (${idPlaceholders}) and status='completed' and idempotency_key is null`);
const deleteClaimedJobAttempts = (idPlaceholders = "?") =>
  orm()
    .table("queue_job_attempts")
    .deleteFrom()
    .whereRaw(
      `job_id in (select id from queue_job_records where id in (${idPlaceholders}) and status='completed' and idempotency_key is null and error_message=?)`,
    );
const deleteClaimedJobs = (idPlaceholders = "?") =>
  orm()
    .table("queue_job_records")
    .deleteFrom()
    .whereRaw(
      `id in (${idPlaceholders}) and status='completed' and idempotency_key is null and error_message=?`,
    );
const deleteIdempotentAttempts = (ids = "?") =>
  `delete from queue_job_attempts where job_id in (${ids})`;
const compactIdempotentJobPayload = (ids = "?") =>
  `update queue_job_records set payload='{}',error_message=null,cleanup_due_at=null where id in (${ids}) and cleanup_due_at is not null`;

const jobCompletionSource = {
  scope: "job",
  table: "queue_job_records",
  keyColumn: "job_key",
  marker: "error_message",
} as const;

export const backgroundCleanupSql = [
  selectDueJobPage,
  claimCompletedJobs().compile().sql,
  deleteClaimedJobAttempts().compile().sql,
  deleteClaimedJobs().compile().sql,
  deleteIdempotentAttempts(),
  compactIdempotentJobPayload(),
  ...eventCleanupSql,
  ...scheduleCleanupSql,
  ...completionCountSql(jobCompletionSource),
  ...completionCountSql(completedEventCountSource),
  ...completionCountSql(completedScheduleCountSource),
];

export async function cleanCompletedBackgroundRecords(
  database: Database,
  limit: number,
  now = new Date().toISOString(),
) {
  const jobs = await cleanCompletedJobs(database, limit, now);
  const events = await cleanCompletedEvents(database, limit, now);
  const schedules = await cleanCompletedSchedules(database, limit, now);
  return {
    jobs: jobs.deleted,
    events: events.deleted,
    schedules,
    hasMore: Math.max(jobs.selected, events.selected, schedules) >= limit,
  };
}

async function cleanCompletedJobs(database: Database, limit: number, now: string) {
  const { results: rows } = await database.prepare(selectDueJobPage).bind(now, limit)
    .all<{ id: string; status: string; keyed: number }>();
  const unkeyed: string[] = [];
  const cancelled: string[] = [];
  const keyed: string[] = [];
  for (const row of rows) {
    if (Number(row.keyed)) keyed.push(row.id);
    else if (row.status === "cancelled") cancelled.push(row.id);
    else unkeyed.push(row.id);
  }
  let deleted = 0;
  for (const ids of chunkIds(unkeyed)) {
    const ph = placeholders(ids.length);
    const token = cleanupToken();
    const results = await database.batch([
      claimCompletedJobs(ph).on(database).statement(token, ...ids),
      ...prepareCompletionCountStatements(database, jobCompletionSource, ids, token, now),
      deleteClaimedJobAttempts(ph).on(database).statement(...ids, token),
      deleteClaimedJobs(ph).on(database).statement(...ids, token),
    ]);
    deleted += written(results.at(-1));
  }
  for (const ids of chunkIds(cancelled)) {
    const ph = placeholders(ids.length);
    const results = await database.batch([
      database.prepare(`delete from queue_job_attempts where job_id in (select id from queue_job_records where id in (${ph}) and status='cancelled' and idempotency_key is null)`).bind(...ids),
      database.prepare(`delete from queue_job_records where id in (${ph}) and status='cancelled' and idempotency_key is null`).bind(...ids),
    ]);
    deleted += written(results.at(-1));
  }
  for (const ids of chunkIds(keyed)) {
    const ph = placeholders(ids.length);
    await database.batch([
      database.prepare(deleteIdempotentAttempts(ph)).bind(...ids),
      database.prepare(compactIdempotentJobPayload(ph)).bind(...ids),
    ]);
  }
  return { deleted, selected: rows.length };
}

function placeholders(count: number) {
  return Array.from({ length: count }, () => "?").join(",");
}

function chunkIds(ids: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += completionChunkSize) {
    chunks.push(ids.slice(index, index + completionChunkSize));
  }
  return chunks;
}

function cleanupToken() {
  return `cleanup:${crypto.randomUUID()}`;
}

function written(result: { rowsWritten?: number } | undefined) {
  return Number(result?.rowsWritten ?? 0);
}
