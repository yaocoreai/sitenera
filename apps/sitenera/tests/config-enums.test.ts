import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createPostgresDatabaseFromPool } from "@platform/database/postgres.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { appMiddlewares, appScopeMiddlewares } from "@service/app/middlewares.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { issueAccess, openSession } from "@service/common/auth/issue.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { adminRealm } from "@service/features/admin/realm.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { DatabaseConstraintError } from "@platform/database/error.ts";
import { commitConfigPlans } from "@service/features/cms/site/document.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { EnumConflictError, EnumValidationError, createEnumsService } from "@service/common/enum/service.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

const application = defineServiceApplication({ modules: appRouteModules });
const adminApplication = defineServiceApplication({
  modules: appRouteModules,
  middleware: appMiddlewares,
  scopes: appScopeMiddlewares,
});
const rootKey = "0123456789abcdef0123456789abcdef";

describe("config and enums", () => {
  it("uses native PostgreSQL queries for single and batched config misses", async () => {
    const queries: { sql: string; values?: readonly unknown[] }[] = [];
    const database = createPostgresDatabaseFromPool({
      async connect() {
        return {
          async query(sql, values) {
            queries.push({ sql, values });
            return { rows: [], rowCount: 0, command: "SELECT" };
          },
          release() {},
        };
      },
      async end() {},
    });
    const config = createConfigService({
      database,
      cache: {
        async get() { return null; },
        async getMany(keys) { return keys.map(() => null); },
        async put() {},
        async delete() {},
        async list() { return []; },
      },
    });

    assert.equal(await config.get("cms.site.fields"), undefined);
    assert.deepEqual(await config.getMany(["cms.site.consent", "cms.site.seo"]), [undefined, undefined]);
    assert.deepEqual(queries.map(query => query.values), [["cms.site.fields"], ["cms.site.consent", "cms.site.seo"]]);
    for (const query of queries) assert.match(query.sql, /^select\b.*\bfrom\s+"?config_records"?\s+where\b/i);
  });

  it("stores config in the database and serves direct reads from cache", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    let queries = 0;
    const database = trackDatabase(sqlite, () => {
      queries += 1;
    });
    const config = createConfigService({ cache, database });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      assert.equal(await config.get("site.theme"), undefined);
      await assert.rejects(
        () => config.set("site.theme", { value: undefined }),
        /Invalid config value/,
      );
      await assert.rejects(() => config.set("site/theme", { value: { name: "datas" } }), /Invalid config key/);

      assert.equal((await config.set("site.theme", { value: { name: "datas" } })).version, 1);
      const afterWrite = queries;
      assert.deepEqual((await config.get("site.theme"))?.value, { name: "datas" });
      assert.equal(queries, afterWrite);
      const cached = await cache.get("config:record:site.theme");
      assert.equal(JSON.parse(cached ?? "").record.value.name, "datas");

      assert.equal((await config.set("site.theme", { value: { name: "service" } })).version, 2);
      assert.deepEqual((await config.get("site.theme"))?.value, { name: "service" });
      const listed = await config.list({ page: 1, pageSize: 20 });
      assert.equal(listed.total, 1);
      assert.equal(listed.pageCount, 1);
      assert.equal(listed.items[0]?.visibility, "private");
      assert.equal(await config.getPublic("site.theme"), undefined);

      assert.equal(
        (await config.set("site.theme", { value: { name: "public" }, visibility: "public" })).visibility,
        "public",
      );
      assert.deepEqual((await config.getPublic("site.theme"))?.value, { name: "public" });
      const publicCached = await cache.get("config:public:site.theme");
      assert.equal(JSON.parse(publicCached ?? "").record.visibility, "public");
      assert.equal(
        (await config.set("site.theme", { value: { name: "still-public" } })).visibility,
        "public",
      );
      assert.equal((await config.list({ key: "missing", page: 1, pageSize: 20 })).total, 0);

      assert.equal(
        (await config.set("site.theme", { value: { name: "hidden" }, visibility: "private" })).visibility,
        "private",
      );
      assert.equal(JSON.parse((await cache.get("config:public:site.theme")) ?? "").record, null);
      assert.equal(await config.getPublic("site.theme"), undefined);

      assert.equal(await config.delete("site.theme"), true);
      assert.equal(await config.get("site.theme"), undefined);
      assert.equal(JSON.parse((await cache.get("config:record:site.theme")) ?? "").record, null);
      const restored = await config.set("site.theme", { value: { name: "again" } });
      assert.equal(restored.version, 7);
      assert.equal(restored.visibility, "private");
      await assert.rejects(() => config.prepareSet("site.theme", { value: "conflict" }, "admin", 0), /Config version is stale/);
      await config.delete("site.theme");
      const createDeleted = await config.prepareSet("site.theme", { value: "restored" }, "admin", 0);
      await createDeleted.complete(await sqlite.batch(createDeleted.statements));
      assert.equal((await config.get("site.theme"))?.value, "restored");
      const firstCreate = await config.prepareSet("payment.driver.concurrent", { value: { apiKey: "first" } }, "admin", 0);
      const competingCreate = await config.prepareSet("payment.driver.concurrent", { value: { apiKey: "second" } }, "admin", 0);
      await firstCreate.complete(await sqlite.batch(firstCreate.statements));
      await assert.rejects(async () => competingCreate.complete(await sqlite.batch(competingCreate.statements)));
      assert.deepEqual((await config.get("payment.driver.concurrent"))?.value, { apiKey: "first" });
      const forcedPrivate = await config.set("payment.driver.stripe", { value: { apiKey: "test-key" }, visibility: "public" });
      assert.equal(forcedPrivate.visibility, "private");
      assert.equal(await config.getPublic("payment.driver.stripe"), undefined);
      const privatePlan = await config.prepareSet("payment.driver.stripe", { value: { apiKey: "updated-key" }, visibility: "public" }, "admin", forcedPrivate.version);
      const planned = await privatePlan.complete(await sqlite.batch(privatePlan.statements));
      assert.equal(planned.visibility, "private");
      await sqlite.prepare("update config_records set visibility='public' where key=?").bind("payment.driver.stripe").run();
      assert.equal(await config.getPublic("payment.driver.stripe"), undefined);
      const resetPrivate = await config.set("payment.driver.stripe", { value: { apiKey: "new-key" } });
      assert.equal(resetPrivate.visibility, "private");
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reads several config records in order and queries only the cache misses", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-many-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    let queries = 0;
    const database = trackDatabase(sqlite, () => { queries += 1; });
    const config = createConfigService({ cache, database });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await config.set("site.theme", { value: { name: "datas" } });
      await config.set("site.name", { value: "sitenera", visibility: "public" });
      queries = 0;
      const cached = await config.getMany(["site.name", "missing", "site.theme", "site.name"]);
      assert.equal(cached[0]?.value, "sitenera");
      assert.equal(cached[1], undefined);
      assert.deepEqual(cached[2]?.value, { name: "datas" });
      assert.equal(cached[3]?.value, "sitenera");
      assert.equal(queries, 1);
      queries = 0;
      assert.deepEqual(await config.getMany([]), []);
      assert.equal(queries, 0);
      const visible = await config.getManyPublic(["site.name", "site.theme", "payment.driver.stripe", "missing.public"]);
      assert.equal(visible[0]?.value, "sitenera");
      assert.equal(visible[1], undefined);
      assert.equal(visible[2], undefined);
      assert.equal(visible[3], undefined);
      assert.equal(queries, 1);
      queries = 0;
      assert.equal((await config.getManyPublic(["payment.driver.stripe"]))[0], undefined);
      assert.equal((await config.getManyPublic(["site.theme"]))[0], undefined);
      assert.equal(queries, 0);
      await config.delete("site.name");
      queries = 0;
      assert.equal((await config.getMany(["site.name", "site.theme"]))[0], undefined);
      assert.deepEqual((await config.getMany(["site.name", "site.theme"]))[1]?.value, { name: "datas" });
      assert.equal(queries, 0);
      await assert.rejects(() => config.getMany(["bad/key"]), /Invalid config key/);
      const cold = createConfigService({ cache: await openCache({ CACHE_DIR: join(directory, "cold") }), database });
      const keys = Array.from({ length: 81 }, (_, index) => `batch.key.${index}`);
      const now = "2026-01-01T00:00:00.000Z";
      for (const [index, key] of keys.entries()) {
        await sqlite.prepare(
          "insert into config_records (id, key, value_raw, encoding, visibility, version, created_at, updated_at) values (?, ?, ?, 'json-row', 'private', 1, ?, ?)",
        ).bind(`id-${index}`, key, JSON.stringify(index), now, now).run();
      }
      queries = 0;
      const loaded = await cold.getMany(keys);
      assert.deepEqual(loaded.map((record) => record?.value), keys.map((_, index) => index));
      assert.equal(queries, 2);
      queries = 0;
      assert.deepEqual((await cold.getMany(keys)).map((record) => record?.value), keys.map((_, index) => index));
      assert.equal(queries, 0);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("stores enum catalogs in the database and refreshes the cached catalog on update", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-enums-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    let queries = 0;
    const database = trackDatabase(sqlite, () => {
      queries += 1;
    });
    const enums = createEnumsService({ cache, database });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await sqlite.prepare("insert into enum_catalogs (key) values (?)").bind("locale").run();
      await sqlite.prepare("insert into enum_catalogs (key) values (?)").bind("currency").run();
      await sqlite
        .prepare("insert into enum_records (key, code, label, status, sort_order) values (?, ?, ?, ?, ?)")
        .bind("locale", "zh-cn", "\u7b80\u4f53\u4e2d\u6587", "active", 2)
        .run();
      await sqlite
        .prepare("insert into enum_records (key, code, label, status, sort_order) values (?, ?, ?, ?, ?)")
        .bind("locale", "en", "English", "active", 1)
        .run();
      await sqlite
        .prepare("insert into enum_records (key, code, label, status, sort_order) values (?, ?, ?, ?, ?)")
        .bind("locale", "disabled", "Disabled", "inactive", 0)
        .run();
      await sqlite
        .prepare(
          "insert into enum_records (key, code, label, status, sort_order, parent_key, parent_code) values (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("locale", "en-us", "English (US)", "active", 3, "locale", "en")
        .run();

      assert.deepEqual(await enums.listCatalogs(1, 20, { key: "local" }), {
        items: [{ key: "locale", visibility: "private", revision: 1, updatedAt: null }],
        total: 1,
        page: 1,
        pageSize: 20,
        pageCount: 1,
      });
      assert.deepEqual(await enums.getCatalog("locale"), {
        key: "locale",
        visibility: "private",
        revision: 1,
        updatedAt: null,
      });
      assert.equal(await enums.getCatalog("missing"), undefined);
      assert.equal((await enums.listCatalogs(1, 20, { key: "%" })).total, 0);
      assert.equal((await enums.listCatalogs(1, 20, { key: "_" })).total, 0);
      assert.deepEqual((await enums.list("locale", undefined, true))?.items, [
        { key: "locale", code: "en", label: "English", hasChildren: true },
        { key: "locale", code: "zh-cn", label: "\u7b80\u4f53\u4e2d\u6587" },
      ]);
      assert.equal(await enums.listPublic("locale", undefined, true), undefined);
      assert.deepEqual((await enums.list("locale", { key: "locale", code: "en" }))?.items, [
        { key: "locale", code: "en-us", label: "English (US)", parent: { key: "locale", code: "en" } },
      ]);
      assert.deepEqual(
        (await enums.list("locale"))?.items.map(({ code }) => code),
        ["en", "zh-cn", "en-us"],
      );
      const afterLoad = queries;
      assert.equal((await enums.list("locale"))?.items[0]?.label, "English");
      assert.equal(queries, afterLoad);
      await sqlite.prepare("update enum_records set label = ? where key = ? and code = ?").bind("English updated", "locale", "en").run();
      assert.equal((await enums.list("locale"))?.items[0]?.label, "English");
      await cache.put("enums:catalog:locale", JSON.stringify({ key: "locale" }));
      assert.equal((await enums.list("locale", undefined, true))?.items[0]?.code, "en");
      assert.equal((await cache.get("enums:catalog:locale"))?.includes("\"items\""), true);
      await cache.put("enums:catalog:missing", JSON.stringify("broken"));
      assert.equal(await enums.list("missing"), undefined);
      assert.equal(await cache.get("enums:catalog:missing"), null);

      const updated = await enums.setCatalog({ key: "locale", expectedRevision: 1 });
      assert.equal(updated.revision, 2);
      assert.equal((await enums.list("locale"))?.items[0]?.label, "English updated");
      assert.equal((await cache.get("enums:catalog:locale"))?.includes("English updated"), true);
      await assert.rejects(
        () => enums.setCatalog({ key: "locale", expectedRevision: 1 }),
        (error: unknown) => error instanceof EnumConflictError,
      );
      await assert.rejects(
        () => enums.setCatalog({ key: "Locale" }),
        (error: unknown) => error instanceof EnumValidationError,
      );
      const published = await enums.setCatalog({ key: "locale", visibility: "public", expectedRevision: 2 });
      assert.equal(published.visibility, "public");
      assert.equal((await enums.listPublic("locale", undefined, true))?.items[0]?.code, "en");
      assert.equal(await enums.list("missing"), undefined);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a newer config or enum write when a slower read finishes later", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-race-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const configReads = holdFirst(sqlite);
    const enumReads = holdBatch(sqlite);
    const config = createConfigService({ cache, database: configReads.database });
    const enums = createEnumsService({ cache, database: enumReads.database });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await config.set("site.theme", { value: { name: "old" } });
      await cache.delete("config:record:site.theme");
      configReads.arm();
      const reading = config.get("site.theme");
      await configReads.opened;
      await config.set("site.theme", { value: { name: "new" } });
      configReads.release();
      assert.deepEqual((await reading)?.value, { name: "old" });
      assert.deepEqual((await config.get("site.theme"))?.value, { name: "new" });

      await cache.delete("config:record:site.theme");
      await cache.delete("config:public:site.theme");
      configReads.arm();
      const readingDeleted = config.get("site.theme");
      await configReads.opened;
      assert.equal(await config.delete("site.theme"), true);
      configReads.release();
      assert.deepEqual((await readingDeleted)?.value, { name: "new" });
      assert.equal(await config.get("site.theme"), undefined);

      await sqlite.prepare("insert into enum_catalogs (key) values (?)").bind("locale").run();
      await sqlite
        .prepare("insert into enum_records (key, code, label, sort_order) values (?, ?, ?, ?)")
        .bind("locale", "en", "English", 1)
        .run();
      enumReads.arm();
      const listing = enums.list("locale");
      await enumReads.opened;
      await sqlite.prepare("update enum_records set label = ? where key = ? and code = ?").bind("Updated", "locale", "en").run();
      await enums.setCatalog({ key: "locale" });
      enumReads.release();
      assert.equal((await listing)?.items[0]?.label, "English");
      assert.equal((await enums.list("locale"))?.items[0]?.label, "Updated");
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a newer config write that lands after the version check reads the cache", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-check-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const store = new Map<string, string>();
    let recordGets = 0;
    let releaseCheck: () => void = () => undefined;
    const checkGate = new Promise<void>((resolve) => {
      releaseCheck = resolve;
    });
    let markCheck: () => void = () => undefined;
    const checkStarted = new Promise<void>((resolve) => {
      markCheck = resolve;
    });
    const cache = {
      async get(key: string) {
        const snapshot = store.get(key) ?? null;
        if (key === "config:record:site.theme") {
          recordGets += 1;
          if (recordGets === 2) {
            markCheck();
            await checkGate;
          }
        }
        return snapshot;
      },
      async put(key: string, value: string) {
        store.set(key, value);
      },
      async delete(key: string) {
        store.delete(key);
      },
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
      async list() {
        return [...store.keys()].sort();
      },
    };
    const config = createConfigService({ cache, database: sqlite });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await config.set("site.theme", { value: { name: "old" } });
      store.delete("config:record:site.theme");
      store.delete("config:public:site.theme");
      const reading = config.get("site.theme");
      await checkStarted;
      const writing = config.set("site.theme", { value: { name: "new" } });
      releaseCheck();
      assert.deepEqual((await reading)?.value, { name: "old" });
      await writing;
      assert.deepEqual((await config.get("site.theme"))?.value, { name: "new" });
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("opens config and enums from the app", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-app-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const executable = database as typeof database & { execute?(sql: string): void };
      if (typeof executable.execute !== "function") throw new Error("database execute is missing");
      executable.execute(renderSqlSchema(applicationDatabaseSchema));
      const config = await app.config();
      assert.equal(await app.config(), config);
      const record = await config.set("site.name", { value: "sitenera", visibility: "public" });
      assert.equal(record.version, 1);
      assert.deepEqual((await config.getPublic("site.name"))?.value, "sitenera");
      const enums = await app.enum();
      const catalog = await enums.setCatalog({ key: "locale", visibility: "public" });
      assert.equal(catalog.revision, 1);
      assert.equal((await enums.listPublic("locale"))?.items.length, 0);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("serves only public config and enum catalogs from unauthenticated GET routes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-route-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const executable = database as typeof database & { execute?(sql: string): void };
      if (typeof executable.execute !== "function") throw new Error("database execute is missing");
      executable.execute(renderSqlSchema(applicationDatabaseSchema));
      const runtime = await openServiceRuntime(application, app);
      const gateway = createServiceGateway(runtime);
      const config = await app.config();
      await config.set("site.theme", { value: { name: "hidden" } });
      await assert.rejects(
        () => runtime.call("GET public.config.get", { query: { key: "site.theme" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "config_not_found",
      );
      await config.set("site.theme", { value: { name: "public" }, visibility: "public" });
      const configResult = await runtime.call("GET public.config.get", { query: { key: "site.theme" } });
      assert.equal(configResult.result.type, "json");
      if (configResult.result.type === "json") {
        const data = configResult.result.data as { key: string; value: unknown; visibility: string };
        assert.equal(data.key, "site.theme");
        assert.deepEqual(data.value, { name: "public" });
        assert.equal(data.visibility, "public");
      }
      await config.set("email.account", {
        value: { host: "smtp.example.com", password: "secret" },
        visibility: "public",
      });
      await config.set("ai.provider.openai", { value: { apiKey: "sk-test" }, visibility: "public" });
      await assert.rejects(
        () => runtime.call("GET public.config.get", { query: { key: "email.account" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "config_not_found",
      );
      await assert.rejects(
        () => runtime.call("GET public.config.get", { query: { key: "ai.provider.openai" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "config_not_found",
      );
      await assert.rejects(
        () => runtime.call("GET public.config.get", { query: { key: "site/theme" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      const httpConfig = await gateway(new Request("http://service.example/public/config/get?key=site.theme"));
      assert.equal(httpConfig.status, 200);
      assert.deepEqual((await httpConfig.json()).data.value, { name: "public" });
      const missingAction = await gateway(new Request("http://service.example/public/config?key=site.theme"));
      assert.equal(missingAction.status, 404);
      assert.equal((await missingAction.json()).error.code, "route_not_found");

      await database
        .prepare("insert into enum_catalogs (key) values (?)")
        .bind("locale")
        .run();
      await database
        .prepare("insert into enum_records (key, code, label, status, sort_order) values (?, ?, ?, ?, ?)")
        .bind("locale", "en", "English", "active", 1)
        .run();
      await database
        .prepare(
          "insert into enum_records (key, code, label, status, sort_order, parent_key, parent_code) values (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind("locale", "en-us", "English (US)", "active", 2, "locale", "en")
        .run();
      await assert.rejects(
        () => runtime.call("GET public.enum.get", { query: { key: "locale" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "enum_not_found",
      );
      await (await app.enum()).setCatalog({ key: "locale", visibility: "public" });
      const httpEnum = await gateway(
        new Request("http://service.example/public/enum/get?key=locale&rootsOnly=true"),
      );
      assert.equal(httpEnum.status, 200);
      assert.deepEqual(
        ((await httpEnum.json()).data.items as readonly { code: string }[]).map((item) => item.code),
        ["en"],
      );
      const roots = await runtime.call("GET public.enum.get", { query: { key: "locale", rootsOnly: "true" } });
      assert.equal(roots.result.type, "json");
      if (roots.result.type === "json") {
        const data = roots.result.data as { visibility: string; items: readonly { code: string }[] };
        assert.equal(data.visibility, "public");
        assert.deepEqual(data.items.map((item) => item.code), ["en"]);
      }
      const children = await runtime.call("GET public.enum.get", {
        query: { key: "locale", parentKey: "locale", parentCode: "en" },
      });
      assert.equal(children.result.type, "json");
      if (children.result.type === "json") {
        const data = children.result.data as { items: readonly { code: string }[] };
        assert.deepEqual(data.items.map((item) => item.code), ["en-us"]);
      }
      await assert.rejects(
        () => runtime.call("GET public.enum.get", { query: { key: "locale", parentKey: "locale" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("requires an admin session to manage cache, config, and enums", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-admin-config-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
        APP_KEY: rootKey,
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      for (const statement of renderSqlSchema(applicationDatabaseSchema)
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = await openServiceRuntime(adminApplication, app);
      const gateway = createServiceGateway(runtime);
      await assert.rejects(
        () => runtime.call("GET admin.config.list"),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      await assert.rejects(
        () => runtime.call("GET admin.config.overview"),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      await assert.rejects(
        () => runtime.call("GET admin.cache.list"),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      await assert.rejects(
        () => runtime.call("GET admin.enum.overview"),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      const accountId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database
        .prepare(
          "insert into admin_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, null, ?, ?, 'active', null, ?, ?)",
        )
        .bind(accountId, "admin", "Admin", await (await app.crypto()).hashPassword("admin-password"), now, now)
        .run();
      const opened = await openSession(await app.auth(), adminRealm, database, {
        accountId,
        token: `rt-${crypto.randomUUID()}`,
        client: {
          deviceId: "device-admin",
          deviceName: null,
          clientType: "web",
          ipAddress: null,
          userAgent: null,
        },
      });
      const access = await issueAccess(await app.auth(), adminRealm, database, opened.sessionId);
      assert.ok(access);
      const headers = { authorization: `Bearer ${access.accessToken}` };

      const created = await runtime.call("PATCH admin.config.update", {
        headers,
        body: { key: "site.theme", value: { name: "datas" }, visibility: "private" },
      });
      assert.equal(created.result.type, "json");
      if (created.result.type === "json") {
        const data = created.result.data as { key: string; version: number; visibility: string };
        assert.equal(data.key, "site.theme");
        assert.equal(data.version, 1);
        assert.equal(data.visibility, "private");
      }
      const createdOverview = await runtime.call("GET admin.config.overview", { headers });
      assert.equal(createdOverview.result.type, "json");
      if (createdOverview.result.type === "json") {
        assert.deepEqual(createdOverview.result.data, { records: 1, private: 1, public: 0 });
      }
      const listed = await gateway(new Request("http://service.example/_/admin/config/list?page=1&pageSize=20", { headers }));
      assert.equal(listed.status, 200);
      assert.equal((await listed.json()).data.total, 1);
      const read = await runtime.call("GET admin.config.read", { headers, query: { key: "site.theme" } });
      assert.equal(read.result.type, "json");
      if (read.result.type === "json") {
        assert.deepEqual((read.result.data as { value: unknown }).value, { name: "datas" });
      }
      await assert.rejects(
        () => runtime.call("GET admin.config.read", { headers, query: { key: "site/theme" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      await assert.rejects(
        () => runtime.call("GET admin.config.list", { headers, query: { key: "bad key" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      const secret = await runtime.call("PATCH admin.config.update", {
        headers,
        body: { key: "email.account", value: { password: "secret" }, visibility: "public" },
      });
      assert.equal(secret.result.type, "json");
      if (secret.result.type === "json") {
        assert.equal((secret.result.data as { visibility: string }).visibility, "private");
      }
      await assert.rejects(
        () => runtime.call("GET public.config.get", { query: { key: "email.account" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "config_not_found",
      );
      const agent = await runtime.call("PATCH admin.config.update", {
        headers,
        body: { key: "translation.settings.agent", value: { agentKey: "writer", public: false }, visibility: "private" },
      });
      assert.equal(agent.result.type, "json");
      if (agent.result.type === "json") assert.equal((agent.result.data as { key: string }).key, "translation.settings.agent");
      const configOverview = await runtime.call("GET admin.config.overview", { headers });
      assert.equal(configOverview.result.type, "json");
      if (configOverview.result.type === "json") {
        assert.deepEqual(configOverview.result.data, { records: 3, private: 3, public: 0 });
      }
      const removed = await runtime.call("DELETE admin.config.delete", { headers, body: { key: "site.theme" } });
      assert.equal(removed.result.type, "json");
      if (removed.result.type === "json") assert.equal((removed.result.data as { deleted: boolean }).deleted, true);
      const configAfterDelete = await runtime.call("GET admin.config.overview", { headers });
      assert.equal(configAfterDelete.result.type, "json");
      if (configAfterDelete.result.type === "json") {
        assert.deepEqual(configAfterDelete.result.data, { records: 2, private: 2, public: 0 });
      }

      await (await app.config()).set("payment.driver.fake", { visibility: "private", value: { accountId: "private-account", token: "private-token" } });
      const paymentRead = await runtime.call("GET admin.config.read", { headers, query: { key: "payment.driver.fake" } });
      assert.equal(JSON.stringify(paymentRead.result).includes("private-account"), false);
      assert.equal(JSON.stringify(paymentRead.result).includes("private-token"), false);
      const paymentList = await runtime.call("GET admin.config.list", { headers, query: { key: "payment.driver.fake" } });
      assert.equal(JSON.stringify(paymentList.result).includes("private-token"), false);
      await assert.rejects(() => runtime.call("PATCH admin.config.update", { headers, body: { key: "payment.driver.fake", value: { token: "changed" } } }), /Use payment driver settings/);
      await assert.rejects(() => runtime.call("DELETE admin.config.delete", { headers, body: { key: "payment.driver.fake" } }), /Use payment driver settings/);
      await assert.rejects(() => runtime.call("GET public.config.get", { query: { key: "payment.driver.fake" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404);

      await (await app.enum()).setCatalog({ key: "locale", visibility: "private", actor: "admin" });
      await database
        .prepare("insert into enum_records (key, code, label, status, sort_order) values (?, ?, ?, ?, ?)")
        .bind("locale", "en", "English", "active", 1)
        .run();
      await database
        .prepare("insert into enum_records (key, code, label, status, sort_order) values (?, ?, ?, ?, ?)")
        .bind("locale", "zz", "Unused", "inactive", 2)
        .run();
      await (await app.cache()).delete("enums:catalog:locale");
      const catalogs = await runtime.call("GET admin.enum.list", { headers, query: { key: "local", page: "1", pageSize: "20" } });
      assert.equal(catalogs.result.type, "json");
      if (catalogs.result.type === "json") {
        const data = catalogs.result.data as { total: number; items: readonly { key: string; revision: number }[] };
        assert.equal(data.total, 1);
        assert.equal(data.items[0]?.key, "locale");
      }
      const readCatalog = await runtime.call("GET admin.enum.read", { headers, query: { key: "locale" } });
      assert.equal(readCatalog.result.type, "json");
      if (readCatalog.result.type === "json") {
        const data = readCatalog.result.data as { key: string; revision: number };
        assert.equal(data.key, "locale");
        assert.equal(data.revision, 1);
        assert.equal(Object.hasOwn(data, "items"), false);
      }
      const items = await runtime.call("GET admin.enum.items", { headers, query: { key: "locale", rootsOnly: "true" } });
      assert.equal(items.result.type, "json");
      if (items.result.type === "json") {
        assert.deepEqual((items.result.data as { items: readonly { code: string }[] }).items.map((item) => item.code), ["en"]);
      }
      const published = await runtime.call("PATCH admin.enum.update", {
        headers,
        body: { key: "locale", visibility: "public", expectedRevision: 1 },
      });
      assert.equal(published.result.type, "json");
      if (published.result.type === "json") {
        assert.equal((published.result.data as { visibility: string; revision: number }).visibility, "public");
        assert.equal((published.result.data as { revision: number }).revision, 2);
      }
      await assert.rejects(
        () => runtime.call("PATCH admin.enum.update", {
          headers,
          body: { key: "missing-catalog", visibility: "public", expectedRevision: 1 },
        }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 409 && error.code === "enum_conflict",
      );
      const currency = await runtime.call("PATCH admin.enum.update", {
        headers,
        body: { key: "currency", visibility: "private" },
      });
      assert.equal(currency.result.type, "json");
      if (currency.result.type === "json") {
        assert.equal((currency.result.data as { key: string; revision: number }).key, "currency");
        assert.equal((currency.result.data as { revision: number }).revision, 1);
      }
      const enumOverview = await runtime.call("GET admin.enum.overview", { headers });
      assert.equal(enumOverview.result.type, "json");
      if (enumOverview.result.type === "json") {
        assert.deepEqual(enumOverview.result.data, {
          catalogs: 2,
          private: 1,
          public: 1,
          items: 2,
          active: 1,
          inactive: 1,
        });
      }

      await (await app.cache()).put("config:record:site.theme", "cached");
      const cachePage = await runtime.call("GET admin.cache.list", {
        headers,
        query: { key: "config:record:site.theme", page: "1", pageSize: "20" },
      });
      assert.equal(cachePage.result.type, "json");
      if (cachePage.result.type === "json") {
        const data = cachePage.result.data as { total: number; items: readonly { key: string }[] };
        assert.equal(data.total, 1);
        assert.deepEqual(data.items, [{ key: "config:record:site.theme" }]);
      }
      const emptyCachePage = await runtime.call("GET admin.cache.list", {
        headers,
        query: { key: "no-such-cache-key", page: "1", pageSize: "20" },
      });
      assert.equal(emptyCachePage.result.type, "json");
      if (emptyCachePage.result.type === "json") {
        assert.equal((emptyCachePage.result.data as { total: number }).total, 0);
      }
      const cached = await runtime.call("GET admin.cache.read", { headers, query: { key: "config:record:site.theme" } });
      assert.equal(cached.result.type, "json");
      if (cached.result.type === "json") assert.equal((cached.result.data as { value: string }).value, "cached");
      const deletedCache = await runtime.call("DELETE admin.cache.delete", {
        headers,
        body: { key: "config:record:site.theme" },
      });
      assert.equal(deletedCache.result.type, "json");
      const missingCache = await runtime.call("DELETE admin.cache.delete", {
        headers,
        body: { key: "missing-cache-key" },
      });
      assert.equal(missingCache.result.type, "json");
      if (missingCache.result.type === "json") assert.equal((missingCache.result.data as { deleted: boolean }).deleted, true);
      await assert.rejects(
        () => runtime.call("GET admin.cache.read", { headers, query: { key: "config:record:site.theme" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "cache_not_found",
      );
      await (await app.cache()).put("alpha", "1");
      await (await app.cache()).put("beta", "2");
      await assert.rejects(
        () => runtime.call("DELETE admin.cache.delete-batch", { headers, body: { keys: [] } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      const deletedMany = await runtime.call("DELETE admin.cache.delete-batch", {
        headers,
        body: { keys: ["beta", "alpha"] },
      });
      assert.equal(deletedMany.result.type, "json");
      if (deletedMany.result.type === "json") {
        assert.equal((deletedMany.result.data as { deleted: number }).deleted, 2);
      }
      await assert.rejects(
        () => runtime.call("GET admin.cache.read", { headers, query: { key: "alpha" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "cache_not_found",
      );
      await (await app.cache()).put("gamma", "3");
      const cleared = await runtime.call("DELETE admin.cache.clear", { headers, body: {} });
      assert.equal(cleared.result.type, "json");
      if (cleared.result.type === "json") {
        assert.ok((cleared.result.data as { removed: number }).removed >= 1);
      }
      assert.equal(await (await app.cache()).get("gamma"), null);
      assert.deepEqual(await (await app.cache()).list(), []);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("lists file cache keys and skips records that do not store a key", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-list-"));
    const cache = await openCache({ CACHE_DIR: directory });
    try {
      await cache.put("beta", "2");
      await cache.put("alpha", "1", { expirationTtl: 60 });
      assert.deepEqual(await cache.list(), ["alpha", "beta"]);
      await writeCacheFile(directory, "legacy", { value: "old" });
      await writeCacheFile(directory, "expired", { key: "expired", value: "x", expiresAt: 1 });
      await writeCacheFile(directory, "renamed", { key: "other", value: "x" });
      assert.deepEqual(await cache.list(), ["alpha", "beta"]);
      await symlink(directory, join(directory, "aa"));
      await assert.rejects(() => cache.list(), /Cache directory entry is a link: aa/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("discovers permanent keys and refreshes an indexed key when its TTL changes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-ttl-"));
    const cache = await openCache({ CACHE_DIR: directory });
    try {
      const digest = createHash("sha256").update("item").digest("hex");
      const indexPath = join(directory, digest.slice(0, 2), "keys.json");
      await cache.put("item", "first");
      await assert.rejects(readFile(indexPath), { code: "ENOENT" });
      assert.deepEqual(await cache.list(), ["item"]);
      await cache.put("item", "temporary", { expirationTtl: 60 });
      const indexed = JSON.parse(await readFile(indexPath, "utf8"));
      assert.ok(indexed[`${digest}.json`].expiresAt > Date.now());
      await cache.put("item", "permanent");
      assert.deepEqual(JSON.parse(await readFile(indexPath, "utf8"))[`${digest}.json`], { key: "item" });
      assert.equal(await cache.get("item"), "permanent");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("lists file cache keys from the shard index without rereading records", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cache-index-"));
    const cache = await openCache({ CACHE_DIR: directory });
    try {
      await cache.put("kept", "1");
      assert.deepEqual(await cache.list(), ["kept"]);
      const digest = createHash("sha256").update("kept").digest("hex");
      const recordPath = join(directory, digest.slice(0, 2), `${digest}.json`);
      await writeFile(recordPath, "{");
      assert.deepEqual(await cache.list(), ["kept"]);
      assert.equal(await readFile(recordPath, "utf8"), "{");
      await cache.delete("kept");
      assert.deepEqual(await cache.list(), []);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rolls back every config key in one batch when one version is stale", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-batch-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const config = createConfigService({ cache, database: sqlite });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await config.set("cms.site", { value: { n: 1 }, visibility: "private" });
      await config.set("cms.site.seo.body", { value: { n: 1 }, visibility: "private" });
      await commitConfigPlans(sqlite, [
        await config.prepareSet("cms.site", { value: { n: 2 }, visibility: "private" }),
        await config.prepareSet("cms.site.seo.body", { value: { n: 2 }, visibility: "private" }),
      ]);
      const sitePlan = await config.prepareSet("cms.site", { value: { n: 3 }, visibility: "private" });
      await sqlite.prepare("update config_records set version = version + 1 where key = ?").bind("cms.site").run();
      const bodyPlan = await config.prepareSet("cms.site.seo.body", { value: { n: 3 }, visibility: "private" });
      await assert.rejects(() => commitConfigPlans(sqlite, [sitePlan, bodyPlan]), /CMS config revision conflict/);
      const site = await sqlite.prepare("select value_raw, version, visibility from config_records where key = ?").bind("cms.site").first<{ value_raw: string; version: number; visibility: string }>();
      const body = await sqlite.prepare("select value_raw, version, visibility from config_records where key = ?").bind("cms.site.seo.body").first<{ value_raw: string; version: number; visibility: string }>();
      assert.equal(site?.value_raw, JSON.stringify({ n: 2 }));
      assert.equal(Number(site?.version), 3);
      assert.equal(site?.visibility, "private");
      assert.equal(body?.value_raw, JSON.stringify({ n: 2 }));
      assert.equal(Number(body?.version), 2);
      assert.equal(body?.visibility, "private");
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rolls back a paired config write when the deleted body version changed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-delete-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const config = createConfigService({ cache, database: sqlite });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      await config.set("cms.site", { value: { n: 1 }, visibility: "private" });
      const body = await config.set("cms.site.seo.body", { value: { n: 1 }, visibility: "private" });
      const sitePlan = await config.prepareSet("cms.site", { value: { n: 2 }, visibility: "private" });
      await sqlite.prepare("update config_records set version = version + 1 where key = ?").bind("cms.site.seo.body").run();
      const bodyPlan = await config.prepareDelete("cms.site.seo.body", "admin", body.version);
      await assert.rejects(() => commitConfigPlans(sqlite, [sitePlan, bodyPlan]), /CMS config revision conflict/);
      const site = await sqlite.prepare("select value_raw, version, deleted_at from config_records where key = ?").bind("cms.site").first<{ value_raw: string; version: number; deleted_at: string | null }>();
      const kept = await sqlite.prepare("select value_raw, version, deleted_at from config_records where key = ?").bind("cms.site.seo.body").first<{ value_raw: string; version: number; deleted_at: string | null }>();
      assert.equal(site?.value_raw, JSON.stringify({ n: 1 }));
      assert.equal(Number(site?.version), 1);
      assert.equal(site?.deleted_at, null);
      assert.equal(kept?.value_raw, JSON.stringify({ n: 1 }));
      assert.equal(Number(kept?.version), body.version + 1);
      assert.equal(kept?.deleted_at, null);
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a newer config document when a stale snapshot passes its own version", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-config-snapshot-"));
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const config = createConfigService({ cache, database: sqlite });
    try {
      sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
      const read = await config.set("cms.site", { value: { seos: [] }, visibility: "private" });
      await config.set("cms.site", { value: { seos: ["kept"] }, visibility: "private" });
      const plan = await config.prepareSet("cms.site", { value: { seos: [] }, visibility: "private" }, "admin", read.version);
      await assert.rejects(() => commitConfigPlans(sqlite, [plan]), /CMS config revision conflict/);
      assert.deepEqual((await config.get("cms.site"))?.value, { seos: ["kept"] });
    } finally {
      sqlite.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

async function writeCacheFile(directory: string, key: string, record: unknown) {
  const digest = createHash("sha256").update(key).digest("hex");
  const shard = join(directory, digest.slice(0, 2));
  await mkdir(shard, { recursive: true });
  await writeFile(join(shard, `${digest}.json`), JSON.stringify(record));
}

function trackDatabase(database: Database & { close(): void }, count: () => void): Database {
  return {
    prepare(query) {
      count();
      return database.prepare(query);
    },
    batch(statements) {
      count();
      return database.batch(statements);
    },
  };
}

function holdFirst(database: Database) {
  let trap: Promise<void> | undefined;
  let release = () => {};
  let opened = () => {};
  const gate = {
    opened: Promise.resolve(),
    database: {
      prepare(query: string) {
        const statement = database.prepare(query);
        return {
          ...statement,
          bind(...values: unknown[]) {
            const bound = statement.bind(...values);
            const read = bound.first.bind(bound);
            bound.first = async <T>() => {
              const row = await read<T>();
              const waiting = trap;
              if (waiting) {
                trap = undefined;
                opened();
                await waiting;
              }
              return row;
            };
            return bound;
          },
        };
      },
      batch(statements: readonly DatabaseStatement[]) {
        return database.batch(statements);
      },
    } satisfies Database,
    arm() {
      gate.opened = new Promise((resolve) => {
        opened = resolve;
      });
      trap = new Promise((resolve) => {
        release = resolve;
      });
    },
    release() {
      release();
    },
  };
  return gate;
}

function holdBatch(database: Database) {
  let trap: Promise<void> | undefined;
  let release = () => {};
  let opened = () => {};
  const gate = {
    opened: Promise.resolve(),
    database: {
      prepare(query: string) {
        return database.prepare(query);
      },
      async batch(statements: readonly DatabaseStatement[]) {
        const results = await database.batch(statements);
        const waiting = trap;
        if (waiting && statements.length === 2) {
          trap = undefined;
          opened();
          await waiting;
        }
        return results;
      },
    } satisfies Database,
    arm() {
      gate.opened = new Promise((resolve) => {
        opened = resolve;
      });
      trap = new Promise((resolve) => {
        release = resolve;
      });
    },
    release() {
      release();
    },
  };
  return gate;
}
