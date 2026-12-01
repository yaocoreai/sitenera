import { findTable } from "@platform/database/catalog.ts";
import { openDatabase } from "@platform/database/index.ts";
import { withDatabaseCommandLock } from "../db/run.ts";
import {
  assertCopyMigrationRecords,
  migrationLockTable,
  migrationRecordsTable,
  readCopyMigrationRecords,
  type CopyMigrationRecord,
} from "./copy-migrations.ts";
import type { DatabaseResult, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { DatabaseSync } from "node:sqlite";
import { orderRowsForInsert, type SelfForeignKey, type SyncRow, type SyncMode } from "./plan.ts";
import { surveyEmailReceiptIdMysqlSql } from "../../../../database/migrations/0012_survey_email_receipt_ids.ts";

const quote = (name: string) => '"' + name.replaceAll('"','""') + '"';

export async function writeServerCopy(env: Record<string,string>, model: DatabaseSync, names: string[], whole: boolean, rows: readonly DatabaseResult[], structure?: SyncMode, data?: SyncMode, expectedHistory?: readonly CopyMigrationRecord[]) {
  const driver = env.DATABASE_DRIVER;
  if (driver !== "mysql" && driver !== "postgres") throw new Error("Expected a MySQL or PostgreSQL destination");
  const url = new URL(env.DATABASE_URL);
  if (!["localhost","127.0.0.1","[::1]"].includes(url.hostname)) throw new Error("Database replacement requires a local server");
  const opened = await openDatabase("standalone",env);
  const db = opened.database;
  try {
    if (await findTable(db, migrationLockTable)) await withDatabaseCommandLock(db, write);
    else await write();
  } finally {
    await db.close?.();
    await opened.databases.close();
  }

  async function write() {
    const existing = (await db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name").all<{ name: string }>()).results.map(row => row.name);
    const targetLock = existing.includes(migrationLockTable);
    if (expectedHistory) {
      const recorded = existing.includes(migrationRecordsTable) ? await readCopyMigrationRecords(db) : [];
      assertCopyMigrationRecords(expectedHistory, recorded);
    }
    const statements: DatabaseStatement[] = [];
    const sql = (s: string) => statements.push(db.prepare(s));
    const scope = driver==="mysql" ? "database()" : "current_schema()";
    const catalog=(await db.prepare("select table_name as t,column_name as c from information_schema.columns where table_schema="+scope).all<{t:string;c:string}>()).results;
    const deps=new Map(names.map(n=>[n,model.prepare("select distinct [table] as parent from pragma_foreign_key_list(?)").all(n).map(r=>String(r.parent)).filter(x=>x!==n && names.includes(x))]));
    const order:string[]=[];
    while(order.length<names.length){
      const next=names.find(n=>!order.includes(n) && deps.get(n)!.every(x=>order.includes(x)));
      if(!next) throw new Error("Cyclic table dependencies");
      order.push(next);
    }
    if (driver==="mysql") sql("set foreign_key_checks=0");
    if(structure==="full" && whole) for(const n of existing.filter(n=>!names.includes(n) && n !== migrationLockTable)) sql("drop table "+quote(n));
    for(const n of [...order].reverse()) {
      if (!existing.includes(n) || n === migrationLockTable) continue;
      if(structure==="full") {
        if(data!=="full") sql("create temporary table "+quote("sync_old_"+n)+" as select * from "+quote(n));
        sql("drop table "+quote(n));
      } else if(data==="full") sql("delete from "+quote(n));
    }
    for(const n of order){
      if (n === migrationLockTable && targetLock) continue;
      const name=quote(n);
      const columns=model.prepare("select * from pragma_table_info(?)").all(n);
      const cols=columns.map(c=>String(c.name));
      const list=cols.map(quote).join(",");
      const objs=model.prepare("select type,sql,name from sqlite_schema where tbl_name=? and sql is not null order by type desc").all(n);
      if(structure && (structure==="full" || !existing.includes(n))) {
        for(const obj of objs) {
          // Migration 0008 installs these document invalidation triggers only on SQLite/D1.
          if (obj.type === "trigger" && /^document_version_[a-z_]+_\d+$/.test(String(obj.name))) continue;
          if (driver === "mysql" && obj.type === "table" && n === "document_versions") {
            sql("create table document_versions (scope varchar(760) collate utf8mb4_bin primary key, revision bigint not null)");
            continue;
          }
          sql(String(obj.sql));
        }
        if (driver === "mysql" && n === "survey_deliveries") sql(surveyEmailReceiptIdMysqlSql);
        if(structure==="full" && existing.includes(n) && data!=="full"){
          const common=cols.filter(c=>catalog.some(x=>x.t===n && x.c===c)).map(quote).join(",");
          sql("insert into "+name+"("+common+") select "+common+" from "+quote("sync_old_"+n));
          sql("drop table "+quote("sync_old_"+n));
        }
      } else if(structure==="incremental"){
        for(const c of columns.filter(c=>!catalog.some(x=>x.t===n && x.c===c.name))){
          if(c.pk) throw new Error("Full structure required for primary key: "+n);
          sql("alter table "+name+" add column "+quote(String(c.name))+" "+c.type+(c.notnull?" not null":"")+(c.dflt_value==null?"":" default "+c.dflt_value));
        }
        for(const obj of objs.filter(o=>o.type==="index")) sql(String(obj.sql).replace(/^(create (?:unique )?index) (?!if not exists)/i,"$1 if not exists "));
      }
      if(!data) continue;
      const pk=columns.filter(c=>c.pk).map(c=>String(c.name));
      if(data==="incremental" && !pk.length) throw new Error("Incremental copy requires a primary key: "+n);
      const updates=cols.filter(c=>!pk.includes(c)).map(c=>quote(c)+"=excluded."+quote(c));
      const conflict=data==="full"?"":" on conflict("+pk.map(quote).join(",")+") do "+(updates.length?"update set "+updates.join(","):"nothing");
      const mysqlUpdates=cols.filter(c=>!pk.includes(c)).map(c=>quote(c)+"=values("+quote(c)+")");
      const suffix=driver==="mysql" && data==="incremental"
        ? " on duplicate key update "+(mysqlUpdates.join(",") || quote(pk[0])+"="+quote(pk[0]))
        : conflict;
      const self = new Map<number, SelfForeignKey>();
      for (const fk of model.prepare("select id, [from], [to] from pragma_foreign_key_list(?) where [table]=? order by id, seq").all(n,n)) {
        const previous = self.get(Number(fk.id));
        self.set(Number(fk.id), {
          columns: [...previous?.columns ?? [], String(fk.from)],
          references: [...previous?.references ?? [], String(fk.to)],
          nullableColumns: [],
        });
      }
      const records = orderRowsForInsert(n, (rows[names.indexOf(n)].results ?? []) as SyncRow[], [...self.values()]);
      const tuple = "("+cols.map(()=>"?").join(",")+")";
      const batchSize = Math.min(128, Math.floor(16000 / cols.length));
      for (let offset = 0; offset < records.length; offset += batchSize) {
        const page = records.slice(offset, offset + batchSize);
        const params = page.flatMap(row=>cols.map(c=>(row as Record<string,unknown>)[c]));
        statements.push(db.prepare("insert into "+name+"("+list+") values "+page.map(()=>tuple).join(",")+suffix).bind(...params));
      }
    }
    if(driver==="mysql") sql("set foreign_key_checks=1");
    try {
      await db.batch(statements);
    } catch (error) {
      const constraint = error as {table?: string; constraint?: string; kind?: string; columns?: readonly string[]; cause?: { sqlMessage?: string }};
      const key = /for key '([a-z0-9_.]+)'/i.exec(constraint.cause?.sqlMessage ?? "")?.[1];
      if (constraint.table || constraint.constraint || key) throw new Error("Database copy constraint failed: "+[constraint.kind,constraint.table,constraint.constraint ?? key,...constraint.columns ?? []].filter(Boolean).join(" "));
      throw error;
    }
  }
}
