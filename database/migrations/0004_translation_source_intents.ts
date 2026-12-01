import { orm } from "@platform/database/builder.ts";
import { findTable, mysqlIndexColumns, postgresIndexes, sqliteTableDefinitions } from "@platform/database/catalog.ts";
import { expr } from "@platform/database/expression.ts";
import { schema } from "@platform/database/schema.ts";
import { splitSql } from "@platform/database/split-sql.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";

export const previousChecksums = [
  "4d1c92e6948bdd058b28de2dea8299f9bd62cb251f2ae84ad0929c86a90deac9",
  "aaa47951fad29ef0b524cbc49171c3a8c7fa1340832afa11b81914bc44da6676",
];

const destination = "translation_source_intents";
const source = "cms_translation_sources";
const indexColumns = ["group_key", "state", "attempted_at"];
const indexName = "translation_source_intents_pending_idx";
const create = schema.create(destination, t => {
  t.string("key", 628).binary().primary();
  t.string("group_key", 64).binary();
  t.string("token", 36);
  t.integer("content_revision");
  t.string("owner_type", 64).nullable();
  t.string("owner_id", 240).nullable();
  t.text("source_json").nullable();
  t.string("copy_key", 628).binary().nullable();
  t.string("state", 16);
  t.string("attempted_at", 64).default("");
  t.string("source_checksum", 64).nullable();
  t.index(indexColumns, indexName);
});

const old = (column: string) => expr.col("old_source." + column);
const current = (column: string) => expr.col("intent." + column);
const owner = (column: string) => expr.not(expr.isNull(old(column)));
const fields = {
  key: old("key"),
  group_key: expr.binaryText("site"),
  token: old("token"),
  content_revision: old("content_revision"),
  owner_type: expr.choose(owner("layout_id"), "layout",
    expr.choose(owner("template_id"), "template",
      expr.choose(owner("page_id"), "page", expr.choose(owner("asset_id"), "asset", null)))),
  owner_id: expr.coalesce(old("layout_id"), old("template_id"), old("page_id"), old("asset_id")),
  source_json: old("source_json"),
  copy_key: old("copy_key"),
  state: old("state"),
  attempted_at: old("attempted_at"),
  source_checksum: old("source_checksum"),
};

export async function migrate(database: Database) {
  const oldTable = await findTable(database, source);
  const newTable = await findTable(database, destination);
  if (!oldTable) {
    if (!newTable) throw new Error("Missing translation source tables");
    await verifyDestination(database);
    return;
  }

  const db = orm(database);
  const oldRows = db.table(source).as("old_source");
  const newRows = db.table(destination).as("intent");
  const corresponding = newRows.where(expr.eq(current("key"), old("key")));
  const selected = oldRows.project(...Object.values(fields));
  const drop = schema.drop(source).statement(database);

  if (database.dialect !== "mysql") {
    if (newTable) throw new Error("Both translation source tables already exist");
    const copy = newRows.insertFrom(Object.keys(fields), selected);
    return [...create.statements(database), copy.statement(), drop];
  }

  const [createTable, createIndex] = create.statements(database);
  if (!newTable) await createTable!.run();
  await verifyDestination(database, createIndex);

  await newRows.insertFrom(Object.keys(fields), selected.where(expr.not(corresponding.exists()))).run();
  const matching = corresponding.where(expr.all(...Object.entries(fields).map(([column, value]) =>
    column === "content_revision"
      ? expr.same(current(column), value)
      : expr.same(expr.binaryText(current(column)), expr.binaryText(value)))));
  const unmigrated = await oldRows.select("key").where(expr.not(matching.exists())).first();
  if (unmigrated) throw new Error("Translation source intents changed during migration");
  await drop.run();
}

async function verifyDestination(database: Database, createMissingIndex?: DatabaseStatement) {
  try {
    await orm(database).table(destination).select(...Object.keys(fields)).limit(0).get();
  } catch (cause) {
    throw new Error("Unexpected translation-source intent columns", { cause });
  }

  if (database.dialect === "mysql") {
    const indexes = await mysqlIndexColumns(database, destination);
    const primary = indexes.filter(column => column.name === "PRIMARY");
    if (primary.length !== 1 || primary[0]?.column_name !== "key" || Number(primary[0].non_unique) !== 0 || primary[0].sub_part !== null) {
      throw new Error("Unexpected translation-source intent primary key");
    }
    const pending = indexes.filter(column => column.name === indexName);
    if (!pending.length && createMissingIndex) {
      await createMissingIndex.run();
      return;
    }
    if (pending.length !== indexColumns.length || pending.some((column, offset) =>
      column.column_name !== indexColumns[offset] || Number(column.non_unique) !== 1 || column.sub_part !== null)) {
      throw new Error("Unexpected translation-source intent index definition");
    }
    return;
  }

  if (database.dialect === "postgres") {
    const indexes = await postgresIndexes(database, destination);
    const primary = indexes.find(index => index.indexname === destination + "_pkey");
    const pending = indexes.find(index => index.indexname === indexName);
    if (!primary?.indexdef.startsWith("CREATE UNIQUE INDEX ") || !primary.indexdef.replaceAll(" NULLS FIRST", "").endsWith(" USING btree (key)")) {
      throw new Error("Unexpected translation-source intent primary key");
    }
    if (!pending?.indexdef.startsWith("CREATE INDEX ") ||
        !pending.indexdef.replaceAll(" NULLS FIRST", "").endsWith(` USING btree (${indexColumns.join(", ")})`)) {
      throw new Error("Unexpected translation-source intent index definition");
    }
    return;
  }

  const definitions = await sqliteTableDefinitions(database, destination);
  const expected = splitSql(create.sql);
  const normalize = (sql: string) => sql.replaceAll('"', "").replace(/\s+/g, " ").trim().toLowerCase()
    .replace(/,\s*/g, ",");
  const table = definitions.find(item => item.type === "table");
  const pending = definitions.find(item => item.type === "index" && item.name === indexName);
  if (!table || normalize(table.sql) !== normalize(expected[0]!)) {
    throw new Error("Unexpected translation-source intent table definition");
  }
  if (!pending || normalize(pending.sql) !== normalize(expected[1]!)) {
    throw new Error("Unexpected translation-source intent index definition");
  }
}
