import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import {
  completionChunkSize,
  prepareCompletionCountStatements,
  type CompletionCountSource,
} from "../queue/service.ts";

const selectDueEventPage =
  "select id,case when dedupe_key is null then 0 else 1 end as keyed from event_log where cleanup_due_at<=? order by cleanup_due_at,id limit ?";
const claimCompletedEvents = (idPlaceholders = "?") =>
  orm()
    .table("event_log")
    .updateRaw("delivery_plan=?")
    .whereRaw(`id in (${idPlaceholders}) and status='completed' and dedupe_key is null`);
const deleteClaimedEventAttempts = (idPlaceholders = "?") =>
  orm()
    .table("event_delivery_attempts")
    .deleteFrom()
    .whereRaw(
      `delivery_id in (select id from event_deliveries where event_id in (select id from event_log where id in (${idPlaceholders}) and status='completed' and dedupe_key is null and delivery_plan=?))`,
    );
const deleteClaimedEventDeliveries = (idPlaceholders = "?") =>
  orm()
    .table("event_deliveries")
    .deleteFrom()
    .whereRaw(
      `event_id in (select id from event_log where id in (${idPlaceholders}) and status='completed' and dedupe_key is null and delivery_plan=?)`,
    );
const deleteClaimedEvents = (idPlaceholders = "?") =>
  orm()
    .table("event_log")
    .deleteFrom()
    .whereRaw(
      `id in (${idPlaceholders}) and status='completed' and dedupe_key is null and delivery_plan=?`,
    );
const deleteDedupedEventAttempts = (idPlaceholders = "?") =>
  orm()
    .table("event_delivery_attempts")
    .deleteFrom()
    .whereRaw(
      `delivery_id in (select id from event_deliveries where event_id in (${idPlaceholders}))`,
    );
const deleteDedupedEventDeliveries = (idPlaceholders = "?") =>
  orm()
    .table("event_deliveries")
    .deleteFrom()
    .whereRaw(`event_id in (${idPlaceholders})`);
const compactDedupedEventPayload = (ids = "?") =>
  `update event_log set payload='{}',delivery_plan='[]',cleanup_due_at=null where id in (${ids}) and cleanup_due_at is not null`;

export const completedEventCountSource = {
  scope: "event",
  table: "event_log",
  keyColumn: "event_key",
  marker: "delivery_plan",
} as const satisfies CompletionCountSource;

export const eventCleanupSql = [
  selectDueEventPage,
  claimCompletedEvents().compile().sql,
  deleteClaimedEventAttempts().compile().sql,
  deleteClaimedEventDeliveries().compile().sql,
  deleteClaimedEvents().compile().sql,
  deleteDedupedEventAttempts().compile().sql,
  deleteDedupedEventDeliveries().compile().sql,
  compactDedupedEventPayload(),
];

export async function cleanCompletedEvents(database: Database, limit: number, now: string) {
  const { results: rows } = await database.prepare(selectDueEventPage).bind(now, limit)
    .all<{ id: string; keyed: number }>();
  const unkeyed: string[] = [];
  const keyed: string[] = [];
  for (const row of rows) {
    if (Number(row.keyed)) keyed.push(row.id);
    else unkeyed.push(row.id);
  }
  let deleted = 0;
  for (const ids of chunkIds(unkeyed)) {
    const ph = placeholders(ids.length);
    const token = cleanupToken();
    const results = await database.batch([
      claimCompletedEvents(ph).on(database).statement(token, ...ids),
      ...prepareCompletionCountStatements(database, completedEventCountSource, ids, token, now),
      deleteClaimedEventAttempts(ph).on(database).statement(...ids, token),
      deleteClaimedEventDeliveries(ph).on(database).statement(...ids, token),
      deleteClaimedEvents(ph).on(database).statement(...ids, token),
    ]);
    deleted += written(results.at(-1));
  }
  for (const ids of chunkIds(keyed)) {
    const ph = placeholders(ids.length);
    await database.batch([
      deleteDedupedEventAttempts(ph).on(database).statement(...ids),
      deleteDedupedEventDeliveries(ph).on(database).statement(...ids),
      database.prepare(compactDedupedEventPayload(ph)).bind(...ids),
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
