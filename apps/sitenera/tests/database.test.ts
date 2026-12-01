import { schema as tableSchema } from "@platform/database/schema.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Miniflare } from "miniflare";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { readNamedDatabasePoolMax } from "@platform/database/server.ts";
import { createMysqlDatabase, normalizeMysqlError } from "@platform/database/mysql.ts";
import { createPostgresDatabase, createPostgresDatabaseFromPool } from "@platform/database/postgres.ts";
import { translateSqliteSubsetSqlForMysql } from "@platform/database/mysql-subset-sql.ts";
import { translateSqliteSubsetSqlForPostgres } from "@platform/database/postgres-subset-sql.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { validateTable, validateCatalog } from "@platform/database/definition.ts";
import { orm } from "@platform/database/builder.ts";
import {
  DatabaseConstraintError,
  isDatabaseConstraintError,
} from "@service/common/database/error.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { splitSql } from "@platform/database/split-sql.ts";
import { observeDatabase } from "@service/common/database/observability.ts";

describe("database", () => {
  it("keeps MySQL object key collation on storage columns and their partial unique indexes", () => {
    const storage = applicationDatabaseSchema.filter(table => table.columns.some(column => column.mysqlBinary));
    assert.deepEqual(storage.map(table => table.name), ["storage_objects", "storage_entries", "storage_upload_sessions"]);
    for (const table of storage) {
      const [create] = splitSql(renderSqlSchema([table]));
      const mysql = translateSqliteSubsetSqlForMysql(create!);
      const declaration = "VARCHAR(760) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin";
      assert.ok(mysql.includes(`\n  object_key ${declaration}`));
      assert.ok(mysql.includes(`u0_object_key ${declaration} GENERATED ALWAYS AS`));
    }
  });

  it("reports affected D1 records instead of indexed storage writes for single and batch statements", async () => {
    const mf = new Miniflare({ workers: [{ config: { name: "database-row-count", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
    try {
      const binding = await mf.getD1Database("DB");
      const batchSizes: number[] = [];
      const db = observeDatabase(createWorkersD1Database({
        prepare: binding.prepare.bind(binding),
        batch(statements) {
          batchSizes.push(statements.length);
          return binding.batch(statements);
        },
      }));
      await db.prepare("create table items (id integer primary key, status text not null)").run();
      await db.prepare("create index items_status_idx on items(status)").run();
      assert.equal((await db.prepare("insert into items (id,status) values (1,'old'),(2,'old')").run()).rowsWritten, 2);
      assert.equal((await db.prepare("update items set status='new' where id=1").run()).rowsWritten, 1);
      assert.equal((await db.prepare("update items set status='new' where id=99").run()).rowsWritten, 0);
      const batch = await db.batch([
        db.prepare("update items set status='done' where id=1"),
        db.prepare("update items set status='done' where id=99"),
        db.prepare("update items set status='done' where id in (1,2)"),
      ]);
      assert.deepEqual(batch.map((item) => item.rowsWritten), [1, 0, 2]);

      const scoped = db.batchConcurrentReads!();
      const beforeReads = db.diagnostics().operations;
      assert.deepEqual(await Promise.all([
        scoped.prepare("select status from items where id=?").bind(1).first(),
        scoped.prepare("select id from items order by id").all(),
        scoped.prepare("select id from items where id=99").first(),
      ]), [{ status: "done" }, { results: [{ id: 1 }, { id: 2 }] }, null]);
      assert.deepEqual(batchSizes, [3, 3]);
      assert.equal(db.diagnostics().operations - beforeReads, 3);

      const independent = await Promise.allSettled([
        scoped.prepare("select id from missing_items").all(),
        scoped.prepare("select id from items where id=2").first(),
      ]);
      assert.equal(independent[0]?.status, "rejected");
      assert.deepEqual(independent[1], { status: "fulfilled", value: { id: 2 } });
      assert.deepEqual(batchSizes, [3, 3, 2]);

      const otherScope = db.batchConcurrentReads!();
      assert.deepEqual(await Promise.all([
        scoped.prepare("select id from items where id=1").first(),
        otherScope.prepare("select id from items where id=2").first(),
      ]), [{ id: 1 }, { id: 2 }]);
      assert.deepEqual(batchSizes, [3, 3, 2]);
    } finally { await mf.dispose(); }
  });

  it("uses the shared pool limit when a named database leaves its own blank", () => {
    assert.equal(readNamedDatabasePoolMax({ DATABASE_POOL_MAX: "50" }, "archive"), 50);
    assert.equal(
      readNamedDatabasePoolMax(
        { DATABASE_POOL_MAX: "50", DATABASE_ARCHIVE_POOL_MAX: "" },
        "archive",
      ),
      50,
    );
    assert.equal(
      readNamedDatabasePoolMax(
        { DATABASE_POOL_MAX: "50", DATABASE_ARCHIVE_POOL_MAX: "8" },
        "archive",
      ),
      8,
    );
    assert.equal(readNamedDatabasePoolMax({}, "archive"), 20);
  });

  it("opens sqlite, reports constraint failures, and observes named databases", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-db-"));
    const file = join(directory, "default.sqlite");
    const extra = join(directory, "extra.sqlite");
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: file,
        DATABASE_NAMES: "extra",
        DATABASE_EXTRA_DRIVER: "sqlite",
        DATABASE_EXTRA_FILE: extra,
      },
      deployment: "standalone",
      mode: "test",
    });
    const container = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "container.sqlite") },
      deployment: "container",
      mode: "test",
    });
    try {
      const database = await app.database();
      assert.equal(await app.database(), database);
      assert.deepEqual(database.names, ["extra"]);
      assert.throws(() => database.db("missing"), /Database is not configured: missing/);
      assert.throws(() => database.db("default"), /Unsupported database name/);

      const table = tableSchema.define("items", t => [
        t.integer("id").primary().nullable(),
        t.string("name", 64),
        t.unique(["name"], "items_name_idx"),
      ]);
      const schema = renderSqlSchema([table]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await database.prepare("insert into items (name) values (?)").bind("alpha").run();
      const row = await database.prepare("select name from items").first<{ name: string }>();
      assert.deepEqual(row, { name: "alpha" });
      await assert.rejects(
        () => database.prepare("insert into items (name) values (?)").bind("alpha").run(),
        (error: unknown) => {
          assert.equal(error instanceof DatabaseConstraintError, true);
          assert.equal(isDatabaseConstraintError(error, "unique", "items"), true);
          return true;
        },
      );
      const diagnostics = database.diagnostics?.();
      assert.equal(diagnostics?.connected, false);
      assert.ok((diagnostics?.operations ?? 0) >= 3);
      assert.equal(diagnostics?.failures, 1);

      const named = database.db("extra");
      await named.prepare("create table marks (id integer primary key)").run();
      await named.prepare("insert into marks (id) values (1)").run();
      assert.deepEqual(await named.prepare("select id from marks").first(), { id: 1 });
      assert.equal(database.db("extra"), named);
      assert.ok((named.diagnostics?.().operations ?? 0) >= 2);
      await named.close?.();
      await assert.rejects(() => named.prepare("select id from marks").first(), /not open/);
      const reopened = database.db("extra");
      assert.notEqual(reopened, named);
      assert.deepEqual(await reopened.prepare("select id from marks").first(), { id: 1 });
      await database.close?.();
      assert.throws(() => database.db("extra"), /Database is closed: extra/);

      const containerDatabase = await container.database();
      assert.deepEqual(await containerDatabase.prepare("select 1 as ok").first(), { ok: 1 });
      await containerDatabase.close?.();
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("paginates and writes through a typed table query", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-db-page-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite") },
      deployment: "standalone",
      mode: "test",
    });
    const table = tableSchema.define("items", t => [
      t.integer("id").primary().nullable(),
      t.text("name"),
      t.integer("enabled"),
      t.text("note").nullable(),
    ]);
    try {
      const database = await app.database();
      for (const statement of renderSqlSchema([table]).split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const items = orm(database).table(table);
      await items.insert([
        { name: "beta", enabled: 1, note: null },
        { name: "alpha", enabled: 0, note: null },
        { name: "alpine", enabled: 1, note: "kept" },
      ]).run();
      const sorted = items.orderBy("id");
      const listed = await sorted.paginate(1, 2);
      assert.deepEqual(listed.items.map(item => item.name), ["beta", "alpha"]);
      assert.equal(listed.total, 3);
      assert.equal(listed.pageCount, 2);
      assert.equal(listed.items[0]?.enabled, 1);
      assert.deepEqual((await sorted.paginate(2, 2)).items.map(row => row.name), ["alpine"]);
      assert.deepEqual((await sorted.paginate(3, 2)).items, []);
      assert.equal((await sorted.whereNull("note").first())?.name, "beta");
      const filtered = items.where("enabled", 1).selectRaw("name")
        .orderByRaw("name").whereRaw("note is null or name = ?", "alpine");
      assert.deepEqual(await filtered.get(), [{ name: "alpine" }, { name: "beta" }]);
      const matched = await items.select("name").where("name", "like", "al%").orderBy("id", "desc").paginate();
      assert.deepEqual(matched.items.map(row => row.name), ["alpine", "alpha"]);
      assert.equal(matched.pageSize, 20);
      assert.equal((await items.select("enabled").distinct().paginate()).total, 2);
      await items.where("name", "alpha").update({ name: "gamma" }).run();
      assert.equal((await items.where("name", "gamma").first())?.enabled, 0);
      await items.whereIn("name", ["gamma"]).delete().run();
      assert.equal(await items.where("name", "gamma").first(), null);
      assert.throws(() => items.update({ name: "nope" }).statement(), /requires a condition/);
      assert.throws(() => items.delete().statement(), /requires a condition/);
      assert.throws(() => items.select(), /columns must not be empty/);
      await assert.rejects(() => items.paginate(0), /page must be a positive integer/);
      const counted = await orm({
        prepare: query => database.prepare(query),
        async batch() {
          return [
            { success: true, results: [{ total: "4" }] },
            { success: true, results: [{ id: 1 }] },
          ];
        },
      }).table(table).paginate(1, 1);
      assert.equal(counted.total, 4);
      assert.equal(counted.pageCount, 4);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a missing workers binding, a bad D1 name, and postgres without a URL", async () => {
    const missing = createServiceAppContext({
      environment: {},
      deployment: "workers",
      mode: "test",
    });
    await assert.rejects(() => missing.database(), /DB binding is not configured/);

    const binding = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            return { ok: 1 };
          },
          async all() {
            return { success: true, results: [] };
          },
          async run() {
            return { success: true, meta: { changes: 0 } };
          },
        };
      },
      async batch() {
        return [];
      },
    };
    const named = createServiceAppContext({
      environment: { DB: binding, DB_LOGS: binding },
      deployment: "workers",
      mode: "test",
    });
    const database = await named.database();
    assert.deepEqual(database.names, ["logs"]);
    assert.deepEqual(await database.db("logs").prepare("select 1").first(), { ok: 1 });
    assert.deepEqual(await database.prepare("select 1").first(), { ok: 1 });

    const invalid = createServiceAppContext({
      environment: { DB: binding, DB_bad: binding },
      deployment: "workers",
      mode: "test",
    });
    await assert.rejects(() => invalid.database(), /D1 binding DB_bad must match DB_<NAME>/);

    const postgres = createServiceAppContext({
      environment: { DATABASE_DRIVER: "postgres" },
      deployment: "standalone",
      mode: "test",
    });
    await assert.rejects(
      () => postgres.database(),
      /DATABASE_URL is required when DATABASE_DRIVER=postgres/,
    );
    const mysql = createServiceAppContext({
      environment: { DATABASE_DRIVER: "mysql" },
      deployment: "standalone",
      mode: "test",
    });
    await assert.rejects(
      () => mysql.database(),
      /DATABASE_URL is required when DATABASE_DRIVER=mysql/,
    );
    const duplicate = createServiceAppContext({
      environment: {
        DATABASE_DRIVER: "mysql",
        DATABASE_URL: "mysql://user:pass@localhost:3306/app",
        DATABASE_NAMES: "extra",
        DATABASE_EXTRA_DRIVER: "mysql",
        DATABASE_EXTRA_URL: "mysql://user:pass@localhost/app",
      },
      deployment: "container",
      mode: "test",
    });
    await assert.rejects(() => duplicate.database(), /uses the default database/);
    const directory = await mkdtemp(join(tmpdir(), "sitenera-db-case-"));
    const sameFile = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "Default.sqlite"),
        DATABASE_NAMES: "extra",
        DATABASE_EXTRA_DRIVER: "sqlite",
        DATABASE_EXTRA_FILE: join(directory, "default.sqlite"),
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      if (process.platform === "darwin" || process.platform === "win32") {
        await assert.rejects(() => sameFile.database(), /uses the default database/);
      } else {
        const database = await sameFile.database();
        assert.deepEqual(database.names, ["extra"]);
        await database.close?.();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    const unsupported = createServiceAppContext({
      environment: { DATABASE_DRIVER: "oracle" },
      deployment: "container",
      mode: "test",
    });
    await assert.rejects(() => unsupported.database(), /Unsupported Database driver: oracle/);
  });

  it("aggregates framework tables beside src", () => {
    assert.deepEqual(
      applicationDatabaseSchema.map((table) => table.name),
      [
        "database_migration_records",
        "database_migration_lock",
        "database_seed_records",
        "config_records",
        "enum_catalogs",
        "enum_records",
        "queue_job_definitions",
        "queue_job_records",
        "queue_job_attempts",
        "queue_completion_counts",
        "event_log",
        "event_deliveries",
        "event_delivery_attempts",
        "schedule_definitions",
        "schedule_runs",
        "translation_releases",
        "translation_release_records",
        "translation_publication_locales",
        "translation_effects",
        "translation_work",
        "translation_records",
        "translation_sources",
        "translation_groups",
        "translation_group_locales",
        "translation_source_intents",
        "challenge_slider",
        "challenge_code",
        "challenge_ticket",
        "challenge_code_cooldown",
        "guest_accounts",
        "guest_sessions",
        "admin_accounts",
        "admin_sessions",
        "admin_assistant_tool_calls",
        "admin_assistant_bridge_tickets",
        "admin_agent_revocations",
        "member_accounts",
        "member_sessions",
        "member_identities",
        "cms_seo_audit_runs",
        "cms_seo_audit_pages",
        "cms_seo_audit_metadata",
        "cms_seo_audit_rechecks",
        "cms_route_redirects",
        "cms_files",
        "cms_modules",
        "cms_index_search",
        "cms_index_references",
        "cms_pages",
        "cms_seo_modules",
        "cms_seo_pages",
        "cms_seo_locales",
        "cms_page_locales",
        "cms_seo_locale_work",
        "cms_seo_locale_removals",
        "cms_asset_sources",
        "cms_asset_directories",
        "cms_asset_resource_extensions",
        "cms_asset_directory_resources",
        "cms_themes",
        "cms_theme_templates",
        "cms_list_publications",
        "cms_category_list_orders",
        "survey_collection_definitions",
        "survey_definitions",
        "survey_sessions",
        "survey_answers",
        "survey_answer_options",
        "survey_answer_files",
        "survey_deliveries",
        "survey_publication_pending",
        "analytics_search_days",
        "analytics_serp_samples",
        "analytics_settings",
        "analytics_rollups",
        "chat_preview_sessions",
        "chat_library",
        "chat_conversations",
        "chat_messages",
        "chat_submissions",
        "chat_rollups",
        "comment_threads",
        "comment_items",
        "storage_objects",
        "storage_entries",
        "storage_upload_sessions",
        "storage_upload_parts",
        "ai_agent_usage",
        "email_send_usage",
        "payment_checkout",
        "payment_charge",
        "payment_refund",
        "payment_subscription",
        "payment_operation",
        "payment_transition",
        "payment_webhook",
      ],
    );
    assert.throws(() => validateTable({ name: "items", columns: [] }), /Table requires columns: items/);
    assert.throws(
      () =>
        validateTable({
          name: "items",
          columns: [
            { name: "a", type: "integer", primaryKey: true },
            { name: "b", type: "integer", primaryKey: true },
          ],
        }),
      /Table has more than one primary key: items/,
    );
    assert.throws(
      () =>
        validateTable({
          name: "items",
          columns: [{ name: "id", type: "integer" }],
          indexes: [{ name: "items", columns: ["id"] }],
        }),
      /Invalid or duplicate index: items.items/,
    );
    assert.throws(
      () =>
        validateTable({
          name: "items",
          columns: [{ name: "id", type: "integer" }],
          indexes: [{ name: "shared", columns: ["id"] }],
        }),
      /Index name must start with the table name: items.shared/,
    );
    assert.throws(
      () =>
        validateTable({
          name: "items",
          columns: [{ name: "id", type: "integer" }],
          checks: [{ name: "shared", expression: "id > 0" }],
        }),
      /Constraint name must start with the table name: items.shared/,
    );
    assert.throws(
      () =>
        validateTable({
          name: "items",
          columns: [{ name: "id", type: "integer" }],
          indexes: [{ name: "items_id_uq", columns: ["id"] }],
        }),
      /Index name must end with _idx: items.items_id_uq/,
    );
    assert.throws(
      () =>
        validateTable({
          name: "items",
          columns: [{ name: "id", type: "integer" }],
          checks: [{ name: "items_id_rule", expression: "id > 0" }],
        }),
      /Check name must end with _check: items.items_id_rule/,
    );
    assert.throws(
      () =>
        validateTable({
          name: "items",
          columns: [{ name: "id", type: "integer" }],
          foreignKeys: [
            {
              name: "items_parent",
              columns: ["id"],
              references: { table: "parents", columns: ["id"] },
            },
          ],
        }),
      /Foreign key name must end with _fk: items.items_parent/,
    );
    assert.throws(
      () =>
        validateCatalog([
          validateTable({
            name: "item",
            columns: [{ name: "id", type: "integer" }],
            indexes: [{ name: "item_row_idx", columns: ["id"] }],
          }),
          validateTable({
            name: "item_row",
            columns: [{ name: "id", type: "integer" }],
            indexes: [{ name: "item_row_idx", columns: ["id"] }],
          }),
        ]),
      /Duplicate index: item_row_idx/,
    );
  });

  it("keeps a dropped postgres connection from crashing the process", async () => {
    const { EventEmitter } = await import("node:events");
    let poolListener: ((error: unknown) => void) | undefined;
    let client: InstanceType<typeof EventEmitter> | undefined;
    class FakePool {
      constructor(_config: {
        connectionString: string;
        allowExitOnIdle: boolean;
        max?: number;
      }) {}

      on(event: "error", listener: (error: unknown) => void) {
        poolListener = listener;
      }

      async connect() {
        const connected = new EventEmitter() as InstanceType<typeof EventEmitter> & {
          query(sql: string, values?: readonly unknown[]): Promise<{
            rows: Record<string, unknown>[];
            rowCount: number | null;
            command: string;
          }>;
          release(discard?: unknown): void;
        };
        connected.query = async () => {
          connected.emit("error", new Error("Connection terminated unexpectedly"));
          return { rows: [{ ok: 1 }], rowCount: 1, command: "SELECT" };
        };
        connected.release = () => {};
        client = connected;
        return connected;
      }

      async end() {}
    }

    const logged: string[] = [];
    const original = console.error;
    console.error = (message?: unknown) => {
      logged.push(String(message));
    };
    try {
      const database = createPostgresDatabase("postgres://localhost/app", FakePool);
      const row = await database.prepare("select 1 as ok").first<{ ok: number }>();
      assert.equal(row?.ok, 1);
      assert.equal(client?.listenerCount("error"), 0);
      poolListener?.(new Error("Connection terminated unexpectedly"));
      await database.close?.();
    } finally {
      console.error = original;
    }
    assert.equal(logged.length, 1);
    assert.match((logged[0] ?? "").replace(/\x1b\[[0-9;]*m/g, ""), /\[database \/ postgres\] Connection terminated unexpectedly/);
    assert.match(logged[0] ?? "", /Connection terminated unexpectedly/);
  });

  it("installs postgres subset functions once for a reused pooled connection", async () => {
    const queries: string[] = [];
    const client = {
      async query(sql: string) {
        queries.push(sql);
        return { rows: [{ ok: 1 }], rowCount: 1, command: "SELECT" };
      },
      release() {},
      on() {},
      removeListener() {},
    };
    class FakePool {
      constructor(_config: {
        connectionString: string;
        allowExitOnIdle: boolean;
        max?: number;
      }) {}

      on() {}

      async connect() {
        return client;
      }

      async end() {}
    }

    const database = createPostgresDatabase("postgres://localhost/app", FakePool);
    try {
      assert.equal((await database.prepare("select 1 as ok").first<{ ok: number }>())?.ok, 1);
      assert.equal((await database.prepare("select 2 as ok").first<{ ok: number }>())?.ok, 1);
    } finally {
      await database.close?.();
    }
    const installs = queries.filter((sql) => sql.includes("create or replace function"));
    assert.equal(installs.length, 1);
    assert.match(installs[0], /sqlite_substr/);
    assert.match(installs[0], /sqlite_json_cmp/);
  });

  it("reports a MySQL connection reset by phase and discards a connection after rollback fails", async (t) => {
    const lines: string[] = [];
    t.mock.method(console, "warn", (line: string) => lines.push(line));
    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    let failAcquire = true;
    let transactions = 0;
    let discarded = 0;
    let released = 0;
    let rollbacks = 0;
    const database = createMysqlDatabase("mysql://root@localhost/app", () => ({
      async getConnection() {
        if (failAcquire) {
          failAcquire = false;
          throw reset;
        }
        return {
          async query(sql) {
            return sql.startsWith("select") ? [[{ ok: 1 }], []] : [{ affectedRows: 1 }, []];
          },
          async beginTransaction() { transactions += 1; },
          async commit() { throw reset; },
          async rollback() {
            rollbacks += 1;
            throw new Error("rollback unavailable");
          },
          destroy() { discarded += 1; },
          release() { released += 1; },
        };
      },
      async end() {},
    }));
    try {
      await assert.rejects(database.prepare("select 1").first(), (error) => error === reset);
      await assert.rejects(database.batch([database.prepare("update items set value=?").bind("do-not-log")]), (error) => error === reset);
      assert.equal(transactions, 1);
      assert.equal(rollbacks, 1);
      assert.equal(discarded, 1);
      assert.equal(released, 0);
      assert.match(lines.join("\n"), /\[database \/ mysql-connection-error\].*phase=pool-acquire.*code=ECONNRESET/);
      assert.match(lines.join("\n"), /\[database \/ mysql-connection-error\].*phase=commit.*code=ECONNRESET/);
      assert.match(lines.join("\n"), /\[database \/ mysql-rollback-failed\]/);
      assert.doesNotMatch(lines.join("\n"), /do-not-log|update items|mysql:\/\//);
      assert.deepEqual(await database.prepare("select 1").first(), { ok: 1 });
      assert.equal(released, 1);
    } finally {
      await database.close();
    }
  });

  it("closes a postgres or mysql pool once", async () => {
    let postgresEnds = 0;
    const postgres = createPostgresDatabaseFromPool({
      async connect() {
        throw new Error("unused");
      },
      async end() {
        postgresEnds += 1;
        if (postgresEnds > 1) throw new Error("Called end on pool more than once");
      },
    });
    await postgres.close?.();
    await postgres.close?.();
    assert.equal(postgresEnds, 1);

    let mysqlEnds = 0;
    const mysql = createMysqlDatabase("mysql://root@127.0.0.1/app", () => ({
      async getConnection() {
        throw new Error("unused");
      },
      async end() {
        mysqlEnds += 1;
        if (mysqlEnds > 1) throw new Error("Called end on pool more than once");
      },
    }));
    await mysql.close?.();
    await mysql.close?.();
    assert.equal(mysqlEnds, 1);

    let held = 1;
    const connection = {
      stream: {
        ref() {
          held += 1;
        },
        unref() {
          held -= 1;
        },
      },
    };
    const listeners = new Map<string, ((value: typeof connection) => void)[]>();
    createMysqlDatabase("mysql://root@127.0.0.1/app", () => ({
      on(event: string, listener: (value: typeof connection) => void) {
        const current = listeners.get(event) ?? [];
        current.push(listener);
        listeners.set(event, current);
      },
      async getConnection() {
        throw new Error("unused");
      },
      async end() {},
    }));
    for (const event of ["connection", "acquire"]) {
      for (const listener of listeners.get(event) ?? []) listener(connection);
    }
    assert.equal(held, 1);
    for (const listener of listeners.get("release") ?? []) listener(connection);
    assert.equal(held, 0);
  });

  it("translates the sqlite subset used by postgres", () => {
    assert.match(translateSqliteSubsetSqlForPostgres("select substr(name, -2)"), /sqlite_substr/);
    assert.equal(
      translateSqliteSubsetSqlForPostgres("select key from translation_records where key = ? collate binary"),
      'select key from translation_records where key = $1 collate "C"',
    );
    assert.equal(
      translateSqliteSubsetSqlForPostgres("create table translation_records (key text not null collate binary)"),
      'create table translation_records(key text not null collate "C")',
    );
    assert.equal(
      translateSqliteSubsetSqlForPostgres("select id, name from items where name like ? order by id desc limit ? offset ?"),
      "select id, name from items where name like $1 order by id desc nulls last limit $2 offset $3",
    );
    assert.equal(
      translateSqliteSubsetSqlForPostgres(
        "insert into items (name) select ? from (select 1) as guard where changes() > 0",
      ),
      "insert into items(name) select $1 from(select 1) as guard where (current_setting('sqlite.changes', true)::integer) > 0",
    );
    assert.equal(
      translateSqliteSubsetSqlForPostgres(
        "insert into admin_accounts (id) select ? from (select 1) as guard where not exists (select 1 from (select id from admin_accounts) as existing)",
      ),
      "insert into admin_accounts(id) select $1 from(select 1) as guard where not exists(select 1 from(select id from admin_accounts) as existing)",
    );
  });

  it("enforces a partial unique index through a generated column", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-db-partial-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite") },
      deployment: "standalone",
      mode: "test",
    });
    const table = tableSchema.define("marks", t => [
      t.string("id", 36).primary(),
      t.string("name", 64),
      t.text("deleted_at").nullable(),
      t.unique(["name"], "marks_name_active_idx", "deleted_at is null"),
    ]);
    const nullable = tableSchema.define("tokens", t => [
      t.string("id", 36).primary(),
      t.string("token", 64).nullable(),
      t.unique(["token"], "tokens_token_idx", "token is not null"),
    ]);
    try {
      assert.doesNotMatch(renderSqlSchema([nullable]), /GENERATED/);
      assert.match(renderSqlSchema([nullable]), /CREATE UNIQUE INDEX tokens_token_idx ON tokens \(token\);/);
      const translated = translateSqliteSubsetSqlForMysql(
        renderSqlSchema([table]).split(";").map((part) => part.trim()).filter(Boolean)[0] ?? "",
      );
      assert.match(translated, /case when deleted_at is null then name else null end/);
      assert.doesNotMatch(translated, /concat\(null then/);
      const database = await app.database();
      for (const statement of renderSqlSchema([table]).split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await database.prepare("insert into marks (id, name, deleted_at) values ('1', 'a', null)").run();
      await database.prepare("insert into marks (id, name, deleted_at) values ('2', 'a', 'gone')").run();
      await database.prepare("insert into marks (id, name, deleted_at) values ('3', 'a', 'gone')").run();
      await assert.rejects(
        () => database.prepare("insert into marks (id, name, deleted_at) values ('4', 'a', null)").run(),
        (error: unknown) => isDatabaseConstraintError(error, "unique", "marks"),
      );
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("translates the sqlite subset used by mysql", () => {
    assert.equal(
      translateSqliteSubsetSqlForMysql("CREATE UNIQUE INDEX IF NOT EXISTS items_name_idx ON items (name)"),
      "CREATE UNIQUE INDEX items_name_idx ON items (name)",
    );
    assert.equal(translateSqliteSubsetSqlForMysql("select a || ' ' || b from items"), "select concat(a, ' ', b) from items");
    assert.match(translateSqliteSubsetSqlForMysql("select json_extract(doc, '$.name')"), /json_unquote/);
    assert.match(translateSqliteSubsetSqlForMysql("select value from json_each(?)"), /json_table/);
    assert.equal(
      translateSqliteSubsetSqlForMysql("insert or ignore into items (name) values (?)"),
      "insert ignore into items (name) values (?)",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql(
        "insert into storage_upload_parts (session_id,part_number,etag,size,created_at,updated_at) values (?,?,?,?,?,?) on conflict(session_id,part_number) do update set etag=excluded.etag,size=excluded.size,updated_at=excluded.updated_at",
      ),
      "insert into storage_upload_parts (session_id,part_number,etag,size,created_at,updated_at) values (?,?,?,?,?,?) on duplicate key update etag=values(etag),size=values(size),updated_at=values(updated_at)",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql("insert into items (name) values (?) on conflict(name) do nothing"),
      "insert ignore into items (name) values (?)",
    );
    assert.equal(translateSqliteSubsetSqlForMysql("select substr(name, -2), instr(name, 'a')"), "select substr(name, -2), instr(name, 'a')");
    assert.equal(
      translateSqliteSubsetSqlForMysql("insert into items (name) select ? from (select 1) as guard where changes() > 0"),
      "insert into items (name) select ? from (select 1) as guard where row_count() > 0",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql(
        "insert into admin_accounts (id) select ? from (select 1) as guard where not exists (select 1 from (select id from admin_accounts) as existing)",
      ),
      "insert into admin_accounts (id) select ? from (select 1) as guard where not exists (select 1 from (select id from admin_accounts) as existing)",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql("select key from translation_records where key = ? collate binary and note = 'collate binary'"),
      "select `key` from translation_records where `key` = ? collate utf8mb4_bin and note = 'collate binary'",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql(`select "match", key from items where note='match key'`),
      "select `match`, `key` from items where note='match key'",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql("CREATE TABLE items (\n  id VARCHAR(36) /* ascii */ COLLATE BINARY PRIMARY KEY,\n  description TEXT NOT NULL DEFAULT ''\n)"),
      "CREATE TABLE items (\n  id VARCHAR(36) CHARSET ascii collate ascii_bin PRIMARY KEY,\n  description LONGTEXT NOT NULL DEFAULT ('')\n)",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql("select case when 1 then a else b end || c from items"),
      "select concat(case when 1 then a else b end, c) from items",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql(
        "select case when deleted_at is null then a || ':' || b else null end from items",
      ),
      "select case when deleted_at is null then concat(a, ':', b) else null end from items",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql("create table items (queue_key VARCHAR(512) /* ascii */ NOT NULL)"),
      "create table items (queue_key VARCHAR(512) CHARSET ascii NOT NULL)",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql("CREATE INDEX items_name_idx ON items (name) WHERE deleted_at is null"),
      "CREATE INDEX items_name_idx ON items (name)",
    );
    assert.equal(
      translateSqliteSubsetSqlForMysql(
        "DROP INDEX IF EXISTS queue_job_records_dispatch_idx /* table queue_job_records */",
      ),
      "alter table queue_job_records drop index queue_job_records_dispatch_idx",
    );
    assert.throws(
      () => translateSqliteSubsetSqlForMysql("CREATE UNIQUE INDEX items_name_idx ON items (name) WHERE deleted_at is null"),
      /partial unique index/,
    );
    assert.throws(() => translateSqliteSubsetSqlForMysql("pragma foreign_keys = on"), /PRAGMA/);
    assert.throws(() => translateSqliteSubsetSqlForMysql("select rowid from items"), /rowid/);
    const duplicate = Object.assign(new Error("Duplicate entry 'a' for key 'items.name'"), {
      code: "ER_DUP_ENTRY",
      sqlMessage: "Duplicate entry 'a' for key 'items.name'",
    });
    assert.equal(isDatabaseConstraintError(normalizeMysqlError(duplicate), "unique", "items"), true);
  });

  it("keeps an injected database from opening a driver", async () => {
    const database = {
      prepare() {
        throw new Error("unused");
      },
      async batch() {
        return [];
      },
    };
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: "/tmp/should-not-open.sqlite" },
      deployment: "standalone",
      mode: "test",
      database,
    });
    const opened = await app.database();
    assert.equal(opened, database);
    assert.deepEqual(opened.names, []);
    assert.throws(() => opened.db("extra"), /Database is not configured: extra/);
    await opened.close?.();
  });

  it("keeps the database open when a one-shot stop handler runs first", async () => {
    const { code, signal, stdout } = await runProcess(`
      import { retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      process.once("SIGTERM", () => {
        console.log("host");
        setImmediate(() => process.stdout.write("alive\\n", () => process.exit(0)));
      });
      retainProcessDatabase({
        async close() {
          console.log("closed");
        },
      });
      setInterval(() => {}, 1000);
      process.kill(process.pid, "SIGTERM");
    `);
    assert.equal(stdout.trim(), "host\nalive");
    assert.equal(code, 0);
    assert.equal(signal, null);
  });

  it("keeps the database open when another stop handler owns the signal", async () => {
    const { code, stdout } = await runProcess(`
      import { retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      process.on("SIGTERM", () => {
        setImmediate(() => process.stdout.write("still-open\\n", () => process.exit(0)));
      });
      retainProcessDatabase({
        async close() {
          console.log("closed");
        },
      });
      setInterval(() => {}, 1000);
      process.kill(process.pid, "SIGTERM");
    `);
    assert.equal(stdout.trim(), "still-open");
    assert.equal(code, 0);
  });

  it("stops the background loop before closing the database", async () => {
    const { code, stdout, stderr } = await runProcess(`
      import { closeDatabasesForProcessStop, retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      const order = [];
      retainProcessDatabase({
        async close() {
          order.push("database");
        },
      });
      retainProcessDatabase({
        async close() {
          await new Promise((resolve) => setTimeout(resolve, 20));
          order.push("worker");
        },
      });
      await closeDatabasesForProcessStop();
      console.log(order.join(","));
    `);
    assert.equal(stderr, "");
    assert.equal(stdout.trim(), "worker,database");
    assert.equal(code, 0);
  });

  it("drains resources registered in both Node bundles on one stop signal", async () => {
    const { code, signal, stdout } = await runProcess(`
      import { pathToFileURL } from "node:url";
      import { resolve } from "node:path";
      import { retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      const serverBundle = pathToFileURL(resolve("packages/platform/database/process-lifetime.ts"));
      serverBundle.search = "server-bundle";
      const other = await import(serverBundle.href);
      retainProcessDatabase({ close() { console.log("worker"); } }, { beforeDatabases: true });
      other.retainProcessDatabase({ close() { console.log("server"); } });
      console.log("handlers=" + process.listenerCount("SIGTERM"));
      setInterval(() => {}, 1000);
      process.kill(process.pid, "SIGTERM");
      setTimeout(() => process.exit(1), 2000);
    `);
    assert.equal(stdout.trim(), "handlers=1\nworker\nserver");
    assert.equal(code, null);
    assert.equal(signal, "SIGTERM");
  });

  it("keeps draining after a repeated signal and closes databases registered during cleanup", async () => {
    const { code, signal, stdout } = await runProcess(`
      import { retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      import { claimStandaloneMemoryQueue, openQueue } from "@platform/queue/index.ts";
      claimStandaloneMemoryQueue();
      retainProcessDatabase({ async close() {
        process.kill(process.pid, "SIGTERM");
        await new Promise(resolve => setTimeout(resolve, 30));
        try {
          await openQueue("standalone", { NODE_ENV: "production" }, []);
          throw new Error("Opened a memory queue while stopping");
        } catch (error) {
          if (error.message !== "Memory Queue runtime is closed") throw error;
        }
        console.log("queue rejected");
        retainProcessDatabase({ close() { console.log("late database"); } });
      } });
      setInterval(() => {}, 1000);
      process.kill(process.pid, "SIGTERM");
    `);
    assert.equal(stdout.trim(), "queue rejected\nlate database");
    assert.equal(code, null);
    assert.equal(signal, "SIGTERM");
  });

  it("drains workers before databases opened after startup or during shutdown", async () => {
    const { code, stdout, stderr } = await runProcess(`
      import { closeDatabasesForProcessStop, retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      const order = [];
      retainProcessDatabase({
        async close() {
          await Promise.resolve();
          retainProcessDatabase({ close() { order.push("during-drain"); } });
          order.push("worker");
        },
      }, { beforeDatabases: true });
      retainProcessDatabase({ close() { order.push("after-start"); } });
      await closeDatabasesForProcessStop();
      console.log(order.join(","));
    `);
    assert.equal(stderr, "");
    assert.equal(stdout.trim(), "worker,during-drain,after-start");
    assert.equal(code, 0);
  });

  it("closes one shared database once when the process stops", async () => {
    const { code, stdout, stderr } = await runProcess(`
      import { closeDatabasesForProcessStop, retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      let ends = 0;
      const database = {
        async close() {
          ends += 1;
          if (ends > 1) throw new Error("closed twice");
        },
      };
      retainProcessDatabase(database);
      retainProcessDatabase(database);
      await closeDatabasesForProcessStop();
      console.log(ends);
    `);
    assert.equal(stderr, "");
    assert.equal(stdout.trim(), "1");
    assert.equal(code, 0);
  });

  it("waits for an explicit database close already in progress", async () => {
    const { code, stdout, stderr } = await runProcess(`
      import { closeDatabasesForProcessStop, retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      const database = { async close() { await pending; console.log("closed"); } };
      retainProcessDatabase(database);
      const first = database.close();
      const second = database.close();
      if (first !== second) throw new Error("A second close did not wait for the same promise");
      const stopping = closeDatabasesForProcessStop().then(() => console.log("stopped"));
      setTimeout(release, 10);
      await Promise.all([first, stopping]);
    `);
    assert.equal(stderr, "");
    assert.equal(stdout.trim(), "closed\nstopped");
    assert.equal(code, 0);
  });

  it("stops the process after databases close when it owns the signal", async () => {
    const { code, signal, stdout } = await runProcess(`
      import { retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      retainProcessDatabase({
        async close() {
          console.log("closed");
        },
      });
      setInterval(() => {}, 1000);
      process.kill(process.pid, "SIGTERM");
    `);
    assert.equal(stdout.trim(), "closed");
    assert.equal(code, null);
    assert.equal(signal, "SIGTERM");
  });

  it("reports a shutdown failure and still closes the remaining resources", async () => {
    const { signal, stdout, stderr } = await runProcess(`
      import { retainProcessDatabase } from "@platform/database/process-lifetime.ts";
      retainProcessDatabase({ close() { console.log("closed"); } });
      retainProcessDatabase({ close() { throw new Error("fixture close failed"); } });
      setInterval(() => {}, 1000);
      process.kill(process.pid, "SIGTERM");
    `);
    assert.equal(stdout.trim(), "closed");
    assert.match(stderr, /\[database \/ process-stop\] SIGTERM fixture close failed/);
    assert.equal(signal, "SIGTERM");
  });

  it("closes standalone databases on process stop and leaves workers open", async () => {
    const { code, stderr } = await runProcess(`
      import { mkdtemp, rm } from "node:fs/promises";
      import { tmpdir } from "node:os";
      import { join } from "node:path";
      import { closeDatabasesForProcessStop } from "@platform/database/process-lifetime.ts";
      import { createServiceAppContext } from "@sitenera/service/scope.ts";

      const directory = await mkdtemp(join(tmpdir(), "sitenera-db-stop-"));
      try {
        const app = createServiceAppContext({
          environment: { DATABASE_FILE: join(directory, "default.sqlite") },
          deployment: "standalone",
          mode: "test",
        });
        const database = await app.database();
        await database.prepare("create table marks (id integer primary key)").run();
        await closeDatabasesForProcessStop();
        await database.prepare("select id from marks").first().then(
          () => {
            throw new Error("standalone database stayed open");
          },
          (error) => {
            if (!/not open/.test(String(error))) throw error;
          },
        );

        const binding = {
          prepare() {
            return {
              bind() {
                return this;
              },
              async first() {
                return { ok: 1 };
              },
              async all() {
                return { success: true, results: [] };
              },
              async run() {
                return { success: true, meta: { changes: 0 } };
              },
            };
          },
          async batch() {
            return [];
          },
        };
        const workers = createServiceAppContext({
          environment: { DB: binding },
          deployment: "workers",
          mode: "test",
        });
        const d1 = await workers.database();
        await closeDatabasesForProcessStop();
        if ((await d1.prepare("select 1").first())?.ok !== 1) {
          throw new Error("workers database was closed");
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    `, 10_000);
    assert.equal(stderr, "");
    assert.equal(code, 0);
  });
});

function runProcess(source: string, timeoutMs = 2_000) {
  const startupTimeoutMs = 15_000;
  const child = spawn(
    process.execPath,
    ["--import", "./apps/sitenera/tests/register-alias.mjs", "--input-type=module", "--eval", `
      process.send("ready");
      process.disconnect();
      ${source}
    `],
    { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe", "ipc"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>(
    (resolve, reject) => {
      let timedOut: string | undefined;
      const deadline = (phase: string, limitMs: number) => setTimeout(() => {
        timedOut = `${phase} timed out after ${limitMs} ms`;
        child.kill("SIGKILL");
      }, limitMs);
      let timeout = deadline("Child startup", startupTimeoutMs);
      child.once("message", () => {
        clearTimeout(timeout);
        timeout = deadline("Database process scenario", timeoutMs);
      });
      child.once("error", error => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("close", (code, signal) => {
        clearTimeout(timeout);
        if (timedOut) {
          reject(new Error(`${timedOut}\nstdout: ${stdout}\nstderr: ${stderr}`));
          return;
        }
        resolve({ code, signal, stdout, stderr });
      });
    },
  );
}
