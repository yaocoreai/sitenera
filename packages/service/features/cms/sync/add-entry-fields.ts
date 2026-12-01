import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { ModelField } from "../entry/model-fields.ts";
import { cmsFieldType } from "../type-registry.ts";

function quote(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

async function column(database: Database, table: string, name: string) {
  if (database.dialect === "mysql") return database.prepare("select data_type as type, is_nullable as nullable from information_schema.columns where table_schema=database() and table_name=? and column_name=?")
    .bind(table, name).first<{ type: string; nullable: string }>();
  if (database.dialect === "postgres") return database.prepare("select data_type as type, is_nullable as nullable from information_schema.columns where table_schema=current_schema() and table_name=? and column_name=?")
    .bind(table, name).first<{ type: string; nullable: string }>();
  return database.prepare('select type, "notnull" as not_null from pragma_table_info(?) where name=?')
    .bind(table, name).first<{ type: string; not_null: number }>();
}

function compatible(actual: { type: string; nullable?: string; not_null?: number }, expected: string) {
  const types: Record<string, string[]> = {
    TEXT: ["text", "longtext", "mediumtext", "tinytext"],
    REAL: ["real", "double", "double precision", "float"],
    INTEGER: ["integer", "int", "bigint", "int4", "int8"],
  };
  return (actual.nullable === "YES" || actual.not_null === 0) && (types[expected] ?? []).includes(actual.type.toLowerCase());
}

export async function addEntryFields(database: Database, table: string, fields: readonly ModelField[]) {
  for (const field of fields) {
    const expected = cmsFieldType(field.type).column.sqlType;
    const sqlType = database.dialect === "postgres" && expected === "REAL" ? "double precision" : expected;
    let existing = await column(database, table, field.column);
    if (!existing) {
      try { await database.prepare(`alter table ${quote(table)} add column ${quote(field.column)} ${sqlType} null`).run(); }
      catch (error) {
        existing = await column(database, table, field.column);
        if (!existing) throw error;
      }
      existing ??= await column(database, table, field.column);
    }
    if (!existing || !compatible(existing, expected)) throw new Error(`Existing column is incompatible: ${table}.${field.column}`);
  }
}

export async function dropEntryFields(database: Database, table: string, columns: readonly string[], drop: (statement: DatabaseStatement) => Promise<unknown>) {
  for (const name of columns) {
    if (!await column(database, table, name)) continue;
    try {
      await drop(database.prepare(`alter table ${quote(table)} drop column ${quote(name)}`));
    } catch (error) {
      if (await column(database, table, name)) throw error;
    }
  }
}
