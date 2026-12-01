import type { Database } from "@platform/capability/contracts.ts";
import { mysqlIndexColumns, postgresIndexes, sqliteTableDefinitions } from "@platform/database/catalog.ts";
import { splitSql } from "@platform/database/split-sql.ts";
import definition from "./0001_cms_translation_sources.ts";

export const previousChecksum = "232aa0c4885f2f0f6212e9009fa827cce39769582f8ed5470c1c8462fcaa7054";

export const reconciles = {
  version: "0001",
  from: "271e5ce81cf4a8fab8529bc78e98a7dc34e06e422be0211b13808c11b34015d0",
  to: "ba2e0b1f5259137a15149733f284a459bb7e3fdf360789b44525aca9f02411c1",
};

const table = "cms_translation_sources";
const replacement = "cms_translation_sources_reconciled";
const [create, ...indexes] = splitSql(definition[0]!.sql);
const owners = ["layout_id", "template_id", "page_id", "asset_id"];
const backfill = "update cms_translation_sources set attempted_at = '' where attempted_at is null";

export async function migrate(database: Database) {
  if (database.dialect === "sqlite") return reconcileSqlite(database);
  if (database.dialect === "mysql") return reconcileMysql(database);
  if (database.dialect === "postgres") return reconcilePostgres(database);
  throw new Error("Cannot reconcile translation sources without a known database dialect");
}

async function reconcileSqlite(database: Database) {
  const definitions = await sqliteTableDefinitions(database, table);
  const normalize = (sql: string) => sql.replace(`"${table}"`, table).trim();
  const actual = definitions.find(row => row.type === "table")?.sql;
  const old = create!
    .replace("key VARCHAR(240) /* ascii */ PRIMARY KEY NOT NULL COLLATE BINARY", "key VARCHAR(240) PRIMARY KEY NOT NULL")
    .replace("attempted_at VARCHAR(64) NOT NULL DEFAULT ''", "attempted_at VARCHAR(64)");
  if (!actual || ![normalize(create!), normalize(old)].includes(normalize(actual))) {
    throw new Error("Unexpected SQLite translation-source table definition");
  }
  const applied = new Set(definitions.filter(row => row.type === "index").map(row => normalize(row.sql)));
  const desired = indexes.map(normalize);
  if (definitions.some(row => row.type === "trigger") || [...applied].some(index => !desired.includes(index))) {
    throw new Error("Unexpected SQLite translation-source index or trigger");
  }
  if (normalize(actual) === normalize(create!)) {
    const missing = indexes.filter(index => !applied.has(normalize(index)));
    return missing.map(index => database.prepare(index));
  }
  const incoming = await database.prepare(
    "select name from sqlite_master where type = 'table' and name <> ? and instr(lower(sql), ?) > 0",
  ).bind(table, table).first();
  if (incoming) throw new Error("Cannot rebuild translation sources while other tables reference it");
  const columns = "key,token,content_revision,layout_id,template_id,page_id,asset_id,source_json,copy_key,state,attempted_at,source_checksum";
  return [
    database.prepare(create!.replace(`CREATE TABLE ${table}`, `CREATE TABLE ${replacement}`)),
    database.prepare(`insert into ${replacement} (${columns}) select ${columns.replace("attempted_at", "coalesce(attempted_at,'')")} from ${table}`),
    database.prepare(`drop table ${table}`),
    database.prepare(`alter table ${replacement} rename to ${table}`),
    ...indexes.map(index => database.prepare(index)),
  ];
}

async function reconcileMysql(database: Database) {
  const columns = (await database.prepare(
    "select column_name as name,column_type as type,is_nullable as nullable,column_default as default_value,collation_name as collation from information_schema.columns where table_schema=database() and table_name=? and column_name in ('key','attempted_at')",
  ).bind(table).all<{ name: string; type: string; nullable: string; default_value: string | null; collation: string }>()).results;
  const key = columns.find(column => column.name === "key");
  const attempted = columns.find(column => column.name === "attempted_at");
  if (key?.type !== "varchar(240)" || key.nullable !== "NO" || attempted?.type !== "varchar(64)") {
    throw new Error("Unexpected MySQL translation-source column definition");
  }
  if (key.collation !== "ascii_bin") {
    const invalidKey = await database.prepare(
      "select 1 from cms_translation_sources where not (hex(`key`) regexp '^([0-7][0-9A-F])*$') limit 1",
    ).first();
    if (invalidKey) throw new Error("A translation-source key cannot be represented as ASCII");
  }
  if (key.collation !== "ascii_bin" || attempted.nullable !== "NO" || attempted.default_value !== "") {
    await database.prepare(backfill).run();
    await database.prepare(
      "alter table cms_translation_sources modify column `key` varchar(240) character set ascii collate ascii_bin not null, modify column attempted_at varchar(64) not null default ''",
    ).run();
  }
  const existing = await mysqlIndexColumns(database, table);
  for (const column of owners) {
    const name = `${table}_${column.replace("_id", "")}_idx`;
    const matching = existing.filter(index => index.name === name);
    if (matching.length === 0) {
      await database.prepare(`create index ${name} on ${table} (${column})`).run();
    } else if (matching.length !== 1 || matching[0]?.column_name !== column || Number(matching[0].non_unique) !== 1 || matching[0].sub_part !== null) {
      throw new Error(`Unexpected MySQL index definition: ${name}`);
    }
  }
}

async function reconcilePostgres(database: Database) {
  const columns = (await database.prepare(
    "select column_name as name,character_maximum_length as length,is_nullable as nullable,column_default as default_value,collation_name as collation from information_schema.columns where table_schema=current_schema() and table_name=? and column_name in ('key','attempted_at')",
  ).bind(table).all<{ name: string; length: number; nullable: string; default_value: string | null; collation: string | null }>()).results;
  const key = columns.find(column => column.name === "key");
  const attempted = columns.find(column => column.name === "attempted_at");
  if (Number(key?.length) !== 240 || Number(attempted?.length) !== 64) {
    throw new Error("Unexpected PostgreSQL translation-source column definition");
  }
  const existing = await postgresIndexes(database, table);
  const changes = [];
  if (key?.collation !== "C") {
    changes.push(database.prepare('alter table cms_translation_sources alter column "key" type varchar(240) collate "C"'));
  }
  if (attempted?.nullable !== "NO" || attempted.default_value !== "''::character varying") {
    changes.push(
      database.prepare(backfill),
      database.prepare("alter table cms_translation_sources alter column attempted_at set default '', alter column attempted_at set not null"),
    );
  }
  for (const column of owners) {
    const name = `${table}_${column.replace("_id", "")}_idx`;
    const index = existing.find(item => item.indexname === name);
    if (!index) changes.push(database.prepare(`create index ${name} on ${table} (${column})`));
    else if (![` USING btree (${column} NULLS FIRST)`, ` USING btree (${column})`].some(suffix => index.indexdef.endsWith(suffix))
      || /CREATE UNIQUE INDEX/i.test(index.indexdef)) {
      throw new Error(`Unexpected PostgreSQL index definition: ${name}`);
    }
  }
  return changes;
}
