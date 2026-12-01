import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import {
  completionChunkSize,
  prepareCompletionCountStatements,
  type CompletionCountSource,
} from "../queue/service.ts";

const finishedScheduleSlot =
  "(not exists(select 1 from schedule_definitions where schedule_definitions.schedule_key=schedule_runs.schedule_key) or scheduled_at<(select schedule_definitions.next_run_at from schedule_definitions where schedule_definitions.schedule_key=schedule_runs.schedule_key))";
const selectCompletedScheduleIds =
  `select id from schedule_runs where status='completed' and completed_at<=? and ${finishedScheduleSlot} order by completed_at,id limit ?`;
const claimCompletedSchedules = (idPlaceholders = "?") =>
  orm()
    .table("schedule_runs")
    .updateRaw("error_message=?")
    .whereRaw(`id in (${idPlaceholders}) and status='completed' and ${finishedScheduleSlot}`);
const deleteClaimedSchedules = (idPlaceholders = "?") =>
  orm()
    .table("schedule_runs")
    .deleteFrom()
    .whereRaw(`id in (${idPlaceholders}) and status='completed' and error_message=?`);

export const completedScheduleCountSource = {
  scope: "schedule",
  table: "schedule_runs",
  keyColumn: "schedule_key",
  marker: "error_message",
} as const satisfies CompletionCountSource;

export const scheduleCleanupSql = [
  selectCompletedScheduleIds,
  claimCompletedSchedules().compile().sql,
  deleteClaimedSchedules().compile().sql,
];

export async function cleanCompletedSchedules(database: Database, limit: number, now: string) {
  const { results: rows } = await database.prepare(selectCompletedScheduleIds).bind(now, limit).all<{ id: string }>();
  if (!rows.length) return 0;
  let total = 0;
  for (const ids of chunkIds(rows.map((row) => row.id))) {
    const ph = placeholders(ids.length);
    const token = cleanupToken();
    const results = await database.batch([
      claimCompletedSchedules(ph).on(database).statement(token, ...ids),
      ...prepareCompletionCountStatements(
        database,
        completedScheduleCountSource,
        ids,
        token,
        now,
      ),
      deleteClaimedSchedules(ph).on(database).statement(...ids, token),
    ]);
    total += written(results.at(-1));
  }
  return total;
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
