import type { Database } from "@platform/capability/contracts.ts";
import { mysqlColumn } from "@platform/database/catalog.ts";
import { schema } from "@platform/database/schema.ts";

const table = "chat_submissions";
const addPagePath = schema.alter(table, t => {
  t.string("page_path", 500).nullable();
});
const addLocale = schema.alter(table, t => {
  t.string("locale", 35).ascii().nullable();
});

export async function migrate(database: Database) {
  const pagePath = database.dialect === "mysql" && await mysqlColumn(database, table, "page_path");
  const locale = database.dialect === "mysql" && await mysqlColumn(database, table, "locale");
  return [
    ...(pagePath ? [] : addPagePath.statements(database)),
    ...(locale ? [] : addLocale.statements(database)),
  ];
}
