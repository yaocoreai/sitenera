import { DatabaseSync } from "node:sqlite";
import type { Database } from "@platform/capability/contracts.ts";

type Column = { name: string; type: string };
type Row = Record<string, unknown>;
const retired = "translation_ui_batch";
const catalog = "select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name";
const identifier = (name: string) => '"' + name.replaceAll('"', '""') + '"';

function rowKey(row: Row, columns: readonly Column[]) {
  return JSON.stringify(columns.map(({ name, type }) => {
    const value = row[name];
    if (typeof value === "bigint" || typeof value === "number") return ["number", String(value)];
    if (typeof value === "string" && /^(integer|bigint|real)$/i.test(type) && /^-?(0|[1-9][0-9]*)$/.test(value)) {
      return ["number", value];
    }
    if (ArrayBuffer.isView(value)) return ["bytes", Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("base64")];
    if (value === null || typeof value === "string") return value;
    throw new Error(`Cannot compare column ${name}: unsupported or missing value`);
  }));
}

export function rowDifferences(source: readonly Row[], target: Iterable<Row>, columns: readonly Column[]) {
  const counts = new Map<string, number>();
  let extra = 0;
  for (const row of source) {
    const key = rowKey(row, columns);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const row of target) {
    const key = rowKey(row, columns);
    const count = counts.get(key) ?? 0;
    if (count === 0) extra++;
    else if (count === 1) counts.delete(key);
    else counts.set(key, count - 1);
  }
  return { missing: [...counts.values()].reduce((sum, count) => sum + count, 0), extra };
}

export async function verifyLocalCopy(source: Database, path: string, report = console.log) {
  const local = new DatabaseSync(path, { readOnly: true });
  try {
    local.exec("begin");
    const integrity = local.prepare("pragma integrity_check").all();
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") throw new Error("SQLite integrity_check failed");
    if (local.prepare("pragma foreign_key_check").get()) throw new Error("SQLite foreign_key_check found violations");
    const names = (await source.prepare(catalog).all<{ name: string }>()).results.map(row => row.name);
    const localNames = local.prepare(catalog).all().map(row => String(row.name));
    const tables = names.filter(name => name !== retired);
    const missing = tables.filter(name => !localNames.includes(name));
    const extra = localNames.filter(name => name !== retired && !tables.includes(name));
    if (missing.length || extra.length) throw new Error(`Table catalog differs: missing [${missing}], extra [${extra}]`);

    const metadata = (await source.prepare(
      "select table_name as table_name,column_name as column_name from information_schema.columns where table_schema=database() and (generation_expression is null or generation_expression='')",
    ).all<{ table_name: string; column_name: string }>()).results;
    const checks = tables.map(table => {
      const columns = local.prepare("select name,type from pragma_table_info(?)").all(table) as Column[];
      const sourceColumns = metadata.filter(column => column.table_name === table).map(column => column.column_name);
      if (columns.length !== sourceColumns.length || columns.some(column => !sourceColumns.includes(column.name))) {
        throw new Error(`Column catalog differs: ${table}`);
      }
      return { table, columns, sql: `select ${columns.map(column => identifier(column.name)).join(",")} from ${identifier(table)}` };
    });
    const results = await source.batch(checks.map(({ sql }) => source.prepare(sql)));
    if (results.length !== checks.length) throw new Error("Incomplete source batch");
    const different: string[] = [];
    for (const [index, { table, columns, sql }] of checks.entries()) {
      const result = results[index];
      if (!result?.success || !result.results) throw new Error(`Incomplete source result: ${table}`);
      const statement = local.prepare(sql);
      statement.setReadBigInts(true);
      const rows = result.results as Row[];
      const { missing, extra } = rowDifferences(rows, statement.iterate(), columns);
      report(`${table}: source=${rows.length} local=${rows.length - missing + extra} unmatchedSource=${missing} unmatchedLocal=${extra}`);
      if (missing || extra) different.push(table);
    }
    if (names.includes(retired)) {
      const row = await source.prepare(`select count(*) as n from ${identifier(retired)}`).first<{ n: number | string }>();
      if (row?.n !== 0 && row?.n !== "0") different.push(retired);
      else report(`${retired}: source empty, excluded from comparison`);
    }
    if (different.length) throw new Error(`Data differs in ${different.length} table(s): ${different.join(", ")}`);
    report(`Verified ${tables.length} tables, including ${tables.filter(name => name.startsWith("cms_entry_")).length} dynamic CMS tables. SQLite integrity and foreign keys OK.`);
  } finally {
    local.close();
  }
}
