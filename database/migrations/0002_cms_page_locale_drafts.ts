import type { Database } from "@platform/capability/contracts.ts";
import { mysqlColumn } from "@platform/database/catalog.ts";
import { schema } from "@platform/database/schema.ts";

export const previousChecksum = "d886709877190cc301552bbb0e3ee0b0612ad213e111fbf8706aafd6c64ec37c";

const table = "cms_page_locales";
const addPublished = schema.alter(table, t => {
  t.integer("published").default(1);
});

export async function migrate(database: Database) {
  if (database.dialect === "mysql") {
    const column = await mysqlColumn(database, table, "published");
    if (column) {
      if (!["int", "int(11)"].includes(column.type) || column.nullable !== "NO" || column.default_value !== "1" || column.extra !== "") {
        throw new Error("Unexpected page locale publication column");
      }
      return;
    }
  }
  return addPublished.statements(database);
}
