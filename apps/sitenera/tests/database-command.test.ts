import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { Miniflare } from "miniflare";
import type { Database } from "@platform/capability/contracts.ts";
import { createMysqlDatabase, loadMysqlPool } from "@platform/database/mysql.ts";
import { createPostgresDatabase, loadPgPool } from "@platform/database/postgres.ts";
import { createRemoteDatabaseInstance, withRemoteDatabaseDialect } from "@platform/database/remote.ts";
import type { ServiceHost } from "@platform/service/host.ts";
import { handleServiceRequest } from "@sitenera/service/gateway.ts";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { log } from "@platform/log/index.ts";
import { entryDocumentGenerationKey } from "@platform/http/cache-control.ts";
import { applicationDatabaseSchema, baselineDatabaseSchema } from "../../../database/schema.ts";
import { jsoncHasProperty, stripJsoncComments } from "../scripts/jsonc.ts";
import { applyMigration, databaseStatus, doctorDatabase, loadMigrations, loadSeeds, migrateDatabase, readEnvFile, seedDatabase, splitSql, withDatabaseCommandLock } from "../scripts/db/run.ts";
import { upgradeDatabase } from "../scripts/db/upgrade.ts";
import { copyConfiguredDatabase } from "../scripts/sync/copy.ts";
import { executeDatabaseFile } from "../scripts/db/execute.ts";
import { prepareBaseline, rebaseline, recordBaselineReference } from "../scripts/db/rebaseline.ts";

const projectRoot = resolve(import.meta.dirname, "../../..");

describe("database commands", () => {
  it("resumes the preview chat migration after MySQL has committed its DDL", async () => {
    const sqlite = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const database: Database = {
      ...sqlite,
      dialect: "mysql",
      prepare(sql) {
        if (!sql.includes("information_schema.statistics")) return sqlite.prepare(sql);
        return sqlite.prepare(`
          select 'PRIMARY' as name, name as column_name, 0 as non_unique, null as sub_part
          from pragma_table_info(?) where pk > 0
          union all
          select indexes.name, columns.name, 1 - indexes."unique", null
          from pragma_index_list('chat_preview_sessions') indexes join pragma_index_info(indexes.name) columns
          where indexes.origin = 'c'
        `);
      },
    };
    try {
      const migration = (await loadMigrations(projectRoot)).find((item) => item.name === "chat_preview_sessions")!;
      const table = applicationDatabaseSchema.find((item) => item.name === "chat_preview_sessions")!;
      const [create] = splitSql(renderSqlSchema([table]));
      await sqlite.prepare(create!).run();
      await sqlite.prepare("create table database_migration_records (version text primary key, name text, checksum text, execution_ms integer, applied_at text)").run();
      await sqlite.prepare("insert into chat_preview_sessions (token_hash, scope, expires_at, state_json) values ('fixture', 'preview', '', '{}')").run();
      await applyMigration(database, migration);
      assert.deepEqual(await versions(sqlite), [migration.version]);
      assert.ok(await sqlite.prepare("select name from sqlite_master where type = 'index' and name = 'chat_preview_sessions_expiry_idx'").first());

      await sqlite.prepare("delete from database_migration_records").run();
      await applyMigration(database, migration);
      assert.deepEqual(await versions(sqlite), [migration.version]);
      assert.deepEqual(await sqlite.prepare("select token_hash from chat_preview_sessions").first(), { token_hash: "fixture" });
    } finally {
      await sqlite.close();
    }
  });

  for (const dialect of ["mysql", "postgres"] as const) {
    const connection = process.env[dialect === "mysql" ? "TEST_MYSQL_URL" : "TEST_POSTGRES_URL"];
    it(`initializes and upgrades translation sources on ${dialect}`, { skip: !connection }, async () => {
      const migrations = await loadMigrations(projectRoot);
      const repair = migrations.find(item => item.reconciles);
      if (!repair?.reconciles) return;
      const mysqlPool = dialect === "mysql" ? await loadMysqlPool() : undefined;
      const pgPool = dialect === "postgres" ? await loadPgPool() : undefined;
      const connect = (url: string) => mysqlPool ? createMysqlDatabase(url, mysqlPool) : createPostgresDatabase(url, pgPool!);
      const endpoint = new URL(connection!);
      const admin = connect(endpoint.href);
      const directory = await mkdtemp(join(tmpdir(), "sitenera-sql-migration-"));
      const name = "migration_" + randomUUID().replaceAll("-", "");

      async function withEmptyDatabase(suffix: string, run: (database: ReturnType<typeof connect>) => Promise<void>) {
        const databaseName = name + "_" + suffix;
        await admin.prepare(`create database ${databaseName}`).run();
        try {
          endpoint.pathname = "/" + databaseName;
          const database = connect(endpoint.href);
          try {
            await run(database);
          } finally {
            await database.close();
          }
        } finally {
          await admin.prepare(`drop database ${databaseName}`).run();
        }
      }

      try {
        const replayRoot = await writeMigrationReplay(directory);
        const consolidated = join(directory, "consolidated");
        const output = join(directory, "baseline-output");
        const manifest = join(output, "rebaseline.json");
        await prepareBaseline(projectRoot, output);
        const legacyManifest = dialect === "postgres" ? join(output, "legacy.json") : undefined;
        if (legacyManifest) {
          const legacy = JSON.parse(await readFile(manifest, "utf8"));
          assert.equal(legacy.format, 2);
          await writeFile(legacyManifest, JSON.stringify({ ...legacy, format: 1 }));
        }
        const consolidatedMigrations = join(consolidated, "database/migrations");
        await mkdir(consolidatedMigrations, { recursive: true });
        await copyFile(join(output, "0000_baseline.ts"), join(consolidatedMigrations, "0000_baseline.ts"));
        await withEmptyDatabase("reference", async database => {
          assert.deepEqual((await migrateDatabase(database, consolidated)).applied, ["0000"]);
          const initialManifest = await readFile(manifest, "utf8");
          await database.prepare("drop index translation_source_intents_pending_idx /* table translation_source_intents */").run();
          await assert.rejects(recordBaselineReference(database, consolidated, manifest), /missing index: translation_source_intents\.translation_source_intents_pending_idx/);
          assert.equal(await readFile(manifest, "utf8"), initialManifest);
          await database.prepare("create index translation_source_intents_pending_idx on translation_source_intents (group_key,state,attempted_at)").run();
          await database.prepare("alter table translation_source_intents drop column source_checksum").run();
          await assert.rejects(recordBaselineReference(database, consolidated, manifest), /missing column: translation_source_intents\.source_checksum/);
          assert.equal(await readFile(manifest, "utf8"), initialManifest);
          await database.prepare("alter table translation_source_intents add column source_checksum varchar(64)").run();
          const references = await Promise.all([
            recordBaselineReference(database, consolidated, manifest),
            recordBaselineReference(database, consolidated, manifest),
          ]);
          assert.deepEqual(references.map(reference => reference.dialect), [dialect, dialect]);
          if (legacyManifest) await recordBaselineReference(database, consolidated, legacyManifest);
        });
        await withEmptyDatabase("fresh", async database => {
          const key = randomUUID().replaceAll("-", "").repeat(2);
          const host: ServiceHost = {
            deployment: "standalone", mode: "test", environment: { OPS_KEY: key },
            database,
          };
          const environment = {
            OPS_KEY: key,
            REMOTE_SERVICE_ORIGIN: "https://migration.example.com",
            __REMOTE_BRIDGE_FETCH__: (input: RequestInfo | URL, init?: RequestInit) =>
              handleServiceRequest(new Request(input, init), host),
          };
          const remote = createRemoteDatabaseInstance(environment);
          try {
            const migrationsDatabase = await withRemoteDatabaseDialect(remote, environment);
            assert.deepEqual((await migrateDatabase(migrationsDatabase, projectRoot)).applied, migrations.map(item => item.version));
          } finally {
            await remote.close?.();
          }
          await doctorDatabase(database, projectRoot, applicationDatabaseSchema, false);
        });
        await withEmptyDatabase("legacy", async database => {
          const path = join(directory, "database/migrations");
          await mkdir(path, { recursive: true });
          await copyFile(join(projectRoot, "database/migrations/0000_baseline.ts"), join(path, "0000_baseline.ts"));
          const [create, pending] = migrations[1]!.steps as string[];
          const legacy = create!
            .replace("key VARCHAR(240) /* ascii */ PRIMARY KEY NOT NULL COLLATE BINARY", "key VARCHAR(240) PRIMARY KEY NOT NULL")
            .replace("attempted_at VARCHAR(64) NOT NULL DEFAULT ''", "attempted_at VARCHAR(64)");
          await writeSqlFixture(join(path, "0001_cms_translation_sources.ts"), legacy + ";\n\n" + pending + ";\n");
          await migrateDatabase(database, directory);
          await database.prepare("insert into cms_translation_sources (key,token,content_revision,state,source_json) values (?,?,?,?,?)")
            .bind("pending", "a", 2, "pending", '{"title":"Pending"}').run();
          if (dialect === "mysql") {
            await database.prepare("alter table cms_page_locales add column published integer not null default 0").run();
            await assert.rejects(migrateDatabase(database, replayRoot), /Unexpected page locale publication column/);
            await database.prepare("alter table cms_page_locales drop column published").run();
            await database.prepare("alter table cms_page_locales add column published integer not null default 1").run();
            const table = applicationDatabaseSchema.find(table => table.name === "translation_source_intents")!;
            for (const command of splitSql(renderSqlSchema([table]))) await database.prepare(command).run();
            await database.prepare(
              "insert into translation_source_intents (key,group_key,token,content_revision,state) values (?,?,?,?,?)",
            ).bind("pending", "site", "a", 1, "pending").run();
            await assert.rejects(migrateDatabase(database, replayRoot), /Translation source intents changed during migration/);
            assert.deepEqual(await versions(database), ["0000", "0001", "0002", "0003"]);
            await database.prepare("delete from translation_source_intents where key = ?").bind("pending").run();
          } else {
            await database.prepare("alter table database_migration_records add constraint reject_0004 check (version <> '0004')").run();
            await assert.rejects(migrateDatabase(database, replayRoot), (error: unknown) =>
              error instanceof Error && error.cause instanceof Error && error.cause.message.includes("reject_0004"));
            assert.deepEqual(await versions(database), ["0000", "0001", "0002", "0003"]);
            assert.equal(await database.prepare("select 1 from sqlite_master where type='table' and name='translation_source_intents'").first(), null);
            await database.prepare("alter table database_migration_records drop constraint reject_0004").run();
          }
          assert.deepEqual((await migrateDatabase(database, replayRoot)).applied, ["0004", "0005", "0006"]);
          assert.deepEqual(await database.prepare(
            "select group_key,content_revision,source_json,attempted_at from translation_source_intents",
          ).first(), { group_key: "site", content_revision: 2, source_json: '{"title":"Pending"}', attempted_at: "" });
          if (dialect === "mysql") {
            await database.prepare("drop index chat_preview_sessions_expiry_idx /* table chat_preview_sessions */").run();
          } else {
            await database.prepare("drop table chat_preview_sessions").run();
          }
          await database.prepare("delete from database_migration_records where version in ('0005', '0006')").run();
          await database.prepare("delete from database_migration_records where version = '0004'").run();
          await database.prepare("drop index translation_source_intents_pending_idx /* table translation_source_intents */").run();
          await assert.rejects(migrateDatabase(database, replayRoot), /Unexpected translation-source intent index definition/);
          assert.deepEqual(await versions(database), ["0000", "0001", "0002", "0003"]);
          await database.prepare("create index translation_source_intents_pending_idx on translation_source_intents (group_key,state,attempted_at)").run();
          assert.deepEqual((await migrateDatabase(database, replayRoot)).applied, ["0004", "0005", "0006"]);
          assert.deepEqual((await migrateDatabase(database, projectRoot)).applied, migrations.filter(item => item.version > "0006").map(item => item.version));
          assert.deepEqual((await migrateDatabase(database, projectRoot)).applied, []);
          await doctorDatabase(database, projectRoot, applicationDatabaseSchema, false);
          if (legacyManifest) {
            assert.equal((await rebaseline(database, consolidated, legacyManifest, false)).currentVersion, migrations.at(-1)?.version);
            await database.prepare('alter schema public rename to "MigrationTenant"').run();
            const tenant = new URL(endpoint);
            tenant.searchParams.set("options", '-csearch_path="MigrationTenant"');
            const scoped = connect(tenant.href);
            try {
              assert.deepEqual(await scoped.prepare("select current_schema() as name").first(), { name: "MigrationTenant" });
              assert.equal((await rebaseline(scoped, consolidated, manifest, false)).currentVersion, migrations.at(-1)?.version);
              await scoped.prepare("drop index translation_source_intents_pending_idx").run();
              await assert.rejects(rebaseline(scoped, consolidated, manifest, true), /missing index: translation_source_intents\.translation_source_intents_pending_idx/);
              assert.deepEqual(await versions(scoped), migrations.map(item => item.version));
              await scoped.prepare("create index translation_source_intents_pending_idx on translation_source_intents (state,group_key,attempted_at)").run();
              await assert.rejects(rebaseline(scoped, consolidated, manifest, false), /Baseline schema differs in: translation_source_intents/);
              await scoped.prepare("drop index translation_source_intents_pending_idx").run();
              await scoped.prepare("create index translation_source_intents_pending_idx on translation_source_intents (group_key,state,attempted_at)").run();
              assert.equal((await rebaseline(scoped, consolidated, manifest, true)).adopted, true);
              assert.deepEqual(await versions(scoped), ["0000"]);
            } finally {
              await scoped.close();
              await database.prepare('alter schema "MigrationTenant" rename to public').run();
            }
          }
          assert.equal((await rebaseline(database, consolidated, manifest, true)).adopted, true);
          assert.deepEqual(await versions(database), ["0000"]);
          assert.equal((await database.prepare("select content_revision from translation_source_intents").first<{ content_revision: number }>())?.content_revision, 2);
          const sqliteCopy = join(directory, "copy.sqlite");
          await copyConfiguredDatabase(consolidated, "standalone",
            { DATABASE_DRIVER: dialect, DATABASE_URL: endpoint.href },
            { DATABASE_DRIVER: "sqlite", DATABASE_FILE: sqliteCopy },
            undefined, "full", "full");
          const copied = createSqliteDatabase(sqliteCopy, await loadSqliteConstructor());
          try {
            assert.deepEqual(await versions(copied), ["0000"]);
            assert.deepEqual(await copied.prepare("select content_revision from translation_source_intents").first(), { content_revision: 2 });
            assert.deepEqual(await copied.prepare("select count(*) as total from database_migration_history").first(), { total: migrations.length });
          } finally { copied.close(); }
          const server = { DATABASE_DRIVER: dialect, DATABASE_URL: endpoint.href };
          const sqlite = { DATABASE_DRIVER: "sqlite", DATABASE_FILE: sqliteCopy };
          const copyToServer = () => copyConfiguredDatabase(consolidated, "standalone", sqlite, server,
            undefined, "full", "full");
          await withDatabaseCommandLock(database, async () => {
            await assert.rejects(copyToServer(), /Database migration lock is held/);
            assert.ok(await database.prepare("select owner_id from database_migration_lock").first());
          });
          await copyToServer();
          assert.equal(await database.prepare("select owner_id from database_migration_lock").first(), null);
          assert.deepEqual(await versions(database), ["0000"]);
          await database.prepare("update database_migration_records set checksum='different'").run();
          await assert.rejects(copyConfiguredDatabase(consolidated, "standalone", sqlite, server,
            "database_migration_records", undefined, "full"), /Partial database copy cannot replace different migration records/);
          assert.deepEqual(await database.prepare("select checksum from database_migration_records").first(), { checksum: "different" });
          await database.prepare("alter table database_migration_records rename to displaced_migration_records").run();
          await assert.rejects(migrateDatabase(database, consolidated), /missing database_migration_records/);
          assert.equal(await database.prepare("select 1 from sqlite_master where type='table' and name='database_migration_records'").first(), null);
          await checkLockWithoutUniqueConstraint(database);
        });
      } finally {
        await admin.close();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }

  it("reconciles the recorded legacy translation migration without losing rows", async (context) => {
    const migrations = await loadMigrations(projectRoot);
    const repair = migrations.find(item => item.name === "reconcile_cms_translation_sources");
    if (!repair) return context.skip("The compatibility migration has been consolidated");
    const directory = await mkdtemp(join(tmpdir(), "sitenera-old-migration-"));
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    try {
      const [create, pending] = migrations[1]!.steps as string[];
      const path = join(directory, "database/migrations");
      await mkdir(path, { recursive: true });
      await copyFile(join(projectRoot, "database/migrations/0000_baseline.ts"), join(path, "0000_baseline.ts"));
      const legacy = create!
        .replace("key VARCHAR(240) /* ascii */ PRIMARY KEY NOT NULL COLLATE BINARY", "key VARCHAR(240) PRIMARY KEY NOT NULL")
        .replace("attempted_at VARCHAR(64) NOT NULL DEFAULT ''", "attempted_at VARCHAR(64)");
      await writeSqlFixture(join(path, "0001_cms_translation_sources.ts"), legacy + ";\n\n" + pending + ";\n");
      await migrateDatabase(database, directory);
      await database.prepare("insert into cms_translation_sources (key, token, content_revision, state) values ('empty', 'a', 1, 'empty')").run();
      await database.prepare("insert into cms_translation_sources (key, token, content_revision, state, attempted_at, source_checksum) values ('ready', 'b', 2, 'ready', '2026-11-24', ?)").bind("a".repeat(64)).run();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values ('layout','Theme','{}',3,'now','now')").run();
      await database.prepare("insert into cms_translation_sources (key,token,content_revision,layout_id,source_json,copy_key,state,source_checksum) values (?,?,?,?,?,?,?,?)")
        .bind("pending", "c", 3, "layout", '{"title":"Pending"}', "ready", "pending", null).run();
      await database.prepare(`create trigger reject_intent_migration before insert on database_migration_records
        when new.version in ('0003', '0004') begin select raise(abort, 'injected migration failure'); end`).run();
      await assert.rejects(migrateDatabase(database, projectRoot), /injected migration failure/);
      assert.deepEqual(await versions(database), ["0000", "0001", "0002"]);
      const legacyAttempt = await database.prepare("select attempted_at from cms_translation_sources where key='empty'").first();
      assert.deepEqual(legacyAttempt, { attempted_at: null });
      await database.prepare("drop trigger reject_intent_migration").run();
      await database.prepare(`create trigger reject_intent_migration before insert on database_migration_records
        when new.version='0004' begin select raise(abort, 'injected migration failure'); end`).run();
      await assert.rejects(migrateDatabase(database, projectRoot), /injected migration failure/);
      assert.deepEqual(await versions(database), ["0000", "0001", "0002", "0003"]);
      assert.deepEqual(await names(database, "translation_source_intents"), []);
      assert.deepEqual(await names(database, "cms_translation_sources"), ["cms_translation_sources"]);
      await database.prepare("drop trigger reject_intent_migration").run();
      assert.deepEqual((await migrateDatabase(database, projectRoot)).applied, migrations.filter(item => item.version >= "0004").map(item => item.version));
      const rows = await database.prepare("select key, token, attempted_at from translation_source_intents order by key").all();
      assert.deepEqual(rows.results, [
        { key: "empty", token: "a", attempted_at: "" },
        { key: "pending", token: "c", attempted_at: "" },
        { key: "ready", token: "b", attempted_at: "2026-11-24" },
      ]);
      assert.deepEqual(await database.prepare("select group_key,owner_type,owner_id,content_revision,source_json,copy_key,state from translation_source_intents where key='pending'").first(), {
        group_key: "site", owner_type: "layout", owner_id: "layout", content_revision: 3,
        source_json: '{"title":"Pending"}', copy_key: "ready", state: "pending",
      });
      assert.deepEqual(await database.prepare("select source_checksum from translation_source_intents where key='ready'").first(), {
        source_checksum: "a".repeat(64),
      });
      assert.deepEqual(await names(database, "cms_translation_sources"), []);
      const record = await database.prepare("select checksum from database_migration_records where version='0001'").first();
      assert.deepEqual(record, { checksum: migrations[1]!.checksum });
      const publication = migrations.find(item => item.name === "cms_page_locale_drafts");
      const previousPublication = publication?.previousChecksums?.[0];
      assert.ok(publication && previousPublication);
      await database.prepare("update database_migration_records set checksum=? where version='0002'")
        .bind(previousPublication).run();
      assert.deepEqual((await migrateDatabase(database, projectRoot)).applied, []);
      assert.deepEqual(await database.prepare("select checksum from database_migration_records where version='0002'").first(),
        { checksum: publication.checksum });
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("checks and adopts a consolidated baseline without changing business rows", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-rebaseline-"));
    const Sqlite = await loadSqliteConstructor();
    const existing = createSqliteDatabase(":memory:", Sqlite);
    const fresh = createSqliteDatabase(":memory:", Sqlite);
    try {
      const source = join(directory, "source");
      const sourceMigrations = join(source, "database/migrations");
      await mkdir(sourceMigrations, { recursive: true });
      await writeSqlFixture(join(sourceMigrations, "0000_baseline.ts"), renderSqlSchema(applicationDatabaseSchema) + "select 42;");
      await writeSqlFixture(join(sourceMigrations, "0001_no_schema_change.ts"), "select 1;");
      const dataMigration = join(sourceMigrations, "0002_store_migration_metadata.ts");
      await writeSqlFixture(dataMigration, `
        insert into translation_source_intents (key,group_key,token,content_revision,state)
        select version,'site',checksum,1,'empty' from database_migration_records where version='0001';
      `);
      await assert.rejects(prepareBaseline(source, join(directory, "invalid-output")), /would omit initial data/);
      await rm(dataMigration);
      const output = join(directory, "output");
      await prepareBaseline(source, output);
      const migrations = join(directory, "database/migrations");
      await mkdir(migrations, { recursive: true });
      await copyFile(join(output, "0000_baseline.ts"), join(migrations, "0000_baseline.ts"));
      const manifest = join(output, "rebaseline.json");
      await migrateDatabase(existing, source);
      assert.deepEqual((await migrateDatabase(fresh, directory)).applied, ["0000"]);
      const [previousBaseline] = await loadMigrations(source);
      await fresh.prepare("update database_migration_records set checksum=? where version='0000'").bind(previousBaseline!.checksum).run();
      await assert.rejects(migrateDatabase(fresh, directory), /must adopt the consolidated baseline/);
      await existing.prepare("insert into translation_source_intents (key,group_key,token,content_revision,state) values ('kept','site','token',1,'empty')").run();
      assert.equal((await rebaseline(existing, directory, manifest, false)).adopted, false);
      assert.deepEqual(await versions(existing), ["0000", "0001"]);
      await existing.prepare("drop index translation_source_intents_pending_idx").run();
      const incomplete = JSON.parse(await readFile(manifest, "utf8"));
      delete incomplete.schemas.sqlite.translation_source_intents;
      const incompleteFile = join(output, "incomplete.json");
      await writeFile(incompleteFile, JSON.stringify(incomplete));
      await assert.rejects(rebaseline(existing, directory, incompleteFile, true), /Baseline schema differs in: translation_source_intents/);
      await assert.rejects(rebaseline(existing, directory, manifest, true), /Baseline schema differs in: translation_source_intents/);
      assert.deepEqual(await versions(existing), ["0000", "0001"]);
      await existing.prepare("create index translation_source_intents_pending_idx on translation_source_intents (group_key,state,attempted_at)").run();
      assert.equal((await rebaseline(existing, directory, manifest, true)).adopted, true);
      assert.equal((await rebaseline(existing, directory, manifest, true)).adopted, true);
      assert.deepEqual(await versions(existing), ["0000"]);
      assert.deepEqual((await existing.prepare("select count(*) as total from database_migration_history").first()), { total: 2 });
      assert.deepEqual((await existing.prepare("select token from translation_source_intents where key='kept'").first()), { token: "token" });
      await writeSqlFixture(join(sourceMigrations, "0000_baseline.ts"), renderSqlSchema(applicationDatabaseSchema) + "select 1;");
      await assert.rejects(migrateDatabase(existing, source), /adopted baseline belongs to a different release/);
    } finally {
      existing.close();
      fresh.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("upgrades a D1 database with the published document-version migration", async () => {
    const publishedChecksums = [
      "f7861b8b0421c05fe3b502c43800e352af0d0465f7370af985ea654411f01c9a",
      "ba2e0b1f5259137a15149733f284a459bb7e3fdf360789b44525aca9f02411c1",
      "97cef94ead3492126c8136335dc655202a8f2224c79bad4d4d440615f18d3c72",
      "306e4f2cd82c46aba9fea94d3c38cc0e43ee35dd34bd49adce99ef10f5c75f6e",
      "ba4a5bfb194359b695eab343d62b1f85585003b0feb43f4e1d7b3839907dc8ca",
      "d5f3a3f5972db99f9f415d0c8ddac3227a43c430592040490dba0787432f2949",
      "8f7b6e21dbe49a823f10bb7dcf99e7c381fef53542b1446395dc1dcf1e4a36f4",
      "3f0eda615ddcfd55c0f6f41563809ee0dad1d4f028ef51f873e79d2126c5554e",
      "031cc404c27418c74c7121458a1f6aa7806c4dd2e75f0002dd829490b4f8f7d1",
    ];
    const published = (await loadMigrations(projectRoot)).filter(item => item.version <= "0008");
    assert.deepEqual(published.map(item => item.checksum), publishedChecksums);
    assert.equal(published.at(-1)?.name, "document_versions");
    const mf = new Miniflare({ workers: [{ config: {
      name: "published-migration-replay",
      compatibilityDate: "2025-01-01",
      manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default {}" } } },
      env: { DB: { type: "d1", id: randomUUID() } },
    } }] });
    try {
      const database = createWorkersD1Database(await mf.getD1Database("DB"));
      for (const migration of published) await applyMigration(database, migration);
      const before = await databaseStatus(database, projectRoot);
      assert.equal(before.currentVersion, "0008");
      assert.deepEqual(before.pendingMigrations, ["0009", "0010", "0011", "0012"]);
      const timestamp = new Date().toISOString();
      await database.prepare("insert into config_records (id, key, value_raw, encoding, version, created_at, updated_at) values (?, ?, ?, ?, 1, ?, ?)")
        .bind(randomUUID(), "cms.site.seo", "{}", "json", timestamp, timestamp).run();

      assert.deepEqual((await migrateDatabase(database, projectRoot)).applied, before.pendingMigrations);
      assert.deepEqual((await databaseStatus(database, projectRoot)).pendingMigrations, []);
      assert.equal((await doctorDatabase(database, projectRoot, applicationDatabaseSchema, false)).currentVersion, "0012");
      assert.deepEqual(await database.prepare("select name, checksum from database_migration_records where version='0008'").first(), {
        name: "document_versions", checksum: publishedChecksums.at(-1),
      });
      assert.deepEqual(await database.prepare("select value_raw from config_records where key='cms.site.seo'").first(), { value_raw: "{}" });
      await database.prepare("update config_records set value_raw=? where key='cms.site.seo'").bind('{"title":"Updated"}').run();
      assert.deepEqual(await database.prepare("select revision from document_versions where scope='site-seo'").first(), { revision: 2 });
      assert.deepEqual((await migrateDatabase(database, projectRoot)).applied, []);
    } finally {
      await mf.dispose();
    }
  });

  it("repairs and adopts the baseline through D1 batches", async (context) => {
    const migrations = await loadMigrations(projectRoot);
    const repair = migrations.find(item => item.name === "reconcile_cms_translation_sources");
    if (!repair?.reconciles) return context.skip("The compatibility migration has been consolidated");
    const [create, pending] = migrations.find(item => item.version === repair.reconciles!.version)!.steps as string[];
    const legacy = create!
      .replace("key VARCHAR(240) /* ascii */ PRIMARY KEY NOT NULL COLLATE BINARY", "key VARCHAR(240) PRIMARY KEY NOT NULL")
      .replace("attempted_at VARCHAR(64) NOT NULL DEFAULT ''", "attempted_at VARCHAR(64)");
    const mf = new Miniflare({
      workers: [{
        config: {
          name: "translation-source-migration",
          compatibilityDate: "2025-01-01",
          manifest: {
            mainModule: "index.js",
            modulesRoot: "/",
            modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } },
          },
          env: { DB: { type: "d1", id: crypto.randomUUID() } },
        },
      }],
    });
    const directory = await mkdtemp(join(tmpdir(), "sitenera-d1-rebaseline-"));
    try {
      const replayRoot = await writeMigrationReplay(directory);
      const binding = await mf.getD1Database("DB");
      const database = createWorkersD1Database(binding);
      const baseline = migrations[0]!;
      await database.batch((baseline.steps as string[]).map(sql => database.prepare(sql)));
      await database.batch([
        database.prepare(legacy),
        database.prepare(pending!),
        database.prepare("insert into cms_translation_sources (key,token,content_revision,state) values ('kept','token',1,'empty')"),
        database.prepare("insert into database_migration_records values (?,?,?,0,?)")
          .bind(baseline.version, baseline.name, baseline.checksum, "2026-11-24"),
        database.prepare("insert into database_migration_records values (?,?,?,0,?)")
          .bind(repair.reconciles.version, "cms_translation_sources", repair.reconciles.from, "2026-11-24"),
      ]);
      assert.deepEqual((await migrateDatabase(database, replayRoot)).applied, ["0002", "0003", "0004", "0005", "0006"]);
      await database.prepare("drop table chat_preview_sessions").run();
      await database.prepare("delete from database_migration_records where version in ('0005', '0006')").run();
      await database.prepare("delete from database_migration_records where version='0004'").run();
      await database.prepare("drop index translation_source_intents_pending_idx").run();
      await assert.rejects(migrateDatabase(database, replayRoot), /Unexpected translation-source intent index definition/);
      assert.deepEqual(await versions(database), ["0000", "0001", "0002", "0003"]);
      await database.prepare("create index translation_source_intents_pending_idx on translation_source_intents (group_key,state,attempted_at)").run();
      assert.deepEqual((await migrateDatabase(database, replayRoot)).applied, ["0004", "0005", "0006"]);
      await migrateDatabase(database, projectRoot);
      const output = join(directory, "output");
      await prepareBaseline(projectRoot, output);
      const next = join(directory, "database/migrations");
      await mkdir(next, { recursive: true });
      await copyFile(join(output, "0000_baseline.ts"), join(next, "0000_baseline.ts"));
      assert.equal((await rebaseline(database, directory, join(output, "rebaseline.json"), true)).currentVersion, "0000");
      assert.deepEqual(await database.prepare("select key,attempted_at from translation_source_intents").first(), { key: "kept", attempted_at: "" });
      const sqliteCopy = join(directory, "copy.sqlite");
      await copyConfiguredDatabase(directory, "workers", { DB: binding },
        { DATABASE_DRIVER: "sqlite", DATABASE_FILE: sqliteCopy }, undefined, "full", "full");
      const copied = createSqliteDatabase(sqliteCopy, await loadSqliteConstructor());
      try {
        assert.deepEqual(await copied.prepare("select key from translation_source_intents").first(), { key: "kept" });
        assert.equal(await copied.prepare("select name from sqlite_schema where name='_cf_METADATA'").first(), null);
        const timestamp = new Date().toISOString();
        await copied.prepare("insert into config_records (id, key, value_raw, encoding, version, created_at, updated_at) values (?, ?, ?, ?, 1, ?, ?)")
          .bind(randomUUID(), "cms.site.seo", "{}", "json", timestamp, timestamp).run();
        assert.deepEqual(await copied.prepare("select revision from document_versions where scope='site-seo'").first(), { revision: 1 });
      } finally { copied.close(); }
      await checkLockWithoutUniqueConstraint(database);
    } finally {
      await mf.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("adds nullable entry fields on Workers D1 and rejects incompatible columns", async () => {
    const mf = new Miniflare({ workers: [{ config: { name: "article-date-test", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
    try {
      const db = createWorkersD1Database(await mf.getD1Database("DB"));
      await db.prepare("create table cms_entry_article (id text primary key, page_id text)").run();
      await db.prepare("insert into cms_entry_article values ('a', 'p')").run();
      const { addEntryFields } = await import("@service/features/cms/sync/add-entry-fields.ts");
      const { compileModelFields } = await import("@service/features/cms/entry/model-fields.ts");
      const { fields } = compileModelFields("article", [{ key: "published_date", type: "date" }]);
      await addEntryFields(db, "cms_entry_article", fields);
      await addEntryFields(db, "cms_entry_article", fields);
      await db.prepare('alter table cms_entry_article add column field_conflict integer').run();
      const conflicting = compileModelFields("article", [{ key: "conflict", type: "text" }]).fields;
      await assert.rejects(() => addEntryFields(db, "cms_entry_article", conflicting), /Existing column is incompatible/);
      const row = await db.prepare("select page_id, field_published_date from cms_entry_article where id = 'a'")
        .first<{ page_id: string; field_published_date: string | null }>();
      assert.deepEqual(row, { page_id: "p", field_published_date: null });
    } finally { await mf.dispose(); }
  });

  it("runs ORM seed commands once and executes SQL files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-orm-seed-"));
    try {
      await writeProject(directory);
      await writeFile(join(directory, "database/seeds/0001_notes.ts"), `
        import { orm } from "@platform/database/builder.ts";
        export default [orm().table("notes").insert({ id: 1, body: "ORM seed" })];
      `);
      const sql = join(directory, "update.sql");
      await writeFile(sql, "update/* table */notes set body='SQL file'-- filter\nwhere id=1;");
      await withDatabase(async db => {
        await migrateDatabase(db, directory);
        assert.equal((await seedDatabase(db, directory)).applied, 1);
        assert.equal((await seedDatabase(db, directory)).applied, 0);
        assert.equal((await db.prepare("select body from notes where id=1").first<{ body: string }>())?.body, "ORM seed");
        assert.equal((await executeDatabaseFile(db, sql)).rowsWritten, 1);
        assert.equal((await db.prepare("select body from notes where id=1").first<{ body: string }>())?.body, "SQL file");
      });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("blocks database command files while a migration holds the lock", async () => {
    await withDatabase(async (db, directory) => {
      await writeProject(directory);
      await migrateDatabase(db, directory);
      const sql = join(directory, "insert.sql");
      await writeFile(sql, "insert into notes (id, body) values (1, 'manual');");
      await db.prepare("insert into database_migration_lock values ('schema', 'other', '2000-01-01', '2000-01-01')").run();
      await assert.rejects(() => executeDatabaseFile(db, sql), /migration lock is held/);
      assert.equal(await noteCount(db), 0);
      await db.prepare("delete from database_migration_lock where owner_id='other'").run();
      assert.equal((await executeDatabaseFile(db, sql)).rowsWritten, 1);
    });
  });

  it("rejects a missing custom baseline seed without retiring its record", async () => {
    await withDatabase(async (db, directory) => {
      await writeProject(directory);
      await migrateDatabase(db, directory);
      const path = join(directory, "database/seeds/0000_custom.ts");
      await writeSqlFixture(path, "insert into notes (id, body) values (2, 'custom');");
      await seedDatabase(db, directory);
      await rm(path);
      await assert.rejects(() => seedDatabase(db, directory), /unknown seeds: database\/seeds\/0000_custom/);
      assert.ok(await db.prepare("select seed_key from database_seed_records where seed_key='database/seeds/0000_custom'").first());
    });
  });

  it("rechecks recorded migrations after another executor advances a newly initialized database", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      let peerRan = false;
      const firstExecutor = {
        ...sqlite,
        async batch(statements: Parameters<typeof sqlite.batch>[0]) {
          const results = await sqlite.batch(statements);
          if (!peerRan) {
            peerRan = true;
            assert.deepEqual((await migrateDatabase(sqlite, directory)).applied, ["0001"]);
          }
          return results;
        },
      };
      assert.deepEqual(await migrateDatabase(firstExecutor, directory), {
        currentVersion: "0001", applied: ["0000"], pending: [],
      });
      assert.deepEqual(await versions(sqlite), ["0000", "0001"]);
    });
  });

  it("keeps a second executor out when the lock table lost its unique constraint", async () => {
    await withDatabase(async (database, directory) => {
      await writeProject(directory);
      await migrateDatabase(database, directory);
      await writeSqlFixture(join(directory, "database/migrations/0002_extra.ts"), "create table extra (id integer primary key);");
      database.execute(`
        alter table database_migration_lock rename to original_lock;
        create table database_migration_lock as select * from original_lock;
        drop table original_lock;
      `);
      const contender = createSqliteDatabase(join(directory, "default.sqlite"), await loadSqliteConstructor());
      try {
        await withDatabaseCommandLock(database, async () => {
          const held = await database.prepare("select owner_id from database_migration_lock").all();
          assert.equal(held.results.length, 1);
          await assert.rejects(migrateDatabase(contender, directory), /migration lock is held by another executor/);
          assert.deepEqual((await database.prepare("select owner_id from database_migration_lock").all()).results, held.results);
          assert.deepEqual(await names(database, "extra"), []);
        });
        assert.deepEqual((await migrateDatabase(contender, directory)).applied, ["0002"]);
        assert.equal(await database.prepare("select owner_id from database_migration_lock").first(), null);
      } finally {
        contender.close();
      }
    });
  });

  it("rejects an incremental-only directory before any migration runs on an empty database", async () => {
    await withDatabase(async (sqlite, directory) => {
      const migrations = join(directory, "database/migrations");
      await mkdir(migrations, { recursive: true });
      await writeFile(join(migrations, "0001_increment.ts"), `
        export async function migrate(database) {
          await database.prepare("create table unexpected (id integer primary key)").run();
        }
      `);
      await assert.rejects(migrateDatabase(sqlite, directory), /Initial database migration 0000 is missing/);
      assert.deepEqual(await names(sqlite, "unexpected"), []);
    });
  });

  it("stops when bootstrap created bookkeeping tables but never recorded the initial migration", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      await migrateDatabase(sqlite, directory);
      await sqlite.prepare("delete from database_migration_records").run();
      await assert.rejects(databaseStatus(sqlite, directory), /without a recorded initial migration/);
      await assert.rejects(doctorDatabase(sqlite, directory, [], false), /without a recorded initial migration/);
      await assert.rejects(() => migrateDatabase(sqlite, directory), /without a recorded initial migration/);
      assert.deepEqual(await versions(sqlite), []);
    });
  });

  it("does not bootstrap over a database with a missing migration ledger", async () => {
    await withDatabase(async (database, directory) => {
      await writeProject(directory);
      await migrateDatabase(database, directory);
      await database.prepare("drop table database_migration_records").run();
      await writeFile(join(directory, "database/migrations/0000_initial.ts"), `
        export async function migrate(database) {
          await database.prepare("create table unexpected (id integer primary key)").run();
        }
      `);
      await assert.rejects(migrateDatabase(database, directory), /missing database_migration_records/);
      assert.deepEqual(await names(database, "unexpected"), []);
    });
  });

  it("rejects duplicate ledger entries before applying pending migrations", async () => {
    await withDatabase(async (database, directory) => {
      await writeProject(directory);
      await migrateDatabase(database, directory);
      database.execute(`
        alter table database_migration_records rename to original_records;
        create table database_migration_records as select * from original_records;
        insert into database_migration_records select * from original_records where version='0001';
      `);
      await writeSqlFixture(join(directory, "database/migrations/0002_extra.ts"), "create table unexpected (id integer primary key);");
      await assert.rejects(databaseStatus(database, directory), /Duplicate version in database_migration_records: 0001/);
      await assert.rejects(doctorDatabase(database, directory, [], false), /Duplicate version in database_migration_records: 0001/);
      await assert.rejects(migrateDatabase(database, directory), /Duplicate version in database_migration_records: 0001/);
      assert.deepEqual(await names(database, "unexpected"), []);
    });
  });

  it("preserves the retired seed record when another recorded seed fails validation", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      await migrateDatabase(sqlite, directory);
      await seedDatabase(sqlite, directory);
      const legacyKey = "database/seeds/0000_initial";
      await sqlite.prepare("insert into database_seed_records values (?, ?, ?)")
        .bind(legacyKey, "legacy-checksum", new Date().toISOString()).run();
      await writeSqlFixture(join(directory, "database/seeds/0001_notes.ts"), "select 1;");
      await assert.rejects(() => seedDatabase(sqlite, directory), /Seed checksum changed/);
      await rm(join(directory, "database/seeds/0001_notes.ts"));
      await assert.rejects(() => seedDatabase(sqlite, directory), /unknown seeds/);
      assert.ok(await sqlite.prepare("select seed_key from database_seed_records where seed_key=?").bind(legacyKey).first());
    });
  });

  it("checks existing columns on Workers D1 without changing rows", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-doctor-d1-"));
    const mf = new Miniflare({ workers: [{ config: { name: "doctor-test", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
    try {
      await writeProject(directory);
      const database = createWorkersD1Database(await mf.getD1Database("DB"));
      await migrateDatabase(database, directory);
      await seedDatabase(database, directory);
      const tables = [{ name: "notes", columns: [{ name: "id" }, { name: "body" }] }];
      assert.equal((await doctorDatabase(database, directory, tables, false)).tables, 1);
      await assert.rejects(() => doctorDatabase(database, directory, [{ name: "notes", columns: [{ name: "id" }, { name: "missing_column" }] }], false), /notes\.missing_column/);
      assert.equal((await database.prepare("select body from notes").first<{ body: string }>())?.body, "it's;ok");
    } finally { await mf.dispose(); await rm(directory, { recursive: true, force: true }); }
  });

  it("applies each migration and seed once", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-db-command-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    try {
      await writeProject(directory);
      assert.deepEqual((await migrateDatabase(sqlite, directory)).applied, ["0000", "0001"]);
      assert.deepEqual((await migrateDatabase(sqlite, directory)).applied, []);
      assert.equal((await seedDatabase(sqlite, directory)).applied, 1);
      assert.equal((await seedDatabase(sqlite, directory)).applied, 0);
      assert.deepEqual(await databaseStatus(sqlite, directory), {
        currentVersion: "0001",
        pendingMigrations: [],
        seedsApplied: 1,
        pendingSeeds: [],
      });
      assert.equal(
        (await doctorDatabase(sqlite, directory, [
          { name: "database_migration_records", columns: [{ name: "version" }] },
          { name: "database_migration_lock", columns: [{ name: "lock_key" }] },
          { name: "database_seed_records", columns: [{ name: "seed_key" }] },
          { name: "notes", columns: [{ name: "id" }, { name: "body" }] },
        ], true)).integrity,
        "ok",
      );
      assert.equal(
        (await sqlite.prepare("select body from notes").first<{ body: string }>())?.body,
        "it's;ok",
      );
      await assert.rejects(() => doctorDatabase(sqlite, directory, [
        { name: "notes", columns: [{ name: "id" }, { name: "missing_column" }] },
      ], true), /Database schema check failed for notes\.missing_column/);
      assert.equal((await sqlite.prepare("select body from notes").first<{ body: string }>())?.body, "it's;ok");
      await writeSqlFixture(join(directory, "database/migrations/0001_notes.ts"), "select 1;\n");
      await assert.rejects(() => migrateDatabase(sqlite, directory), /Migration checksum changed: 0001/);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects empty checksums on recorded migrations and seeds", async () => {
    await withDatabase(async (database, directory) => {
      await writeProject(directory);
      await migrateDatabase(database, directory);
      await seedDatabase(database, directory);
      const migration = await database.prepare("select checksum from database_migration_records where version='0001'").first<{ checksum: string }>();
      assert.ok(migration);
      await database.prepare("update database_migration_records set checksum='' where version='0001'").run();
      await assert.rejects(databaseStatus(database, directory), /Migration checksum changed: 0001/);
      await assert.rejects(migrateDatabase(database, directory), /Migration checksum changed: 0001/);
      await database.prepare("update database_migration_records set checksum=? where version='0001'").bind(migration.checksum).run();
      database.execute("pragma ignore_check_constraints = on");
      await database.prepare("update database_seed_records set checksum=''").run();
      database.execute("pragma ignore_check_constraints = off");
      await assert.rejects(databaseStatus(database, directory), /Seed checksum changed/);
      await assert.rejects(seedDatabase(database, directory), /Seed checksum changed/);
      await writeFile(join(directory, "database/migrations/0001_notes.ts"), `
        export const previousChecksums = ["", "a".repeat(64)];
        export async function migrate() {}
      `);
      assert.deepEqual((await loadMigrations(directory))[1]?.previousChecksums, ["a".repeat(64)]);
    });
  });

  it("only records a resumed translation migration with an intact destination", async (context) => {
    await withDatabase(async (database, directory) => {
      const migrations = await loadMigrations(projectRoot);
      const translation = migrations.find(migration => migration.name === "translation_source_intents");
      if (!translation) return context.skip("The translation migration has been consolidated");
      const replayRoot = await writeMigrationReplay(directory);
      await migrateDatabase(database, replayRoot);
      await database.prepare("insert into translation_source_intents (key,group_key,token,content_revision,state) values ('kept','site','token',1,'ready')").run();
      await database.prepare("drop table chat_preview_sessions").run();
      await database.prepare("delete from database_migration_records where version in ('0005', '0006')").run();
      await database.prepare("delete from database_migration_records where version='0004'").run();
      await database.prepare("drop index translation_source_intents_pending_idx").run();
      await assert.rejects(migrateDatabase(database, replayRoot), /Unexpected translation-source intent/);
      assert.deepEqual(await versions(database), ["0000", "0001", "0002", "0003"]);
      await database.prepare("create index translation_source_intents_pending_idx on translation_source_intents (group_key,state,attempted_at)").run();
      assert.deepEqual((await migrateDatabase(database, replayRoot)).applied, ["0004", "0005", "0006"]);
      assert.deepEqual(await database.prepare("select key from translation_source_intents").first(), { key: "kept" });
      assert.equal(translation.previousChecksums?.length, 2);
      for (const previous of translation.previousChecksums ?? []) {
        await database.prepare("update database_migration_records set checksum=? where version='0004'").bind(previous).run();
        assert.deepEqual((await migrateDatabase(database, replayRoot)).applied, []);
        assert.deepEqual(await database.prepare("select checksum from database_migration_records where version='0004'").first(),
          { checksum: translation.checksum });
      }
    });
  });

  it("continues an upgrade when a committed migration cannot save its duration", async (context) => {
    const warn = context.mock.method(log, "warn", (input: Parameters<typeof log.warn>[0]) => { assert.ok(input.message); });
    await withDatabase(async (database, directory) => {
      await writeProject(directory);
      await migrateDatabase(database, directory);
      await writeSqlFixture(join(directory, "database/migrations/0002_notes.ts"), "insert into notes values (2, 'recorded');");
      await writeSqlFixture(join(directory, "database/migrations/0003_notes.ts"), "insert into notes values (3, 'continued');");
      database.execute(`
        create trigger block_duration before update of execution_ms on database_migration_records
        when new.version = '0002' begin select raise(abort, 'duration write failed'); end;
      `);
      const cache = {
        async get() { return null; },
        async getMany() { return []; },
        async put() {},
        async list() { return ["page:cached"]; },
        async delete() {},
      };
      assert.deepEqual(await upgradeDatabase(database, cache, directory), {
        currentVersion: "0003", applied: ["0002", "0003"], pending: [], invalidated: 1,
      });
      assert.deepEqual(await versions(database), ["0000", "0001", "0002", "0003"]);
      assert.equal(warn.mock.calls.length, 1);
      const [warning] = warn.mock.calls[0]!.arguments;
      assert.match(warning.message!, /0002/);
      assert.match(String(warning.error), /duration write failed/);
      assert.deepEqual((await upgradeDatabase(database, cache, directory)).applied, []);
      assert.equal(await noteCount(database), 2);
    });
  });

  it("reports a migration failure together with a lock release failure", async () => {
    await withDatabase(async (database, directory) => {
      await writeProject(directory);
      await migrateDatabase(database, directory);
      await writeSqlFixture(join(directory, "database/migrations/0002_notes.ts"), "insert into missing_migration_table values (1);");
      database.execute(`
        create trigger block_release before delete on database_migration_lock
        begin select raise(abort, 'lock release failed'); end;
      `);
      await assert.rejects(migrateDatabase(database, directory), (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.match(error.message, /missing_migration_table/);
        assert.match(error.message, /lock release failed/);
        assert.equal(error.errors.length, 2);
        return true;
      });
      assert.deepEqual(await versions(database), ["0000", "0001"]);
      assert.ok(await database.prepare("select owner_id from database_migration_lock where lock_key='schema'").first());
      await writeSqlFixture(join(directory, "database/migrations/0002_notes.ts"), "select 1;");
      database.execute(`
        drop trigger block_release;
        delete from database_migration_lock where lock_key='schema';
        create trigger block_release before delete on database_migration_lock
        begin select raise(abort, 'lock release failed'); end;
      `);
      await assert.rejects(migrateDatabase(database, directory), /Database command completed.*Could not release.*lock release failed/);
      assert.deepEqual(await versions(database), ["0000", "0001", "0002"]);
    });
  });

  it("retries public cache invalidation after committed deployment migrations", async () => {
    await withDatabase(async (db, directory) => {
      await writeProject(directory);
      const keys = new Set([
        "layout:theme", "template:theme:page", "page:id", "page-locale:id:fr",
        "page-document:site.example/article", "route:site.example/article", "seo-modules",
        "translation:source:cms.template.site.theme.template",
        "translation:record:fr:cms.module.site.module.page.entry",
        "translation:record:fr:cms.module.site.module.entry.entry",
        "session:existing",
      ]);
      let fail = true;
      let generation = "before-upgrade";
      const cache = {
        async get() { return null; },
        async getMany() { return []; },
        async put(key: string, value: string) {
          if (key === entryDocumentGenerationKey) generation = value;
        },
        async list() { return [...keys]; },
        async delete(key: string) {
          if (key === "layout:theme" && fail) throw new Error("Cache unavailable");
          keys.delete(key);
        },
      };
      await assert.rejects(() => upgradeDatabase(db, cache, directory), /migrations completed.*Rerun/);
      assert.deepEqual((await databaseStatus(db, directory)).pendingMigrations, []);
      assert.equal(generation, "before-upgrade");
      fail = false;
      assert.deepEqual(await upgradeDatabase(db, cache, directory), {
        currentVersion: "0001", applied: [], pending: [], invalidated: 1,
      });
      assert.notEqual(generation, "before-upgrade");
      assert.deepEqual([...keys].sort(), [
        "session:existing", "translation:record:fr:cms.module.site.module.entry.entry",
      ]);
    });
  });

  it("refreshes the initial seed checksum and does not repeat covered rows", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      await migrateDatabase(sqlite, directory);
      const baseline = [
        "insert into notes (id, body) values (1, 'it''s;ok');",
        "insert into notes (id, body) values (2, 'later');",
        "",
      ].join("\n");
      await writeSqlFixture(join(directory, "database/seeds/0000_initial.ts"), baseline);
      assert.equal((await seedDatabase(sqlite, directory)).applied, 2);
      assert.equal(await noteCount(sqlite), 2);
      const before = await sqlite
        .prepare("select checksum from database_seed_records where seed_key = 'database/seeds/0000_initial'")
        .first<{ checksum: string }>();
      await writeSqlFixture(join(directory, "database/seeds/0000_initial.ts"), `${baseline}select 42; -- rewritten\n`);
      assert.equal((await seedDatabase(sqlite, directory)).applied, 0);
      const after = await sqlite
        .prepare("select checksum from database_seed_records where seed_key = 'database/seeds/0000_initial'")
        .first<{ checksum: string }>();
      assert.notEqual(after?.checksum, before?.checksum);
      assert.equal(await noteCount(sqlite), 2);
      await writeSqlFixture(
        join(directory, "database/seeds/0001_notes.ts"),
        "insert into notes (id, body) values (1, 'changed');\n",
      );
      await assert.rejects(
        () => seedDatabase(sqlite, directory),
        /Seed checksum changed: database\/seeds\/0001_notes/,
      );
      await writeSqlFixture(
        join(directory, "database/seeds/0001_notes.ts"),
        "insert into notes (id, body) values (1, 'it''s;ok');\n",
      );
      await writeSqlFixture(
        join(directory, "database/seeds/0002_extra.ts"),
        "insert into notes (id, body) values (3, 'extra');\n",
      );
      await writeSqlFixture(
        join(directory, "database/seeds/0000_initial.ts"),
        `${baseline}insert into notes (id, body) values (3, 'extra');\n`,
      );
      assert.equal((await seedDatabase(sqlite, directory)).applied, 1);
      assert.equal(await noteCount(sqlite), 3);
    });
  });

  it("records a new initial seed without rerunning incremental seeds", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      await migrateDatabase(sqlite, directory);
      assert.equal((await seedDatabase(sqlite, directory)).applied, 1);
      await writeSqlFixture(
        join(directory, "database/seeds/0000_initial.ts"),
        "insert into notes (id, body) values (1, 'it''s;ok');\ninsert into notes (id, body) values (2, 'later');\n",
      );
      assert.equal((await seedDatabase(sqlite, directory)).applied, 1);
      assert.equal(await noteCount(sqlite), 1);
      const keys = await sqlite
        .prepare("select seed_key from database_seed_records order by seed_key")
        .all<{ seed_key: string }>();
      assert.deepEqual(keys.results, [
        { seed_key: "database/seeds/0000_initial" },
        { seed_key: "database/seeds/0001_notes" },
      ]);
      await writeSqlFixture(
        join(directory, "database/seeds/0002_extra.ts"),
        "insert into notes (id, body) values (2, 'later');\n",
      );
      assert.equal((await seedDatabase(sqlite, directory)).applied, 1);
      assert.equal(await noteCount(sqlite), 2);
    });
  });

  it("rolls back covered seed records when the baseline insert fails", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      await migrateDatabase(sqlite, directory);
      await writeSqlFixture(
        join(directory, "database/seeds/0000_initial.ts"),
        "insert into notes (id, body) values (1, 'it''s;ok');\ninsert into notes (id, body) values (1, 'it''s;ok');\n",
      );
      await assert.rejects(() => seedDatabase(sqlite, directory), /unique constraint failed/i);
      assert.equal(await noteCount(sqlite), 0);
      const seeded = await sqlite.prepare("select count(*) as total from database_seed_records").all<{ total: number }>();
      assert.deepEqual(seeded.results, [{ total: 0 }]);
    });
  });

  it("rejects a changed baseline before applying later files", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      await migrateDatabase(sqlite, directory);
      const before = await sqlite
        .prepare("select checksum from database_migration_records where version = '0000'")
        .first<{ checksum: string }>();
      const initial = await readFile(join(directory, "database/migrations/0000_initial.ts"), "utf8");
      await writeFile(join(directory, "database/migrations/0000_initial.ts"), initial.replace("export default [", 'export default [new SchemaCommand("select 42"),'));
      await writeSqlFixture(
        join(directory, "database/migrations/0002_extra.ts"),
        "create table extra (id integer primary key);\n",
      );
      await assert.rejects(databaseStatus(sqlite, directory), /Migration checksum changed: 0000/);
      await assert.rejects(migrateDatabase(sqlite, directory), /Migration checksum changed: 0000/);
      const after = await sqlite
        .prepare("select checksum from database_migration_records where version = '0000'")
        .first<{ checksum: string }>();
      assert.deepEqual(after, before);
      assert.deepEqual(await versions(sqlite), ["0000", "0001"]);
      assert.deepEqual(await names(sqlite, "extra"), []);
    });
  });

  it("initializes the repository schema from the baseline and current migration", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-db-baseline-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    try {
      const migrated = await migrateDatabase(sqlite, projectRoot);
      const migrations = await loadMigrations(projectRoot);
      assert.deepEqual(migrated, { currentVersion: migrations.at(-1)?.version, applied: migrations.map(item => item.version), pending: [] });
      if (migrations.some(item => item.name === "cms_translation_sources")) {
        assert.deepEqual(migrations[0]?.steps, splitSql(renderSqlSchema(baselineDatabaseSchema)));
      }
      assert.deepEqual(await names(sqlite, "analytics_search_settings"), []);
      const issuerColumn = await sqlite.prepare("select name from pragma_table_info('admin_assistant_bridge_tickets') where name = 'agent_credential_hash'").first<{ name: string }>();
      assert.equal(issuerColumn?.name, "agent_credential_hash");
      const revocationTable = await sqlite.prepare("select name from sqlite_master where type = 'table' and name = 'admin_agent_revocations'").first<{ name: string }>();
      assert.equal(revocationTable?.name, "admin_agent_revocations");
      assert.deepEqual(migrated.applied, migrations.map(migration => migration.version));
      const revisionColumn = await sqlite.prepare("select name from pragma_table_info('translation_groups') where name = 'declaration_revision'").first<{ name: string }>();
      assert.equal(revisionColumn?.name, "declaration_revision");
      const notificationColumn = await sqlite.prepare("select dflt_value from pragma_table_info('translation_effects') where name = 'notify_records'").first<{ dflt_value: string }>();
      assert.equal(notificationColumn?.dflt_value, "0");
      const channelIndex = await sqlite.prepare("select name from pragma_index_info('analytics_serp_samples_channel_idx') order by seqno").all<{ name: string }>();
      assert.deepEqual(channelIndex.results.map(column => column.name), ["channel_id", "engine"]);
      const categoryIndex = await sqlite.prepare("select name from pragma_index_info('cms_index_references_category_idx') order by seqno").all<{ name: string }>();
      assert.deepEqual(categoryIndex.results.map(column => column.name), ["resource_type", "resource_id", "owner_type", "field_key", "locale", "owner_id"]);
      const jobCreatedIndex = await sqlite.prepare("select name from pragma_index_info('queue_job_records_job_created_idx') order by seqno").all<{ name: string }>();
      assert.deepEqual(jobCreatedIndex.results.map(column => column.name), ["job_key", "created_at", "id"]);
      assert.equal(await sqlite.prepare("select name from sqlite_master where type='table' and name='cms_module_fields'").first(), null);
      assert.equal(await sqlite.prepare("select name from sqlite_master where type='table' and name='cms_module_entries'").first(), null);
      const fixedColumns = await sqlite.prepare("select name from pragma_table_info('cms_modules') where name in ('fixed_schema_json','properties_json') order by name").all<{ name: string }>();
      assert.deepEqual(fixedColumns.results.map((column) => column.name), ["fixed_schema_json", "properties_json"]);
      const paymentTables = await sqlite.prepare("select name from sqlite_master where type='table' and name like 'payment_%' order by name").all<{ name: string }>();
      assert.deepEqual(paymentTables.results.map((row) => row.name), ["payment_charge", "payment_checkout", "payment_operation", "payment_refund", "payment_subscription", "payment_transition", "payment_webhook"]);
      const paymentRetry = await sqlite.prepare("select name from pragma_table_info('payment_operation') where name='retry_until'").first<{ name: string }>();
      assert.equal(paymentRetry?.name, "retry_until");
      const clientAction = await sqlite.prepare("select name from pragma_table_info('payment_checkout') where name='client_action'").first<{ name: string }>();
      assert.equal(clientAction?.name, "client_action");
      const surveyIndex = await sqlite.prepare("select name from sqlite_master where type = 'index' and name = 'survey_sessions_survey_token_idx'").first<{ name: string }>();
      assert.equal(surveyIndex?.name, "survey_sessions_survey_token_idx");
      const staleSurveyIndex = await sqlite.prepare("select name from sqlite_master where type = 'index' and name = 'form_sessions_form_token_idx'").first<{ name: string }>();
      assert.equal(staleSurveyIndex, null);
      const surveySessionSql = await sqlite.prepare("select sql from sqlite_master where type = 'table' and name = 'survey_sessions'").first<{ sql: string }>();
      assert.match(surveySessionSql?.sql ?? "", /survey_sessions_member_fk/);
      assert.match(surveySessionSql?.sql ?? "", /\/\* ascii \*\//);
      assert.match(surveySessionSql?.sql ?? "", /\bsurvey_id\b/);
      assert.match(surveySessionSql?.sql ?? "", /\bsurvey_kind\b/);
      const submissionRemark = await sqlite.prepare("select name from pragma_table_info('survey_sessions') where name = 'remark'").first<{ name: string }>();
      assert.equal(submissionRemark?.name, "remark");
      assert.doesNotMatch(surveySessionSql?.sql ?? "", /form_sessions_/);
      assert.doesNotMatch(surveySessionSql?.sql ?? "", /\bform_id\b/);
      assert.doesNotMatch(surveySessionSql?.sql ?? "", /\bform_kind\b/);
      const staleSiteForms = await sqlite
        .prepare("select name from sqlite_master where type = 'table' and name in ('cms_surveys', 'cms_site_forms')")
        .all<{ name: string }>();
      assert.deepEqual(staleSiteForms.results ?? [], []);
      const library = await sqlite.prepare("select name from sqlite_master where type = 'table' and name = 'chat_library'").first<{ name: string }>();
      assert.equal(library?.name, "chat_library");
      const removedChatTables = await sqlite
        .prepare("select name from sqlite_master where type = 'table' and name in ('chat_corpus', 'chat_cards', 'chat_choices')")
        .all<{ name: string }>();
      assert.deepEqual(removedChatTables.results ?? [], []);
      const submissionMessage = await sqlite.prepare("select name from pragma_table_info('chat_submissions') where name = 'message_id'").first<{ name: string }>();
      assert.equal(submissionMessage?.name, "message_id");
      const pageRemark = await sqlite.prepare("select name from pragma_table_info('cms_pages') where name = 'remark'").first<{ name: string }>();
      assert.equal(pageRemark?.name, "remark");
      const removedSiteTables = await sqlite
        .prepare(
          "select name from sqlite_master where type = 'table' and name in ('cms_sites', 'cms_site_domains', 'cms_site_consent_definitions', 'cms_manifest_templates', 'cms_merchant_templates', 'cms_seo_templates', 'cms_site_document_injections')",
        )
        .all<{ name: string }>();
      assert.deepEqual(removedSiteTables.results ?? [], []);
      assert.equal((await seedDatabase(sqlite, projectRoot)).applied, 0);
      assert.equal((await seedDatabase(sqlite, projectRoot)).applied, 0);
      const doctor = await doctorDatabase(
        sqlite,
        projectRoot,
        applicationDatabaseSchema,
        true,
      );
      assert.equal(doctor.integrity, "ok");
      assert.equal(doctor.tables, applicationDatabaseSchema.length);
      const removed = await sqlite
        .prepare(
          "select name from sqlite_master where type = 'table' and name in ('member_password_resets', 'admin_password_resets')",
        )
        .all<{ name: string }>();
      assert.deepEqual(removed.results ?? [], []);
      const catalogs = await sqlite
        .prepare("select key, visibility from enum_catalogs order by key")
        .all<{ key: string; visibility: string }>();
      assert.deepEqual(catalogs.results ?? [], []);
      const records = await sqlite
        .prepare("select count(*) as total from enum_records")
        .first<{ total: number }>();
      assert.equal(Number(records?.total), 0);
      const seeds = await sqlite
        .prepare("select seed_key from database_seed_records order by seed_key")
        .all<{ seed_key: string }>();
      assert.deepEqual(seeds.results ?? [], []);
      await sqlite
        .prepare(
          "insert into enum_catalogs (key, visibility) values (?, 'public'), (?, 'public'), (?, 'public'), (?, 'public')",
        )
        .bind("locale", "currency", "country-code", "region-code")
        .run();
      await sqlite
        .prepare(
          "insert into enum_records (key, code, label, status, sort_order) values (?, ?, ?, 'active', 10), (?, ?, ?, 'active', 10), (?, ?, ?, 'active', 10), (?, ?, ?, 'active', 10)",
        )
        .bind(
          "locale",
          "en-us",
          "English",
          "currency",
          "usd",
          "US Dollar",
          "country-code",
          "us",
          "United States",
          "region-code",
          "us-ca",
          "California",
        )
        .run();
      await sqlite
        .prepare(
          "insert into database_seed_records (seed_key, checksum, applied_at) values (?, ?, ?)",
        )
        .bind("database/seeds/0000_initial", "legacy-checksum", new Date().toISOString())
        .run();
      assert.equal((await seedDatabase(sqlite, projectRoot)).applied, 0);
      assert.deepEqual(
        (
          await sqlite
            .prepare("select key from enum_catalogs order by key")
            .all<{ key: string }>()
        ).results ?? [],
        [],
      );
      assert.equal(
        Number((await sqlite.prepare("select count(*) as total from enum_records").first<{ total: number }>())?.total),
        0,
      );
      assert.deepEqual(
        (
          await sqlite
            .prepare("select seed_key from database_seed_records order by seed_key")
            .all<{ seed_key: string }>()
        ).results ?? [],
        [],
      );
      const freshColumns = await sqlite.prepare("pragma table_info(enum_catalogs)").all<{ name: string }>();
      assert.equal((freshColumns.results ?? []).some((column) => column.name === "version"), false);
      const moduleKeyIndex = await sqlite
        .prepare("select name from sqlite_master where type = 'index' and name = 'cms_modules_key_idx'")
        .first<{ name: string }>();
      assert.equal(moduleKeyIndex?.name, "cms_modules_key_idx");
      const rollupSql = await sqlite.prepare("select sql from sqlite_master where type = 'table' and name = 'analytics_rollups'").first<{ sql: string }>();
      assert.match(rollupSql?.sql ?? "", /analytics_rollups_dimension_check/);
      assert.match(rollupSql?.sql ?? "", /'entry'/);
      const rollupIndex = await sqlite.prepare("select name from sqlite_master where type = 'index' and name = 'analytics_rollups_identity_idx'").first<{ name: string }>();
      assert.equal(rollupIndex?.name, "analytics_rollups_identity_idx");
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("configures the Workers D1 binding", async () => {
    const config = await readFile(join(projectRoot, "wrangler.jsonc"), "utf8");
    assert.equal(jsoncHasProperty(config, "d1_databases"), true);
    const databases = JSON.parse(stripJsoncComments(config)).env.cloudflare.d1_databases;
    const binding = databases.find((item: { binding: string }) => item.binding === "DB");
    assert.ok(binding);
    assert.match(binding.database_name, /\S/);
    assert.match(binding.database_id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
    assert.equal(jsoncHasProperty(`{ "name": "sitenera" // "d1_databases": []\n}`, "d1_databases"), false);
    assert.equal(
      jsoncHasProperty(`{ "$schema": "https://example.com/schema.json", "d1_databases": [] }`, "d1_databases"),
      true,
    );
    assert.equal(
      jsoncHasProperty(`{ "note": "see \\"d1_databases\\": later" }`, "d1_databases"),
      false,
    );
  });

  it("rolls back a failed migration or seed and keeps the earlier version", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      await writeSqlFixture(join(directory, "database/migrations/0001_notes.ts"), `
        create table notes (id integer primary key, body text not null);
        insert into missing_table (id) values (1);
      `);
      await assert.rejects(() => migrateDatabase(sqlite, directory), /missing_table/);
      assert.deepEqual(await names(sqlite, "notes"), []);
      assert.deepEqual(await versions(sqlite), ["0000"]);
      assert.equal(await sqlite.prepare("select owner_id from database_migration_lock").first(), null);
      await writeSqlFixture(
        join(directory, "database/migrations/0001_notes.ts"),
        "create table notes (id integer primary key, body text not null);\n",
      );
      assert.deepEqual((await migrateDatabase(sqlite, directory)).applied, ["0001"]);
      await writeSqlFixture(join(directory, "database/seeds/0001_notes.ts"), `
        insert into notes (id, body) values (1, 'a');
        insert into notes (id, body) values (1, 'b');
      `);
      await assert.rejects(() => seedDatabase(sqlite, directory), /unique constraint failed/i);
      assert.deepEqual(await names(sqlite, "notes"), ["notes"]);
      const counted = await sqlite.prepare("select count(*) as total from notes").first<{ total: number }>();
      assert.equal(counted?.total, 0);
      const seeded = await sqlite.prepare("select count(*) as total from database_seed_records").all<{ total: number }>();
      assert.deepEqual(seeded.results, [{ total: 0 }]);
    });
  });

  it("rejects out-of-order files, unexpected SQL, and a held lock", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeBookkeeping(directory);
      await writeSqlFixture(
        join(directory, "database/migrations/0002_notes.ts"),
        "create table notes (id integer primary key, body text not null);\n",
      );
      await migrateDatabase(sqlite, directory);
      await writeSqlFixture(
        join(directory, "database/migrations/0001_late.ts"),
        "create table late (id integer primary key);\n",
      );
      await assert.rejects(() => migrateDatabase(sqlite, directory), /Database migration is out of order: 0001/);
      assert.deepEqual(await names(sqlite, "late"), []);
      await sqlite
        .prepare(
          "insert into database_migration_lock (lock_key, owner_id, expires_at, updated_at) values ('schema', 'other', ?, ?)",
        )
        .bind("2099-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z")
        .run();
      await rm(join(directory, "database/migrations/0001_late.ts"));
      await assert.rejects(() => migrateDatabase(sqlite, directory), /Database migration lock is held by another executor/);
      await writeSqlFixture(
        join(directory, "database/seeds/0001_notes.ts"),
        "insert into notes (id, body) values (1, 'locked');\n",
      );
      await assert.rejects(() => seedDatabase(sqlite, directory), /Database migration lock is held by another executor/);
      assert.equal(
        (await sqlite.prepare("select count(*) as total from notes").first<{ total: number }>())?.total,
        0,
      );
      assert.equal(
        (await sqlite.prepare("select owner_id from database_migration_lock").first<{ owner_id: string }>())?.owner_id,
        "other",
      );
      await sqlite
        .prepare("update database_migration_lock set expires_at = ?, updated_at = ?")
        .bind("2000-01-01T00:00:00.000Z", "2000-01-01T00:00:00.000Z")
        .run();
      await assert.rejects(() => migrateDatabase(sqlite, directory), /Database migration lock is held by another executor/);
      await assert.rejects(() => seedDatabase(sqlite, directory), /Database migration lock is held by another executor/);
      await sqlite.prepare("delete from database_migration_lock where lock_key='schema' and owner_id='other'").run();
      assert.deepEqual((await migrateDatabase(sqlite, directory)).applied, []);
      assert.equal(await sqlite.prepare("select owner_id from database_migration_lock").first(), null);
    });
    const unexpected = await mkdtemp(join(tmpdir(), "sitenera-db-unexpected-"));
    try {
      await mkdir(join(unexpected, "database/migrations"), { recursive: true });
      await writeSqlFixture(join(unexpected, "database/migrations/extra.ts"), "select 1;\n");
      await assert.rejects(() => loadMigrations(unexpected), /Unexpected database migration: extra.ts/);
      await rm(join(unexpected, "database/migrations/extra.ts"));
      await mkdir(join(unexpected, "database/migrations/nested"));
      await writeSqlFixture(join(unexpected, "database/migrations/nested/0001_nested.ts"), "select 1;\n");
      await assert.rejects(() => loadMigrations(unexpected), /Unexpected database migration directory: nested/);
      await mkdir(join(unexpected, "database/seeds"), { recursive: true });
      await writeSqlFixture(join(unexpected, "database/seeds/0001_Notes.ts"), "select 1;\n");
      await assert.rejects(() => loadSeeds(unexpected), /Unexpected database seed: 0001_Notes.ts/);
      await rm(join(unexpected, "database/seeds/0001_Notes.ts"));
      await mkdir(join(unexpected, "database/seeds/nested"));
      await writeSqlFixture(join(unexpected, "database/seeds/nested/0002_nested.ts"), "select 1;\n");
      await assert.rejects(() => loadSeeds(unexpected), /Unexpected database seed directory: nested/);
      await rm(join(unexpected, "database/seeds/nested"), { recursive: true });
      await writeSqlFixture(join(unexpected, "database/seeds/0000_initial.ts"), "select 1;\n");
      await writeSqlFixture(join(unexpected, "database/seeds/0000_other.ts"), "select 1;\n");
      await assert.rejects(() => loadSeeds(unexpected), /Duplicate seed version: 0000/);
      await rm(join(unexpected, "database/seeds/0000_other.ts"));
      await rm(join(unexpected, "database/migrations/nested"), { recursive: true });
      await writeSqlFixture(join(unexpected, "database/migrations/0000_initial.ts"), "-- comment only\n");
      await assert.rejects(() => loadMigrations(unexpected), /TypeScript migration has no statements/);
    } finally {
      await rm(unexpected, { recursive: true, force: true });
    }
    const migrations = await loadMigrations(projectRoot);
    assert.equal(migrations[0]?.version, "0000");
    assert.deepEqual(
      (await loadSeeds(projectRoot)).map((seed) => seed.key),
      [],
    );
  });

  it("names each missing bookkeeping table", async () => {
    await withDatabase(async (sqlite, directory) => {
      await mkdir(join(directory, "database/migrations"), { recursive: true });
      await mkdir(join(directory, "database/seeds"), { recursive: true });
      await writeSqlFixture(join(directory, "database/migrations/0000_initial.ts"), `
        create table database_migration_records (
          version text primary key,
          name text not null,
          checksum text not null,
          execution_ms integer not null,
          applied_at text not null
        );
        create table database_migration_lock (
          lock_key text primary key check (lock_key = 'schema'),
          owner_id text not null,
          expires_at text not null,
          updated_at text not null
        );
      `);
      await migrateDatabase(sqlite, directory);
      await writeSqlFixture(join(directory, "database/seeds/0001_notes.ts"), "select 1;\n");
      await assert.rejects(
        () => databaseStatus(sqlite, directory),
        /missing database_seed_records/,
      );
    });
  });

  it("rejects recorded migrations and seeds after their SQL files are removed", async () => {
    await withDatabase(async (sqlite, directory) => {
      await writeProject(directory);
      await migrateDatabase(sqlite, directory);
      await seedDatabase(sqlite, directory);
      await rm(join(directory, "database/migrations/0000_initial.ts"));
      await rm(join(directory, "database/migrations/0001_notes.ts"));
      await rm(join(directory, "database/seeds/0001_notes.ts"));
      await assert.rejects(() => migrateDatabase(sqlite, directory), /unknown migrations: 0000, 0001/);
      await assert.rejects(() => seedDatabase(sqlite, directory), /unknown seeds: database\/seeds\/0001_notes/);
    });
  });

  it("reads a linked SQL file and rejects a linked directory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-db-link-"));
    try {
      await mkdir(join(directory, "database/seeds"), { recursive: true });
      await writeSqlFixture(join(directory, "outside.ts"), "select 1;\n");
      await symlink(join(directory, "outside.ts"), join(directory, "database/seeds/0001_notes.ts"));
      const seeds = await loadSeeds(directory);
      assert.equal(seeds.length, 1);
      assert.deepEqual(seeds[0]?.steps, ["select 1"]);
      await mkdir(join(directory, "nested"));
      await symlink(join(directory, "nested"), join(directory, "database/seeds/linked"));
      await assert.rejects(() => loadSeeds(directory), /Unexpected database seed directory: linked/);
      await rm(join(directory, "database/seeds/0001_notes.ts"));
      await rm(join(directory, "database/seeds/linked"));
      await symlink(join(directory, "missing.ts"), join(directory, "database/seeds/0002_missing.ts"));
      await assert.rejects(() => loadSeeds(directory), /Database file is missing: 0002_missing.ts/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reads env files the same way Node reads them", () => {
    const text = [
      "export DATABASE_URL=postgres://db.example/app",
      "DATABASE_FILE=./data.sqlite # keep",
      'QUOTED="a # b"',
      "HASH=abc#def",
      'ESC="a\\nb"',
      'KEEP="a\\\\n"',
      "SINGLE='a\\nb'",
      'MULTI="line1',
      'line2"',
      "EMPTY=",
      "SPACED = value",
      'TRAIL="value" # comment',
      "# comment",
      "",
    ].join("\n");
    const directory = mkdtempSync(join(tmpdir(), "sitenera-env-"));
    try {
      writeFileSync(join(directory, "env"), text);
      const node = spawnSync(process.execPath, [
        "--env-file",
        join(directory, "env"),
        "-e",
        "console.log(JSON.stringify(process.env))",
      ], { encoding: "utf8" });
      assert.equal(node.status, 0);
      const fromNode = JSON.parse(node.stdout) as Record<string, string>;
      const ours = readEnvFile(text);
      for (const key of [
        "DATABASE_URL",
        "DATABASE_FILE",
        "QUOTED",
        "HASH",
        "ESC",
        "KEEP",
        "SINGLE",
        "MULTI",
        "EMPTY",
        "SPACED",
        "TRAIL",
      ]) {
        assert.equal(ours[key], fromNode[key], key);
      }
      assert.deepEqual(readEnvFile(`\uFEFF${text}`), ours);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

async function checkLockWithoutUniqueConstraint(database: Database) {
  await database.prepare("alter table database_migration_lock rename to original_migration_lock").run();
  await database.prepare(`
    create table database_migration_lock (
      lock_key varchar(16) not null,
      owner_id text not null,
      expires_at text not null,
      updated_at text not null
    )
  `).run();
  await withDatabaseCommandLock(database, async () => {
    const owner = await database.prepare("select owner_id from database_migration_lock").first();
    assert.ok(owner);
    await assert.rejects(withDatabaseCommandLock(database, async () => {
      assert.fail("The second executor must not run");
    }), /migration lock is held by another executor/);
    assert.deepEqual((await database.prepare("select owner_id from database_migration_lock").all()).results, [owner]);
  });
  assert.equal(await database.prepare("select owner_id from database_migration_lock").first(), null);
}

async function writeProject(root: string) {
  await mkdir(join(root, "database/migrations"), { recursive: true });
  await mkdir(join(root, "database/seeds"), { recursive: true });
  await writeSqlFixture(join(root, "database/migrations/0000_initial.ts"), `
    create table database_migration_records (
      version text primary key,
      name text not null,
      checksum text not null,
      execution_ms integer not null,
      applied_at text not null
    );
    create table database_migration_lock (
      lock_key text primary key check (lock_key = 'schema'),
      owner_id text not null,
      expires_at text not null,
      updated_at text not null
    );
    create table database_seed_records (
      seed_key text primary key check (length(seed_key) between 1 and 160 and lower(seed_key) = seed_key),
      checksum text not null check (length(checksum) between 8 and 128),
      applied_at text not null
    );
  `);
  await writeSqlFixture(
    join(root, "database/migrations/0001_notes.ts"),
    "create table notes (id integer primary key, body text not null);\n",
  );
  await writeSqlFixture(
    join(root, "database/seeds/0001_notes.ts"),
    "insert into notes (id, body) values (1, 'it''s;ok');\n",
  );
}

async function writeBookkeeping(root: string) {
  await mkdir(join(root, "database/migrations"), { recursive: true });
  await mkdir(join(root, "database/seeds"), { recursive: true });
  await writeSqlFixture(join(root, "database/migrations/0000_initial.ts"), `
    create table database_migration_records (
      version text primary key,
      name text not null,
      checksum text not null,
      execution_ms integer not null,
      applied_at text not null
    );
    create table database_migration_lock (
      lock_key text primary key check (lock_key = 'schema'),
      owner_id text not null,
      expires_at text not null,
      updated_at text not null
    );
    create table database_seed_records (
      seed_key text primary key check (length(seed_key) between 1 and 160 and lower(seed_key) = seed_key),
      checksum text not null check (length(checksum) between 8 and 128),
      applied_at text not null
    );
  `);
}

async function writeMigrationReplay(directory: string) {
  const root = join(directory, "replay");
  const source = join(projectRoot, "database/migrations");
  const destination = join(root, "database/migrations");
  await mkdir(destination, { recursive: true });
  const files = (await readdir(source)).filter(file => /^\d{4}_[a-z0-9_]+\.ts$/.test(file) && file.slice(0, 4) <= "0006");
  await Promise.all(files.map(file => copyFile(join(source, file), join(destination, file))));
  return root;
}

async function withDatabase(
  run: (sqlite: ReturnType<typeof createSqliteDatabase>, directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-db-command-"));
  const Sqlite = await loadSqliteConstructor();
  const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
  try {
    await run(sqlite, directory);
  } finally {
    sqlite.close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function names(sqlite: ReturnType<typeof createSqliteDatabase>, table: string) {
  const listed = await sqlite
    .prepare("select name from sqlite_master where type = 'table' and name = ?")
    .bind(table)
    .all<{ name: string }>();
  return listed.results.map((row) => row.name);
}

async function noteCount(sqlite: ReturnType<typeof createSqliteDatabase>) {
  return (await sqlite.prepare("select count(*) as total from notes").first<{ total: number }>())?.total;
}

async function versions(database: Database) {
  const listed = await database
    .prepare("select version from database_migration_records order by version")
    .all<{ version: string }>();
  return listed.results.map((row) => row.version);
}

function writeSqlFixture(path: string, sql: string) {
  return writeFile(path, 'import { SchemaCommand } from "@platform/database/schema.ts"; export default [new SchemaCommand(' + JSON.stringify(sql) + ")]");
}
