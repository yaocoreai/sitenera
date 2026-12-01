import { orm } from "@platform/database/builder.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";

function aggregateEventStatement(
  database: Database,
  eventId: string,
) {
  const db = orm(database);
  const now = new Date().toISOString();
  return db
    .table("event_log")
    .updateRaw(
      "status=case when exists(select 1 from event_deliveries where event_id=? and status='unknown_outcome') then 'unknown_outcome' when exists(select 1 from event_deliveries where event_id=? and status='dead_letter') then 'failed' else 'completed' end,terminal_at=?,cleanup_due_at=case when not exists(select 1 from event_deliveries where event_id=? and status in ('dead_letter','unknown_outcome')) then ? else null end",
      eventId,
      eventId,
      now,
      eventId,
      now,
    )
    .whereRaw(
      "id=? and status='recorded' and not exists(select 1 from event_deliveries where event_id=? and status not in ('completed','dead_letter','unknown_outcome'))",
      eventId,
      eventId,
    )
    .statement();
}

export async function settleEventDeliveries(
  database: Database,
  eventIds: readonly string[],
  changes: readonly DatabaseStatement[],
) {
  if (!eventIds.length) return database.batch(changes);
  const ids = [...new Set(eventIds)].sort();
  const locks = database.dialect === "sqlite" ? [] : ids.map(id =>
    orm(database).table("event_log").updateRaw("status=status").whereRaw("id=?").statement(id),
  );
  const results = await database.batch([
    ...locks,
    ...changes,
    ...ids.map(id => aggregateEventStatement(database, id)),
  ]);
  return results.slice(locks.length, locks.length + changes.length);
}
