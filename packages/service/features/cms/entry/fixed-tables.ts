import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";

export async function fixedTablesExist(database: Database, names: readonly string[]) {
  const tables = [...new Set(names)];
  for (let offset = 0; offset < tables.length; offset += 99) {
    const chunk = tables.slice(offset, offset + 99);
    const db = orm(database);
    const rows = await db
      .table("sqlite_master")
      .select("name")
      .where("type", "table")
      .whereIn("name", chunk)
      .getResult<{ name: string }>();
    if (rows.results.length !== chunk.length) return false;
  }
  return true;
}
