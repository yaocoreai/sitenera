import assert from "node:assert/strict";
import { it } from "node:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createEntitySql, parseEntityLayout } from "@service/app/maintenance.ts";
import { dynamicTables } from "../scripts/sync/dynamic.ts";
import { syncDatabaseContents } from "../scripts/sync/run.ts";
import { copyConfiguredDatabase } from "../scripts/sync/copy.ts";
import { loadMigrations, migrateDatabase, migrationHistorySql, withDatabaseCommandLock } from "../scripts/db/run.ts";
import { prepareBaseline, rebaseline } from "../scripts/db/rebaseline.ts";

const root = resolve(import.meta.dirname, "../../..");

const definition = JSON.stringify({ key: "product-cate", moduleProperties: [], entryProperties: [{ key: "display-name", type: "text" }] });

async function fixture() {
  const Sqlite = await loadSqliteConstructor();
  const source = createSqliteDatabase(":memory:", Sqlite);
  const target = createSqliteDatabase(":memory:", Sqlite);
  for (const db of [source, target]) {
    db.execute(`create table database_migration_records(version text,checksum text); insert into database_migration_records values ('0000','same'); create table cms_modules("key" text,fixed_schema_json text);`);
    await db.prepare('insert into cms_modules("key",fixed_schema_json) values (?,?)').bind("product-cate", definition).run();
    db.execute(createEntitySql(parseEntityLayout(definition, "product-cate")));
  }
  return { source, target, close: () => { source.close(); target.close(); } };
}

it("fully syncs dynamic CMS rows including hyphenated names and removes stale rows", async () => {
  const f = await fixture();
  try {
    const insert = 'insert into "cms_entry_product-cate" (id,module_id,status,created_at,updated_at,"field_display-name") values (?,?,?,?,?,?)';
    await f.source.prepare(insert).bind("keep", "module", "published", "now", "now", "new").run();
    await f.source.prepare(insert).bind("added", "module", "published", "now", "now", "added").run();
    await f.target.prepare(insert).bind("keep", "module", "published", "now", "now", "old").run();
    await f.target.prepare(insert).bind("remove", "module", "published", "now", "now", "stale").run();
    const tables = await dynamicTables(f.source, f.target);
    assert.deepEqual(tables.map(table => table.name), ["cms_entry_product-cate"]);
    await syncDatabaseContents(f.source, f.target, tables, "full", () => {});
    const rows = await f.target.prepare('select id,"field_display-name" as value from "cms_entry_product-cate" order by id').all();
    assert.deepEqual(rows.results, [{ id: "added", value: "added" }, { id: "keep", value: "new" }]);
  } finally { f.close(); }
});

it("rejects missing CMS entity tables before changing data", async () => {
  const f = await fixture();
  try {
    f.target.execute('drop table "cms_entry_product-cate"');
    await assert.rejects(dynamicTables(f.source, f.target), /CMS entity tables differ/);
  } finally { f.close(); }
});

it("rejects unexpected CMS entity columns before changing data", async () => {
  const f = await fixture();
  try {
    f.target.execute('alter table "cms_entry_product-cate" add column extra text');
    await assert.rejects(dynamicTables(f.source, f.target), /CMS entity columns differ on target/);
  } finally { f.close(); }
});

it("rejects a different CMS field storage type", async () => {
  const f = await fixture();
  try {
    f.target.execute('drop table "cms_entry_product-cate"');
    const sql = createEntitySql(parseEntityLayout(definition, "product-cate"));
    const changed = sql.replace('"field_display-name" TEXT', '"field_display-name" INTEGER');
    assert.notEqual(sql, changed);
    f.target.execute(changed);
    await assert.rejects(dynamicTables(f.source, f.target), /CMS entity columns differ on target/);
  } finally { f.close(); }
});

it("rejects divergent CMS models before changing data", async () => {
  const f = await fixture();
  try {
    await f.target.prepare('update cms_modules set fixed_schema_json=?').bind(JSON.stringify({ key: "product-cate", moduleProperties: [], entryProperties: [] })).run();
    await assert.rejects(dynamicTables(f.source, f.target), /CMS entity model differs/);
  } finally { f.close(); }
});

it("rejects extra source columns during a structure and data rebuild", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-dynamic-rebuild-"));
  const source = join(dir, "source.sqlite"), target = join(dir, "target.sqlite");
  try {
    const db = new DatabaseSync(source);
    db.exec("create table database_migration_records(version text,checksum text); create table cms_modules(key text,fixed_schema_json text)");
    const [baseline] = await loadMigrations(root);
    db.prepare("insert into database_migration_records values ('0000',?)").run(baseline!.checksum);
    db.prepare('insert into cms_modules("key",fixed_schema_json) values (?,?)').run("product-cate", definition);
    db.exec(createEntitySql(parseEntityLayout(definition, "product-cate")));
    db.exec('alter table "cms_entry_product-cate" add column extra_info text');
    db.close();
    const dest = new DatabaseSync(target);
    dest.exec("create table keep_data(value text); insert into keep_data values ('unchanged')");
    dest.close();
    await assert.rejects(copyConfiguredDatabase(resolve(import.meta.dirname, "../../.."), "standalone",
      { DATABASE_DRIVER: "sqlite", DATABASE_FILE: source }, { DATABASE_DRIVER: "sqlite", DATABASE_FILE: target },
      "cms_entry_product-cate", "full", "full"), /Source columns differ.*extra_info/);
    const result = new DatabaseSync(target);
    try { assert.equal(result.prepare("select value from keep_data").get()?.value, "unchanged"); }
    finally { result.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("rebuilds a local database from function migrations and preserves adopted migration history", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sync-migrated-database-"));
  const source = join(directory, "source.sqlite");
  const target = join(directory, "target.sqlite");
  const reference = join(directory, "reference");
  const database = createSqliteDatabase(source, await loadSqliteConstructor());
  const copy = (project: string) => copyConfiguredDatabase(project, "standalone",
    { DATABASE_DRIVER: "sqlite", DATABASE_FILE: source },
    { DATABASE_DRIVER: "sqlite", DATABASE_FILE: target },
    undefined, "full", "full");
  try {
    const applied = (await migrateDatabase(database, root)).applied;
    if (!applied.includes("0004")) return;
    await database.prepare("insert into translation_source_intents (key,group_key,token,content_revision,state) values ('kept','site','token',2,'ready')").run();
    await copy(root);
    const output = join(directory, "baseline");
    await prepareBaseline(root, output);
    const migrations = join(reference, "database/migrations");
    mkdirSync(migrations, { recursive: true });
    copyFileSync(join(output, "0000_baseline.ts"), join(migrations, "0000_baseline.ts"));
    await rebaseline(database, reference, join(output, "rebaseline.json"), true);
    await copy(reference);
    const copied = new DatabaseSync(target, { readOnly: true });
    try {
      assert.equal(copied.prepare("select content_revision from translation_source_intents where key='kept'").get()?.content_revision, 2);
      assert.equal(copied.prepare("select count(*) as count from database_migration_history").get()?.count, applied.length);
      const checksum = copied.prepare("select checksum from database_migration_records").get()?.checksum;
      await database.prepare("update database_migration_records set checksum = 'unknown'").run();
      await assert.rejects(copy(reference), /Source migration checksum changed: 0000/);
      assert.equal(copied.prepare("select checksum from database_migration_records").get()?.checksum, checksum);
    } finally { copied.close(); }
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("blocks copies while either database holds the migration lock", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sync-migration-lock-"));
  const Sqlite = await loadSqliteConstructor();
  const source = createSqliteDatabase(join(directory, "source.sqlite"), Sqlite);
  const target = createSqliteDatabase(join(directory, "target.sqlite"), Sqlite);
  const copy = () => copyConfiguredDatabase(root, "standalone",
    { DATABASE_DRIVER: "sqlite", DATABASE_FILE: join(directory, "source.sqlite") },
    { DATABASE_DRIVER: "sqlite", DATABASE_FILE: join(directory, "target.sqlite") },
    undefined, "full", "full");
  try {
    await migrateDatabase(source, root);
    await migrateDatabase(target, root);
    target.execute("create table local_only (value text)");
    await withDatabaseCommandLock(source, async () => {
      await assert.rejects(copy(), /Source database migration lock is held/);
      assert.ok(await source.prepare("select owner_id from database_migration_lock").first());
    });
    await withDatabaseCommandLock(target, async () => {
      await assert.rejects(copy(), /Target database migration lock is held/);
      assert.ok(await target.prepare("select owner_id from database_migration_lock").first());
    });
    assert.ok(await target.prepare("select name from sqlite_master where name='local_only'").first());
    await copy();
    assert.equal(await target.prepare("select owner_id from database_migration_lock").first(), null);
  } finally {
    source.close();
    target.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("leaves target migration records unchanged on a mismatched partial copy", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sync-migration-records-"));
  const Sqlite = await loadSqliteConstructor();
  const sourcePath = join(directory, "source.sqlite");
  const targetPath = join(directory, "target.sqlite");
  const source = createSqliteDatabase(sourcePath, Sqlite);
  const target = createSqliteDatabase(targetPath, Sqlite);
  const copy = (table = "database_migration_records") => copyConfiguredDatabase(root, "standalone",
    { DATABASE_DRIVER: "sqlite", DATABASE_FILE: sourcePath },
    { DATABASE_DRIVER: "sqlite", DATABASE_FILE: targetPath },
    table, undefined, "full");
  try {
    await migrateDatabase(source, root);
    await migrateDatabase(target, root);
    const baseline = "select checksum from database_migration_records where version='0000'";
    const original = await target.prepare(baseline).first<{ checksum: string }>();
    assert.ok(original);
    await target.prepare("update database_migration_records set checksum='different' where version='0000'").run();
    await assert.rejects(copy(), /Partial database copy cannot replace different migration records/);
    source.execute(migrationHistorySql);
    await assert.rejects(copy("database_migration_history"), /Partial database copy cannot replace different migration records/);
    assert.deepEqual(await target.prepare(baseline).first(), { checksum: "different" });
    await target.prepare("update database_migration_records set checksum=? where version='0000'").bind(original.checksum).run();
    await copy();
    assert.deepEqual(await target.prepare(baseline).first(), original);
  } finally {
    source.close();
    target.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("plans dynamic CMS tables for a fresh target without writing during preflight", async () => {
  const f = await fixture();
  try {
    f.target.execute('drop table "cms_entry_product-cate"; delete from cms_modules');
    const pending = new Map<string, string>();
    const tables = await dynamicTables(f.source, f.target, (name, sql) => { pending.set(name, sql); });
    assert.deepEqual(tables.map(table => table.name), ["cms_entry_product-cate"]);
    assert.deepEqual([...pending.keys()], ["cms_entry_product-cate"]);
    await assert.rejects(dynamicTables(f.source, f.target), /CMS entity tables differ/);
    for (const sql of pending.values()) f.target.execute(sql);
    await f.target.prepare('insert into cms_modules("key",fixed_schema_json) values (?,?)').bind("product-cate", definition).run();
    assert.deepEqual(await dynamicTables(f.source, f.target), tables);
  } finally { f.close(); }
});
