import type { Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { prepareNormalizeEventAvailableAt } from "../event/service.ts";
import { prepareNormalizeQueueAvailableAt, unreadableInstant } from "../queue/service.ts";

export async function repairUnreadableClocks(database: Database, now: string, limit: number) {
  const db = orm(database);
  const disableInvalidSchedules = db
    .table("schedule_definitions")
    .updateRaw("enabled=0,updated_at=?")
    .whereRaw(
      `schedule_key in (select schedule_key from (select schedule_key from schedule_definitions where enabled=1 and ${unreadableInstant("next_run_at")} order by schedule_key limit ?) as selected)`,
    )
    .statement(now, limit);
  const results = await database.batch([
    prepareNormalizeQueueAvailableAt(database, now, limit),
    prepareNormalizeEventAvailableAt(database, now, limit),
    disableInvalidSchedules,
  ]);
  return results.some(result => Number(result.rowsWritten ?? 0) >= limit);
}
