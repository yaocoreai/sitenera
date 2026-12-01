import { DatabaseSync } from "node:sqlite";
import type { Database } from "@platform/capability/contracts.ts";
import type { ColumnType, TableDefinition } from "@platform/database/definition.ts";
import { createEntitySql, parseEntityLayout } from "@service/app/maintenance.ts";

type Module = { key: string; fixed_schema_json: string };
const catalog = "select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name";

async function entityNames(database: Database) {
  return (await database.prepare(catalog).all<{ name: string }>()).results.map(row => row.name).filter(name => name.startsWith("cms_entry_")).sort();
}

async function modules(database: Database) {
  return (await database.prepare('select "key",fixed_schema_json from cms_modules').all<Module>()).results;
}

function entitySql(module: Module) {
  const definition = JSON.parse(module.fixed_schema_json);
  const treeOrder = definition.view === "tree" ? definition.listCreatedAt === "desc" ? "desc" : "asc" : undefined;
  return createEntitySql(parseEntityLayout(module.fixed_schema_json, module.key), treeOrder);
}

function storageType(type: string): ColumnType {
  const value = type.toLowerCase();
  if (/^(varchar|char|text|tinytext|mediumtext|longtext)/.test(value)) return "text";
  if (/^(bigint|integer|int|smallint|tinyint)/.test(value)) return "integer";
  if (/^(real|double|float)/.test(value)) return "real";
  if (/^(blob|binary|varbinary)/.test(value)) return "blob";
  throw new Error(`Unsupported CMS entity column type: ${type}`);
}

async function columnDefinitions(database: Database, table: string) {
  const queries = [
    "select column_name as name,data_type as type,is_nullable as nullable from information_schema.columns where table_schema=database() and table_name=? order by ordinal_position",
    "select column_name as name,data_type as type,is_nullable as nullable from information_schema.columns where table_schema=current_schema() and table_name=? order by ordinal_position",
    'select name,type,"notnull" as required from pragma_table_xinfo(?)',
  ];
  for (const query of queries) {
    try {
      const rows = (await database.prepare(query).bind(table).all<{ name: string; type: string; nullable?: string; required?: number }>()).results;
      return rows.map(row => ({ name: row.name, type: storageType(row.type), notNull: row.nullable === undefined ? !!row.required : row.nullable === "NO" })).sort((a, b) => a.name.localeCompare(b.name));
    }
    catch { continue; }
  }
  throw new Error(`Cannot inspect CMS entity columns: ${table}`);
}

export async function dynamicTables(
  source: Database,
  target: Database,
  planMissing?: (name: string, sql: string) => void,
): Promise<TableDefinition[]> {
  const [sourceNames, targetNames, sourceModules, targetModules] = await Promise.all([
    entityNames(source), entityNames(target), modules(source), modules(target),
  ]);
  const sourceSet = new Set(sourceNames);
  const targetSet = new Set(targetNames);
  if (targetNames.some(name => !sourceSet.has(name)) ||
      (!planMissing && sourceNames.some(name => !targetSet.has(name)))) {
    throw new Error("CMS entity tables differ between source and target; rebuild the target database structure first");
  }
  const sourceByKey = new Map(sourceModules.map(module => [module.key, module]));
  const targetByKey = new Map(targetModules.map(module => [module.key, module]));
  const model = new DatabaseSync(":memory:");
  try {
    const tables: TableDefinition[] = [];
    for (const name of sourceNames) {
      const key = name.slice("cms_entry_".length);
      const left = sourceByKey.get(key);
      const right = targetByKey.get(key);
      const exists = targetSet.has(name);
      if (!left || (!right && !planMissing) || (right && entitySql(left) !== entitySql(right))) {
        throw new Error(`CMS entity model differs between source and target: ${name}`);
      }
      const sql = entitySql(left);
      model.exec(sql);
      const columns = model.prepare('select name,type,pk,"notnull" as required from pragma_table_info(?)').all(name).map(row => ({
        name: String(row.name), type: storageType(String(row.type)), notNull: !!row.required,
        ...(row.pk ? { primaryKey: true } : {}),
      }));
      const expected = columns.map(({ name, type, notNull }) => ({ name, type, notNull })).sort((a, b) => a.name.localeCompare(b.name));
      for (const [side, database] of [["source", source], ["target", target]] as const) {
        if (side === "target" && !exists) continue;
        if (JSON.stringify(await columnDefinitions(database, name)) !== JSON.stringify(expected)) throw new Error(`CMS entity columns differ on ${side}: ${name}`);
      }
      if (!exists) planMissing?.(name, sql);
      tables.push({ name, columns, indexes: [{ name: `${name}_page`, columns: ["page_id"], unique: true }] });
    }
    return tables;
  } finally { model.close(); }
}
