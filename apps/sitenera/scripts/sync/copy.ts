import { schema } from "@platform/database/schema.ts";
import { loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "@platform/database/index.ts";
import { loadTargetEnv, maintenanceEnvironment } from "../maintenance/environment.ts";
import { migrationHistorySql, migrationHistoryTable } from "../db/run.ts";
import { endpointParts, sameMigrationRecords, type SyncEndpoint, type SyncMode } from "./plan.ts";
import {
  assertCopyMigrationRecords,
  migrationLockQuery,
  migrationLockTable,
  migrationRecordsQuery,
  migrationRecordsTable,
  readCopyMigrationRecords,
  rebuildMigrationSchema,
  type CopyMigrationRecord,
} from "./copy-migrations.ts";
import { createEntitySql, parseEntityLayout } from "@service/app/maintenance.ts";
import { readDatabaseFile } from "@platform/environment/read.ts";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import type { Database } from "@platform/capability/contracts.ts";

function quote(name: string) {
  return '"' + name.replaceAll('"','""') + '"';
}

const legacyTranslationUiBatch = schema.create("translation_ui_batch", t => {
  t.string("batch_id", 36).ascii();
  t.string("locale", 32).binary();
  t.text("texts_json");
  t.string("state", 16).ascii();
  t.string("next_attempt_at", 32).ascii();
  t.string("lease_until", 32).nullable().ascii();
  t.string("updated_at", 64).ascii();
  t.primary("batch_id");
  t.index(["locale", "state"], "translation_ui_batch_locale_idx");
  t.check("translation_ui_batch_state_check", "state in ('queued', 'running', 'failed')");
  t.check("translation_ui_batch_locale_check", "length(locale) between 1 and 32");
});

const legacySchemaQuery = "select type,name,sql from sqlite_master where tbl_name=? and sql is not null order by type,name";
type SchemaObject = { type: string; name: string; sql: string };

async function assertLegacySchema(database: Database, model: DatabaseSync, targetEnv: Record<string, string>) {
  if (targetEnv.DATABASE_DRIVER && targetEnv.DATABASE_DRIVER !== "sqlite") {
    throw new Error("Cannot preserve translation_ui_batch schema on a non-SQLite target");
  }
  let actual: SchemaObject[];
  try {
    actual = (await database.prepare(legacySchemaQuery).bind("translation_ui_batch").all<SchemaObject>()).results;
  } catch {
    throw new Error("Cannot verify translation_ui_batch schema on this source database; cross-database types, collations and constraints may differ");
  }
  const expected = model.prepare(legacySchemaQuery).all("translation_ui_batch") as SchemaObject[];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error("Source schema differs for translation_ui_batch (columns, types, indexes, constraints or triggers)");
  }
}

export async function assertEmptyRetiredMysqlTable(database: Database) {
  const query = "select column_name as name from information_schema.columns where table_schema=database() and table_name=? order by ordinal_position";
  let columns: string[];
  try {
    columns = (await database.prepare(query).bind("translation_ui_batch").all<{ name: string }>()).results.map(row => row.name);
  } catch {
    throw new Error("Cannot inspect retired translation_ui_batch on the source database");
  }
  const expected = ["batch_id", "locale", "texts_json", "state", "next_attempt_at", "lease_until", "updated_at"];
  if (JSON.stringify(columns) !== JSON.stringify(expected)) throw new Error("Unexpected retired translation_ui_batch columns");
  const count = await database.prepare('select count(*) as count from "translation_ui_batch"').first<{ count: number | string }>();
  if (!count || Number(count.count) !== 0) throw new Error("Retired translation_ui_batch contains data; refusing to skip it");
}

async function assertCopyColumns(database: Database, tables: readonly { name: string; cols: readonly Record<string, unknown>[] }[]) {
  let byTable: Map<string, string[]> | undefined;
  for (const scope of ["database()", "current_schema()"]) {
    try {
      const query = `select table_name as table_name,column_name as column_name from information_schema.columns where table_schema=${scope} and (generation_expression is null or generation_expression='')`;
      const rows = (await database.prepare(query).all<{ table_name: string; column_name: string }>()).results;
      byTable = new Map();
      for (const row of rows) byTable.set(row.table_name, [...byTable.get(row.table_name) ?? [], row.column_name]);
      break;
    } catch { continue; }
  }
  if (!byTable) {
    try {
      const results = await database.batch(tables.map(table => database.prepare("select name from pragma_table_xinfo(?) where hidden=0").bind(table.name)));
      byTable = new Map(tables.map((table, index) => [table.name, (results[index]?.results ?? []).map(row => String((row as { name: unknown }).name))]));
    } catch {
      throw new Error("Cannot inspect source database columns before copying");
    }
  }
  for (const table of tables) {
    const expected = table.cols.map(column => String(column.name)).sort();
    const actual = [...byTable.get(table.name) ?? []].sort();
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Source columns differ from portable schema: ${table.name}; missing [${expected.filter(name => !actual.includes(name)).join(", ")}], extra [${actual.filter(name => !expected.includes(name)).join(", ")}]`);
  }
}

function assertLegacyTarget(root: string, targetEnv: Record<string, string>, model: DatabaseSync, structure?: SyncMode, data?: SyncMode) {
  if (structure === "full" && data === "full") return;
  const path = resolve(root, readDatabaseFile(targetEnv) || "packages/platform/runtime/sqlite/default.sqlite");
  if (!existsSync(path)) return;
  const target = new DatabaseSync(path, { readOnly: true });
  try {
    const actual = target.prepare(legacySchemaQuery).all("translation_ui_batch") as SchemaObject[];
    if (!actual.length) return;
    const expected = model.prepare(legacySchemaQuery).all("translation_ui_batch") as SchemaObject[];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error("Target schema differs for translation_ui_batch; refusing to preserve or update its data");
    }
  } finally {
    target.close();
  }
}

export async function copyDatabase(root: string, source: SyncEndpoint, target: SyncEndpoint, selection: string | undefined, structure?: SyncMode, data?: SyncMode) {
  const sourceType = endpointParts(source).target;
  const targetType = endpointParts(target).target;
  const sourceEnv = maintenanceEnvironment(source,await loadTargetEnv(root,sourceType));
  const targetEnv = maintenanceEnvironment(target,await loadTargetEnv(root,targetType));
  if (targetType === "cloudflare") throw new Error("Database replacement requires a local Node database");
  return copyConfiguredDatabase(root, sourceType === "cloudflare" ? "workers" : sourceType, sourceEnv, targetEnv, selection, structure, data);
}

export async function copyConfiguredDatabase(root: string, deployment: "standalone"|"container"|"workers", sourceEnv: Readonly<Record<string,unknown>>, targetEnv: Record<string,string>, selection?: string, structure?: SyncMode, data?: SyncMode) {
  const opened = await openDatabase(deployment, sourceEnv);
  const db = opened.database;
  const model = new DatabaseSync(":memory:");
  try {
    const catalog = "select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name";
    const all = (await db.prepare(catalog).all<{name:string}>()).results
      .map(row => row.name)
      .filter(name => deployment !== "workers" || !name.startsWith("_cf_"));
    const whole = !selection || selection === "all";
    let names = whole ? all : [...new Set(selection.split(",").map(s=>s.trim()))];
    for (const n of names) if (!all.includes(n)) throw new Error("Unknown source table: "+n);
    const sourceLock = all.includes(migrationLockTable);
    if (sourceLock && await db.prepare(migrationLockQuery).first()) throw new Error("Source database migration lock is held");
    const migrations = await rebuildMigrationSchema(root, db, model);
    const replaceDatabase = whole && structure === "full" && data === "full";
    const copiesMigrationHistory = names.includes(migrationRecordsTable) || names.includes(migrationHistoryTable);
    const expectedHistory = !replaceDatabase && copiesMigrationHistory ? migrations : undefined;
    if (names.includes(migrationHistoryTable)) model.exec(migrationHistorySql);
    let preserveRetired = false;
    if (names.includes("translation_ui_batch")) {
      if (!model.prepare("select 1 from sqlite_master where name=?").get("translation_ui_batch")) model.exec(legacyTranslationUiBatch.sql);
      try {
        await assertLegacySchema(db, model, targetEnv);
        assertLegacyTarget(root, targetEnv, model, structure, data);
      } catch (error) {
        if (!whole || structure !== "full" || data !== "full" || !(error instanceof Error) || !error.message.startsWith("Cannot verify translation_ui_batch schema on this source database")) throw error;
        await assertEmptyRetiredMysqlTable(db);
        preserveRetired = true;
        names = names.filter(name => name !== "translation_ui_batch");
        console.log("Skipping empty retired source table translation_ui_batch; preserving any existing target table");
      }
    }
    const modules = (await db.prepare('select "key",fixed_schema_json from cms_modules').all<{key:string;fixed_schema_json:string}>()).results;
    for (const m of modules) {
      const table = "cms_entry_" + m.key;
      if (!names.includes(table) || model.prepare("select 1 from sqlite_master where name=?").get(table)) continue;
      const definition = JSON.parse(m.fixed_schema_json);
      const treeOrder = definition.view === "tree" ? definition.listCreatedAt === "desc" ? "desc" : "asc" : undefined;
      model.exec(createEntitySql(parseEntityLayout(m.fixed_schema_json, m.key), treeOrder));
    }
    const tables = names.map(name=>{
      const objects = model.prepare("select type,name,sql from sqlite_schema where tbl_name=? and sql is not null order by type desc").all(name);
      if (!objects.length) throw new Error("Missing portable schema: "+name);
      const cols = model.prepare("select name,pk from pragma_table_info(?)").all(name);
      return {name,objects,cols};
    });
    await assertCopyColumns(db, tables);
    console.log("Reading "+tables.length+" source tables");
    const rows = data ? await db.batch(tables.map(table => db.prepare(
      "select * from " + quote(table.name) + (table.name === migrationLockTable ? " where 1=0" : ""),
    ))) : [];
    if (sourceLock && await db.prepare(migrationLockQuery).first()) throw new Error("Source database migration lock is held");
    if (!sameMigrationRecords(migrations, await readCopyMigrationRecords(db))) {
      throw new Error("Source migration records changed during database copy. Retry after the migration has completed.");
    }
    if (preserveRetired) await assertEmptyRetiredMysqlTable(db);
    if (targetEnv.DATABASE_DRIVER && targetEnv.DATABASE_DRIVER !== "sqlite") {
      const { writeServerCopy } = await import("./server-copy.ts");
      await writeServerCopy(targetEnv, model, names, whole, rows, structure, data, expectedHistory);
      return;
    }
    const Sqlite = await loadSqliteConstructor();
    const dest = new Sqlite(resolve(root,readDatabaseFile(targetEnv) || "packages/platform/runtime/sqlite/default.sqlite"));
    try {
      dest.exec("pragma busy_timeout=10000; pragma foreign_keys=off; begin immediate");
      const tableExists = (name: string) =>
        dest.prepare("select 1 from sqlite_master where type='table' and name=?").get(name);
      const targetLock = tableExists(migrationLockTable);
      if (targetLock && dest.prepare(migrationLockQuery).get()) throw new Error("Target database migration lock is held");
      if (expectedHistory) {
        const recorded = tableExists(migrationRecordsTable)
          ? dest.prepare(migrationRecordsQuery).all() as CopyMigrationRecord[]
          : [];
        assertCopyMigrationRecords(expectedHistory, recorded);
      }
      if (whole && structure==="full") for (const r of dest.prepare(catalog).all() as Record<string,unknown>[]) if (!names.includes(String(r.name)) && r.name !== migrationLockTable && !(preserveRetired && r.name === "translation_ui_batch")) dest.exec("drop table "+quote(String(r.name)));
      let count=0;
      const triggers: string[] = [];
      for (const [i,t] of tables.entries()) {
        if (t.name === migrationLockTable && targetLock) continue;
        const table=quote(t.name);
        const exists = tableExists(t.name);
        const cols=t.cols.map(c=>String(c.name));
        const quoted=cols.map(quote).join(",");
        if (structure==="full" && exists) {
          if (data!=="full") {
            const local = (dest.prepare("select name from pragma_table_info(?)").all(t.name) as {name:string}[]).map(c=>c.name);
            const common = cols.filter(c=>local.includes(c)).map(quote);
            dest.exec("create temp table sync_saved as select "+common.join(",")+" from "+table);
          }
          dest.exec("drop table "+table);
        }
        if (structure && (!exists || structure==="full")) {
          for (const obj of t.objects) {
            if (obj.type === "trigger") triggers.push(String(obj.sql));
            else dest.exec(String(obj.sql));
          }
          if (exists && structure==="full" && data!=="full") {
            const saved = (dest.prepare("select name from pragma_table_info('sync_saved')").all() as {name:string}[]).map(c=>quote(String(c.name)));
            dest.exec("insert into "+table+"("+saved.join(",")+") select * from temp.sync_saved; drop table temp.sync_saved");
          }
        } else if (structure==="incremental") {
          const local=(dest.prepare("select name from pragma_table_xinfo(?)").all(t.name) as {name:string}[]).map(r=>r.name);
          for (const col of model.prepare("select * from pragma_table_info(?)").all(t.name)) if (!local.includes(String(col.name))) {
            if (col.pk) throw new Error("Full structure required for primary key: "+t.name);
            dest.exec("alter table "+table+" add column "+quote(String(col.name))+" "+col.type+(col.notnull?" not null":"")+(col.dflt_value==null?"":" default "+col.dflt_value));
          }
          for (const obj of t.objects.filter(o=>o.type==="index")) if (!dest.prepare("select 1 from sqlite_master where name=?").get(obj.name)) dest.exec(String(obj.sql));
        }
        if (!data) continue;
        if (data==="full") dest.exec("delete from "+table);
        const pk=t.cols.filter(c=>c.pk).map(c=>String(c.name));
        const updates=cols.filter(c=>!pk.includes(c)).map(c=>quote(c)+"=excluded."+quote(c));
        if (data==="incremental" && !pk.length) throw new Error("Incremental copy requires a primary key: "+t.name);
        const conflict=data==="full"?"":" on conflict("+pk.map(quote).join(",")+") do "+(updates.length?"update set "+updates.join(","):"nothing");
        const insert=dest.prepare("insert into "+table+"("+quoted+") values("+cols.map(()=>"?").join(",")+")"+conflict);
        for (const row of rows[i].results ?? []) {
          const record=row as Record<string,string|number|null>;
          insert.run(...cols.map(c=>{if (!(c in record)) throw new Error("Missing source column: "+t.name+"."+c); return record[c];}));
          count++;
        }
      }
      for (const sql of triggers) dest.exec(sql);
      if (dest.prepare("pragma foreign_key_check").get() || (dest.prepare("pragma integrity_check").get() as {integrity_check:string}).integrity_check!=="ok") throw new Error("Database integrity check failed");
      dest.exec("commit");
      console.log("Committed "+tables.length+" tables, "+count+" rows");
    } finally { dest.close(); }
  } finally {model.close(); await db.close?.(); await opened.databases.close();}
}
