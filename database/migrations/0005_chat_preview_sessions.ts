import type { Database } from "@platform/capability/contracts.ts";
import { findTable, mysqlIndexColumns } from "@platform/database/catalog.ts";
import { schema } from "@platform/database/schema.ts";

export const previousChecksums = [
  "0baa1fa1d3baad9145a0942ce49b053184bb10391ec278fa6c616e85ec64733f",
];

const table = "chat_preview_sessions";
const expiryIndex = "chat_preview_sessions_expiry_idx";
const create = schema.create(table, (t) => {
  t.string("token_hash", 64).ascii().primary();
  t.string("scope", 64).ascii();
  t.string("lease", 36).ascii().default("");
  t.string("leased_until", 32).ascii().default("");
  t.string("expires_at", 32).ascii();
  t.text("state_json");
  t.index(["expires_at"], expiryIndex);
});

export async function migrate(database: Database) {
  const statements = create.statements(database);
  if (database.dialect !== "mysql" || !await findTable(database, table)) return statements;

  await database.prepare(`select token_hash, scope, lease, leased_until, expires_at, state_json from ${table} limit 0`).all();
  const indexes = await mysqlIndexColumns(database, table);
  const primary = indexes.filter((column) => column.name === "PRIMARY");
  if (primary.length !== 1 || primary[0]?.column_name !== "token_hash" || Number(primary[0].non_unique) !== 0 || primary[0].sub_part !== null) {
    throw new Error("Unexpected chat preview sessions primary key");
  }
  const expiry = indexes.filter((column) => column.name === expiryIndex);
  if (!expiry.length) return statements.slice(1);
  if (expiry.length !== 1 || expiry[0]?.column_name !== "expires_at" || Number(expiry[0].non_unique) !== 1 || expiry[0].sub_part !== null) {
    throw new Error("Unexpected chat preview sessions expiry index");
  }
  return [];
}
