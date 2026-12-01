import type { Database } from "../capability/contracts.ts";

export function findTable(database: Database, name: string) {
  return database.prepare("select 1 from sqlite_master where type = 'table' and name = ?").bind(name).first();
}

export function mysqlColumn(database: Database, table: string, column: string) {
  return database.prepare(
    "select column_type as type,is_nullable as nullable,column_default as default_value,extra as extra from information_schema.columns where table_schema=database() and table_name=? and column_name=?",
  ).bind(table, column).first<{ type: string; nullable: string; default_value: string | null; extra: string }>();
}

type MysqlIndexColumn = {
  name: string;
  column_name: string;
  non_unique: number;
  sub_part: number | null;
};

export async function mysqlIndexColumns(database: Database, table: string) {
  return (await database.prepare(
    "select index_name as name,column_name as column_name,non_unique as non_unique,sub_part as sub_part from information_schema.statistics where table_schema=database() and table_name=? order by index_name,seq_in_index",
  ).bind(table).all<MysqlIndexColumn>()).results;
}

export async function postgresIndexes(database: Database, table: string) {
  return (await database.prepare(
    "select indexname,indexdef from pg_indexes where schemaname=current_schema() and tablename=?",
  ).bind(table).all<{ indexname: string; indexdef: string }>()).results;
}

export async function sqliteTableDefinitions(database: Database, table: string) {
  return (await database.prepare(
    "select type,name,sql from sqlite_master where tbl_name=? and sql is not null order by type,name",
  ).bind(table).all<{ type: string; name: string; sql: string }>()).results;
}
