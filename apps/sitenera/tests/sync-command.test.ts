import { schema as tableSchema } from "@platform/database/schema.ts";
import { testDouble } from "./test-double.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { Miniflare } from "miniflare";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { createRemoteDatabaseInstance } from "@platform/database/remote.ts";
import { handleServiceRequest } from "@sitenera/service/gateway.ts";
import { resolveServiceAppContext } from "@sitenera/service/scope.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createS3Storage } from "@platform/storage/s3.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { migrationTables } from "@service/common/database/tables.ts";
import type { ObjectStorage, StorageObject } from "@service/common/storage/contracts.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import {
  assertDistinctResources,
  assertObjectSizes,
  buildTablePlan,
  confirmAccepted,
  copyTableNames,
  defaultSyncMode,
  directionLabels,
  endpointMenu,
  filesToCopy,
  identityKeys,
  localDatabaseCopyModes,
  keysetBind,
  keysetComparison,
  missingCopyParents,
  optionsFromAnswer,
  shouldFlushBatch,
  syncWarnings,
  orderRowsForDelete,
  orderRowsForInsert,
  parseSyncArgs,
  SYNC_USAGE,
  parseTableSelection,
  syncDirection,
  syncObjectByteLimit,
} from "../scripts/sync/plan.ts";
import { cloudflareProxyOptions, maintenanceEnvironment } from "../scripts/maintenance/environment.ts";
import { maintenanceEndpointMenu } from "../scripts/maintenance/plan.ts";
import {
  assertCloudflareSyncBindings,
  assertCloudflareSyncConfig,
  closeOpenedStorage,
  formatSummary,
  identitiesFor,
  listStorageObjects,
  releaseOnFailure,
  targetStreamsLargeObjects,
  readRows,
  replaceFiles,
  withCleanup,
  syncDatabaseContents,
  syncEnvironment,
} from "../scripts/sync/run.ts";

const projectRoot = resolve(import.meta.dirname, "../../..");
const opsKey = "k".repeat(32);

describe("sync plan", () => {
  it("names the four directions and confirms pushes more strictly", () => {
    assert.equal(syncDirection("remote:cloudflare", "local:standalone"), "pull");
    assert.equal(syncDirection("local:standalone", "remote:container"), "push");
    assert.equal(syncDirection("local:standalone", "local:cloudflare"), "local");
    assert.equal(syncDirection("remote:standalone", "remote:container"), "remote");
    assert.equal(defaultSyncMode("remote:cloudflare"), "incremental");
    assert.equal(defaultSyncMode("local:standalone"), "full");
    assert.equal(directionLabels.pull, "Pull for local debugging");
    assert.equal(confirmAccepted("pull", "local:standalone", "yes"), true);
    assert.equal(confirmAccepted("local", "local:cloudflare", "yes"), true);
    assert.equal(confirmAccepted("push", "remote:cloudflare", "remote:cloudflare"), true);
    assert.equal(confirmAccepted("remote", "remote:container", "yes"), false);
    assert.throws(() => syncDirection("local:standalone", "local:standalone"), /different endpoints/);
  });

  it("uses the same environment and Cloudflare checks as db and cache", () => {
    const file = {
      DATABASE_URL: "postgres://user:secret@127.0.0.1/app",
      OPS_KEY: opsKey,
      SERVICE_ORIGINS: "https://app.example",
    };
    assert.deepEqual(syncEnvironment("local:container", file), maintenanceEnvironment("local:container", file));
    assert.deepEqual(syncEnvironment("remote:standalone", file), maintenanceEnvironment("remote:standalone", file));
    assert.deepEqual(cloudflareProxyOptions("local"), { environment: "cloudflare", remoteBindings: false });
    assert.deepEqual(
      endpointMenu.flatMap((group) => group.choices.map((choice) => [group.group, choice.endpoint, choice.label])),
      maintenanceEndpointMenu.flatMap((group) => group.choices
        .filter((choice) => !choice.endpoint.startsWith("direct:"))
        .map((choice) => [group.group, choice.endpoint, choice.label])),
    );
    assert.throws(() => assertCloudflareSyncConfig(["files"], "{}"), /R2 bucket is not configured/);
    assert.throws(() => assertCloudflareSyncConfig(["files"], '{ "d1_databases": [] }'), /R2 bucket is not configured/);
    assert.doesNotThrow(() => assertCloudflareSyncConfig(["files"], '{ "r2_buckets": [] }'));
    assert.throws(() => assertCloudflareSyncConfig(["database"], "{}"), /D1 database is not configured/);
    assert.throws(() => assertCloudflareSyncConfig(["database"], '{ "r2_buckets": [] }'), /D1 database is not configured/);
    assert.doesNotThrow(() => assertCloudflareSyncConfig(["database"], '{ "d1_databases": [] }'));
    assert.throws(() => assertCloudflareSyncBindings(["database"], {}), /DB binding is not configured/);
    assert.throws(() => assertCloudflareSyncBindings(["files"], { DB: {} }), /STORAGE binding is not configured/);
    assert.doesNotThrow(() => assertCloudflareSyncBindings(["files"], { STORAGE: {} }));
  });

  it("parses non-interactive arguments and option answers", () => {
    assert.deepEqual(parseSyncArgs([
      "--source",
      "local:standalone",
      "--target",
      "remote:cloudflare",
      "--only",
      "database, files",
      "--yes",
    ]), {
      source: "local:standalone",
      target: "remote:cloudflare",
      only: ["database", "files"],
      yes: true,
    });
    assert.deepEqual(optionsFromAnswer(""), ["database", "files"]);
    assert.deepEqual(optionsFromAnswer("1,2"), ["database", "files"]);
    assert.deepEqual(identityKeys(["database"]), ["database"]);
    assert.deepEqual(identityKeys(["files"]), ["files"]);
    assert.throws(() => parseSyncArgs(["--only", "cache"]), /--only/);
    assert.equal(shouldFlushBatch(50, 0, 1, 50, 200_000), true);
    assert.equal(shouldFlushBatch(1, 199_000, 2_000, 50, 200_000), true);
    assert.equal(shouldFlushBatch(1, 100, 100, 50, 200_000), false);
    assert.match(syncWarnings({
      mode: "full",
      target: "local:standalone",
      options: ["files"],
    }).join("\n"), /files that are present on the source/);
    assert.match(syncWarnings({
      mode: "incremental",
      target: "local:standalone",
      options: ["files"],
    }).join("\n"), /missing or different/);
    const sourceFiles = [
      { key: "same", size: 2, etag: "\"ABC\"" },
      { key: "resized", size: 3, etag: "abc" },
      { key: "replaced", size: 2, etag: "new" },
      { key: "sized", size: 5 },
      { key: "multipart", size: 40, etag: "abc-6" },
      { key: "repart", size: 9, etag: "aaa-4" },
      { key: "onepart", size: 8, etag: "abc-1" },
      { key: "onepart-changed", size: 8, etag: "aaa-1" },
      { key: "missing", size: 1 },
    ];
    const targetFiles = [
      { key: "same", size: 2, etag: "abc" },
      { key: "resized", size: 4, etag: "abc" },
      { key: "replaced", size: 2, etag: "old" },
      { key: "sized", size: 5, etag: "local" },
      { key: "multipart", size: 40, etag: "def" },
      { key: "repart", size: 9, etag: "bbb-4" },
      { key: "onepart", size: 8, etag: "def" },
      { key: "onepart-changed", size: 8, etag: "bbb-1" },
      { key: "extra", size: 9 },
    ];
    assert.deepEqual(filesToCopy(sourceFiles, targetFiles, "incremental").map((file) => file.key), ["resized", "replaced", "repart", "onepart-changed", "missing"]);
    assert.deepEqual(filesToCopy(sourceFiles, targetFiles, "full").map((file) => file.key), sourceFiles.map((file) => file.key));
    assert.doesNotMatch(syncWarnings({
      mode: "full",
      target: "local:standalone",
      options: ["files"],
    }).join("\n"), /sessions/);
    const fullDatabase = syncWarnings({
      mode: "full",
      target: "local:standalone",
      options: ["database", "files"],
    }).join("\n");
    assert.match(fullDatabase, /Identical rows stay in place/);
    assert.match(fullDatabase, /clears sessions, queue jobs, events, schedule runs, verification challenges, and upload sessions/);
    assert.match(fullDatabase, /deletes files missing on the source/);
    const limitedDatabase = syncWarnings({
      mode: "full",
      target: "local:standalone",
      options: ["database"],
      limited: true,
    }).join("\n");
    assert.match(limitedDatabase, /selected tables/);
    assert.match(limitedDatabase, /does not clear sessions, queue jobs, events, schedule runs, verification challenges, and upload sessions/);
    assert.doesNotMatch(limitedDatabase, /and clears sessions/);
    const incrementalWarnings = syncWarnings({
      mode: "incremental",
      target: "remote:cloudflare",
      options: ["database"],
      missingParents: [{ table: "cms_pages", parent: "cms_modules" }],
    }).join("\n");
    assert.match(incrementalWarnings, /cms_modules/);
    assert.doesNotMatch(incrementalWarnings, /cache/i);
    assert.doesNotMatch(syncWarnings({
      mode: "full",
      target: "local:standalone",
      options: ["database"],
    }).join("\n"), /cache/i);
    const analyticsWarnings = syncWarnings({
      mode: "full",
      target: "local:standalone",
      options: ["database"],
      tables: ["cms_modules", "analytics_rollups"],
    }).join("\n");
    assert.match(analyticsWarnings, /analytics_rollups will be written/);
    assert.match(analyticsWarnings, /Raw visit records/);
    assert.doesNotMatch(analyticsWarnings, /analytics_settings/);
    assert.doesNotMatch(syncWarnings({
      mode: "incremental",
      target: "local:standalone",
      options: ["database"],
      tables: ["cms_modules"],
    }).join("\n"), /Raw visit records/);
    assert.throws(() => parseSyncArgs(["--only", "queue"]), /--only/);
    const copy = copyTableNames(applicationDatabaseSchema);
    assert.deepEqual(parseTableSelection("cms_pages,cms_modules", copy), [
      "cms_modules",
      "cms_pages",
    ]);
    assert.match(SYNC_USAGE, /Omitting both --structure and --data rebuilds the schema and replaces the data/);
    assert.match(SYNC_USAGE, /tables present only on the target are dropped/);
    assert.match(SYNC_USAGE, /schema or data rebuild, omitting --tables or passing all includes every source table, including runtime tables/);
    assert.deepEqual(localDatabaseCopyModes({}), { structure: "full", data: "full" });
    assert.deepEqual(localDatabaseCopyModes({ data: "incremental" }), { structure: undefined, data: "incremental" });
    assert.throws(() => localDatabaseCopyModes({ mode: "full", structure: "full", data: "full" }), /--mode applies to endpoint sync/);
    assert.throws(() => parseTableSelection("all", copy), /cannot include/);
    assert.throws(() => parseTableSelection("1", copy), /cannot include/);
    assert.throws(() => parseTableSelection("admin_sessions", copy), /cannot include/);
    assert.throws(() => parseTableSelection("chat_preview_sessions", copy), /cannot include/);
    assert.throws(() => parseTableSelection("admin_assistant_tool_calls", copy), /cannot include/);
    assert.ok(missingCopyParents(["cms_pages"], applicationDatabaseSchema, copy).some((item) =>
      item.table === "cms_pages" && item.parent === "cms_modules"));
  });

  it("refuses identical resources and the default shared local bucket", () => {
    const root = "/tmp/sitenera-sync";
    const standalone = syncEnvironment("local:standalone", {});
    const container = syncEnvironment("local:container", {});
    const standaloneFiles = identitiesFor(root, "local:standalone", standalone, ["files"]);
    const containerFiles = identitiesFor(root, "local:container", container, ["files"]);
    assert.equal(standaloneFiles.files, containerFiles.files);
    assert.throws(
      () => assertDistinctResources(standaloneFiles, containerFiles, ["files"]),
      /same resource/,
    );
    const standaloneDatabase = identitiesFor(root, "local:standalone", standalone, ["database"]);
    const containerDatabase = identitiesFor(root, "local:container", container, ["database"]);
    assert.equal(standaloneDatabase.database, containerDatabase.database);
    assert.throws(
      () => assertDistinctResources(standaloneDatabase, containerDatabase, ["database"]),
      /same resource/,
    );
    const customOrigin = syncEnvironment("local:container", { STORAGE_ORIGIN: "http://127.0.0.1:3004" });
    assert.equal(customOrigin.S3_ENDPOINT, "http://127.0.0.1:3004");
    assert.equal(customOrigin.S3_BUCKET, "default");
    assert.equal(customOrigin.S3_ACCESS_KEY_ID, "S3RVER");
    assert.equal(customOrigin.S3_SECRET_ACCESS_KEY, "S3RVER");

    const postgres = syncEnvironment("local:container", {
      DATABASE_DRIVER: "postgres",
      DATABASE_URL: "postgres://user:secret@127.0.0.1:5432/app",
      S3_BUCKET: "container",
    });
    const databaseKeys = ["database"] as const;
    assert.doesNotThrow(() => assertDistinctResources(
      identitiesFor(root, "local:standalone", standalone, databaseKeys),
      identitiesFor(root, "local:container", postgres, databaseKeys),
      databaseKeys,
    ));
    assert.equal(
      identitiesFor(root, "local:container", postgres, ["database"]).database,
      "postgres:postgres://127.0.0.1/app",
    );
    const omittedPort = syncEnvironment("local:container", {
      DATABASE_DRIVER: "postgres",
      DATABASE_URL: "postgresql://user:secret@localhost/app/",
    });
    assert.equal(
      identitiesFor(root, "local:container", omittedPort, ["database"]).database,
      identitiesFor(root, "local:container", postgres, ["database"]).database,
    );
    const mixedCase = syncEnvironment("local:container", {
      DATABASE_DRIVER: "postgres",
      DATABASE_URL: "postgres://user:secret@127.0.0.1:5432/App",
    });
    assert.equal(
      identitiesFor(root, "local:container", mixedCase, ["database"]).database,
      identitiesFor(root, "local:container", postgres, ["database"]).database,
    );
    const mysqlUpper = syncEnvironment("local:container", {
      DATABASE_DRIVER: "mysql",
      DATABASE_URL: "mysql://user:secret@127.0.0.1:3306/App",
    });
    const mysqlLower = syncEnvironment("local:container", {
      DATABASE_DRIVER: "mysql",
      DATABASE_URL: "mysql://user:secret@127.0.0.1/app",
    });
    assert.notEqual(
      identitiesFor(root, "local:container", mysqlUpper, ["database"]).database,
      identitiesFor(root, "local:container", mysqlLower, ["database"]).database,
    );
    assert.throws(() => assertDistinctResources(
      identitiesFor(root, "local:container", postgres, databaseKeys),
      identitiesFor(root, "local:container", omittedPort, databaseKeys),
      databaseKeys,
    ), /same resource/);
    const otherPort = syncEnvironment("local:container", {
      DATABASE_DRIVER: "postgres",
      DATABASE_URL: "postgres://user:secret@127.0.0.1:5433/app",
    });
    assert.notEqual(
      identitiesFor(root, "local:container", otherPort, ["database"]).database,
      identitiesFor(root, "local:container", postgres, ["database"]).database,
    );
    const upperFile = syncEnvironment("local:container", { DATABASE_FILE: "Data/App.sqlite" });
    const lowerFile = syncEnvironment("local:container", { DATABASE_FILE: "data/app.sqlite" });
    const upperIdentity = identitiesFor(root, "local:container", upperFile, databaseKeys).database;
    const lowerIdentity = identitiesFor(root, "local:container", lowerFile, databaseKeys).database;
    if (process.platform === "darwin" || process.platform === "win32") assert.equal(upperIdentity, lowerIdentity);
    else assert.notEqual(upperIdentity, lowerIdentity);
    const linkDir = mkdtempSync(join(tmpdir(), "sitenera-sync-link-"));
    try {
      const file = join(linkDir, "app.sqlite");
      const link = join(linkDir, "link.sqlite");
      writeFileSync(file, "");
      symlinkSync(file, link);
      const linked = identitiesFor(linkDir, "local:container", syncEnvironment("local:container", {
        DATABASE_FILE: link,
      }), databaseKeys).database;
      const direct = identitiesFor(linkDir, "local:container", syncEnvironment("local:container", {
        DATABASE_FILE: file,
      }), databaseKeys).database;
      assert.equal(linked, direct);
      assert.throws(() => assertDistinctResources(
        { database: linked },
        { database: direct },
        databaseKeys,
      ), /same resource/);
    } finally {
      rmSync(linkDir, { recursive: true, force: true });
    }
    if (process.platform === "darwin") {
      const viaTmp = identitiesFor("/", "local:container", syncEnvironment("local:container", {
        DATABASE_FILE: "/tmp/sitenera-sync-not-created.sqlite",
      }), databaseKeys).database;
      const viaPrivate = identitiesFor("/", "local:container", syncEnvironment("local:container", {
        DATABASE_FILE: "/private/tmp/sitenera-sync-not-created.sqlite",
      }), databaseKeys).database;
      assert.equal(viaTmp, viaPrivate);
      assert.match(viaTmp ?? "", /\/private\/tmp\/sitenera-sync-not-created\.sqlite$/);
    }
    assert.equal(
      identitiesFor(root, "local:container", syncEnvironment("local:container", {
        S3_ENDPOINT: "http://localhost",
        S3_BUCKET: "media",
      }), ["files"]).files,
      identitiesFor(root, "local:container", syncEnvironment("local:container", {
        S3_ENDPOINT: "http://127.0.0.1:80",
        S3_BUCKET: "media",
      }), ["files"]).files,
    );

    const shared = {
      OPS_KEY: opsKey,
      SERVICE_ORIGINS: "https://app.example",
    };
    assert.throws(() => assertDistinctResources(
      identitiesFor(root, "remote:standalone", syncEnvironment("remote:standalone", shared), ["database"]),
      identitiesFor(root, "remote:container", syncEnvironment("remote:container", shared), ["database"]),
      ["database"],
    ), /same resource/);
    assert.doesNotThrow(() => assertDistinctResources(
      identitiesFor(root, "remote:standalone", syncEnvironment("remote:standalone", shared), ["database"]),
      identitiesFor(root, "remote:cloudflare", syncEnvironment("remote:cloudflare", {
        OPS_KEY: opsKey,
        SERVICE_ORIGINS: "https://edge.example",
      }), ["database"]),
      ["database"],
    ));
    assert.throws(() => assertDistinctResources(
      identitiesFor(root, "remote:standalone", syncEnvironment("remote:standalone", {
        OPS_KEY: opsKey,
        REMOTE_SERVICE_ORIGIN: "http://localhost:3000",
      }), ["database"]),
      identitiesFor(root, "remote:container", syncEnvironment("remote:container", {
        OPS_KEY: opsKey,
        REMOTE_SERVICE_ORIGIN: "http://127.0.0.1:3000",
      }), ["database"]),
      ["database"],
    ), /cannot target the local server/);
    assert.throws(() => assertDistinctResources(
      identitiesFor(root, "remote:standalone", syncEnvironment("remote:standalone", {
        OPS_KEY: opsKey,
        REMOTE_SERVICE_ORIGIN: "http://localhost.:3000",
      }), ["database"]),
      identitiesFor(root, "remote:container", syncEnvironment("remote:container", {
        OPS_KEY: opsKey,
        REMOTE_SERVICE_ORIGIN: "http://127.0.0.1:3000",
      }), ["database"]),
      ["database"],
    ), /cannot target the local server/);
    assert.doesNotThrow(() => assertDistinctResources(
      identitiesFor(root, "remote:standalone", syncEnvironment("remote:standalone", {
        OPS_KEY: opsKey,
        REMOTE_SERVICE_ORIGIN: "https://remote.example:3000",
      }), ["database"]),
      identitiesFor(root, "remote:container", syncEnvironment("remote:container", {
        OPS_KEY: opsKey,
        REMOTE_SERVICE_ORIGIN: "https://remote.example:3001",
      }), ["database"]),
      ["database"],
    ));
    assert.equal(
      identitiesFor(root, "local:container", syncEnvironment("local:container", {
        S3_ENDPOINT: "http://localhost:3002",
      }), ["files"]).files,
      identitiesFor(root, "local:container", syncEnvironment("local:container", {
        S3_ENDPOINT: "http://127.0.0.1:3002",
      }), ["files"]).files,
    );
    assert.equal(
      identitiesFor(root, "local:container", syncEnvironment("local:container", {
        S3_ENDPOINT: "http://localhost.:3002",
        S3_BUCKET: "media",
      }), ["files"]).files,
      identitiesFor(root, "local:container", syncEnvironment("local:container", {
        S3_ENDPOINT: "http://127.0.0.1:3002",
        S3_BUCKET: "media",
      }), ["files"]).files,
    );
    const ipv6Files = identitiesFor(root, "local:container", syncEnvironment("local:container", {
      S3_ENDPOINT: "http://[::1]:3002",
      S3_BUCKET: "media",
    }), ["files"]).files;
    assert.equal(ipv6Files, identitiesFor(root, "local:container", syncEnvironment("local:container", {
      S3_ENDPOINT: "http://[0:0:0:0:0:0:0:1]:3002",
      S3_BUCKET: "media",
    }), ["files"]).files);
    assert.match(ipv6Files ?? "", /\/\/\[::1\]:3002\//);
    assert.doesNotMatch(ipv6Files ?? "", /\[\[/);
    const otherBucket = syncEnvironment("local:container", { S3_BUCKET: "container" });
    const otherEndpoint = syncEnvironment("local:container", { S3_ENDPOINT: "http://127.0.0.1:3003" });
    assert.notEqual(standaloneFiles.files, identitiesFor(root, "local:container", otherBucket, ["files"]).files);
    assert.notEqual(standaloneFiles.files, identitiesFor(root, "local:container", otherEndpoint, ["files"]).files);
    assert.doesNotThrow(() => assertDistinctResources(
      standaloneFiles,
      identitiesFor(root, "local:container", otherBucket, ["files"]),
      ["files"],
    ));
    assert.doesNotThrow(() => assertDistinctResources(
      standaloneFiles,
      identitiesFor(root, "local:container", otherEndpoint, ["files"]),
      ["files"],
    ));
    assert.deepEqual(
      identitiesFor(root, "local:cloudflare", { CLOUDFLARE_ENV: "other" }, ["database", "files"]),
      { database: "d1-local:cloudflare", files: "r2-local:cloudflare" },
    );
  });

  it("orders application tables and rejects cycles or non-null self references", () => {
    const plan = buildTablePlan(applicationDatabaseSchema);
    assert.equal(plan.copy.includes("admin_accounts"), true);
    assert.equal(plan.copy.includes("analytics_settings"), true);
    assert.equal(plan.copy.includes("analytics_rollups"), true);
    assert.ok(plan.insertOrder.indexOf("cms_modules") < plan.insertOrder.indexOf("cms_pages"));
    assert.ok(plan.deleteOrder.indexOf("cms_pages") < plan.deleteOrder.indexOf("cms_modules"));
    assert.equal(keysetComparison(["id"]), `"id" > ?`);
    assert.equal(keysetComparison(["site_id", "period_start"]), `"site_id" > ? OR ("site_id" = ? AND "period_start" > ?)`);
    assert.deepEqual(keysetBind({ site_id: "s", period_start: "2020-01-01" }, ["site_id", "period_start"]), [
      "s",
      "s",
      "2020-01-01",
    ]);
    assert.equal(plan.clearOnly.includes("admin_sessions"), true);
    assert.equal(plan.clearOnly.includes("chat_preview_sessions"), true);
    assert.equal(plan.untouched.includes("queue_job_definitions"), true);
    assert.equal(plan.untouched.includes("database_migration_records"), true);
    assert.equal(plan.untouched.includes("ai_agent_usage"), true);
    assert.equal(plan.copy.includes("ai_agent_usage"), false);
    assert.equal(plan.untouched.includes("email_send_usage"), true);
    assert.equal(plan.copy.includes("email_send_usage"), false);
    assert.ok(plan.deleteOrder.indexOf("guest_sessions") < plan.deleteOrder.indexOf("guest_accounts"));
    assert.ok(plan.deleteOrder.indexOf("admin_sessions") < plan.deleteOrder.indexOf("admin_accounts"));
    assert.ok(plan.deleteOrder.indexOf("storage_upload_parts") < plan.deleteOrder.indexOf("storage_upload_sessions"));
    assert.deepEqual(plan.selfForeignKeys.cms_modules?.[0]?.nullableColumns, ["parent_key"]);
    assert.deepEqual(
      plan.selfForeignKeys.enum_records?.find((key) => key.columns.includes("parent_key"))?.nullableColumns,
      ["parent_key", "parent_code"],
    );
    assert.throws(() => buildTablePlan(tableSchema.catalog([
      tableSchema.define("left_nodes", t => [
        t.text("id").primary(),
        t.text("right_id"),
        t.foreign(["right_id"], "left_nodes_right_fk", "right_nodes", ["id"]),
      ]),
      tableSchema.define("right_nodes", t => [
        t.text("id").primary(),
        t.text("left_id"),
        t.foreign(["left_id"], "right_nodes_left_fk", "left_nodes", ["id"]),
      ]),
    ])), /cycle/);
    assert.throws(() => buildTablePlan(tableSchema.catalog([
      tableSchema.define("loops", t => [
        t.text("id").primary(),
        t.text("parent_id"),
        t.foreign(["parent_id"], "loops_parent_fk", "loops", ["id"]),
      ]),
    ])), /no nullable column/);
  });

  it("inserts self-referencing rows parents first and rejects data cycles", () => {
    const foreignKey = {
      columns: ["parent_id"],
      references: ["id"],
      nullableColumns: ["parent_id"],
    };
    assert.deepEqual(orderRowsForInsert("folders", [
      { id: "a", parent_id: "b" },
      { id: "b", parent_id: null },
    ], [foreignKey]).map((row) => row.id), ["b", "a"]);
    assert.throws(() => orderRowsForInsert("folders", [
      { id: "a", parent_id: "b" },
      { id: "b", parent_id: "a" },
    ], [foreignKey]), /cycle/);
    assert.deepEqual(orderRowsForDelete("folders", [
      { id: "a", parent_id: "b" },
      { id: "b", parent_id: null },
      { id: "c", parent_id: "b" },
    ], [foreignKey]).map((row) => row.id), ["a", "c", "b"]);
    assert.throws(() => orderRowsForDelete("folders", [
      { id: "a", parent_id: "b" },
      { id: "b", parent_id: "a" },
    ], [foreignKey]), /cycle/);
    assert.throws(() => orderRowsForDelete("folders", [
      { id: "a", parent_id: "a" },
    ], [foreignKey]), /cycle/);
    assert.deepEqual(orderRowsForInsert("enum_records", [
      { key: "color", code: "red", parent_key: "color", parent_code: "base" },
      { key: "color", code: "base", parent_key: null, parent_code: null },
    ], [{
      columns: ["parent_key", "parent_code"],
      references: ["key", "code"],
      nullableColumns: ["parent_key", "parent_code"],
    }]).map((row) => row.code), ["base", "red"]);
  });

  it("rejects oversized objects before any write when the target cannot stream them", () => {
    assert.throws(
      () => assertObjectSizes([{ key: "video", size: syncObjectByteLimit + 1 }]),
      /video/,
    );
    assert.equal(targetStreamsLargeObjects(undefined), false);
    assert.equal(targetStreamsLargeObjects({
      async createMultipart() { return { uploadId: "upload" }; },
      async uploadPart() { return { etag: "part" }; },
      async completeMultipart() { return {}; },
      async abortMultipart() {},
    } as unknown as ObjectStorage), true);
  });

  it("warns when private configuration is included in a sync", () => {
    const withConfig = syncWarnings({ mode: "incremental", target: "remote:cloudflare", options: ["database"], tables: ["config_records"] });
    assert.ok(withConfig.some((warning) => warning.includes("payment driver credentials")));
    const withoutConfig = syncWarnings({ mode: "incremental", target: "remote:cloudflare", options: ["database"], tables: ["cms_pages"] });
    assert.ok(withoutConfig.every((warning) => !warning.includes("payment driver credentials")));
  });

  it("prints the direction before the endpoint details", () => {
    const text = formatSummary({
      direction: "pull",
      mode: "incremental",
      source: "remote:cloudflare",
      target: "local:standalone",
      options: ["database"],
      pings: [{ side: "source", origin: "https://app.example", deployment: "workers", appName: "sitenera" }],
      skippedDatabases: [{ side: "source", names: ["analytics"] }, { side: "target", names: [] }],
      tables: [{ name: "cms_sites", rows: 2 }],
      untouched: ["database_migration_records"],
      clearOnly: [],
      selectedTables: ["cms_sites"],
      warnings: ["Incremental sync writes only the database that is present on the source. It does not delete extra target data, and it does not clear sessions or jobs."],
    });
    assert.match(text, /^Direction: Pull for local debugging/);
    assert.match(text, /Mode: Incremental/);
    assert.match(text, /Tables: cms_sites/);
    assert.match(text, /Source live: https:\/\/app\.example/);
    assert.match(text, /Source skipped databases: analytics/);
    assert.match(text, /Source rows:\n  cms_sites: 2 rows/);
    assert.match(text, /Not synced: database_migration_records/);
    assert.doesNotMatch(text, /Will copy|Unchanged:/);
  });
});

describe("sync replacement", () => {
  it("preflights and syncs through the signed remote bridge", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-sync-bridge-"));
    const Sqlite = await loadSqliteConstructor();
    const source = createSqliteDatabase(join(directory, "source.sqlite"), Sqlite);
    const host = { deployment: "standalone" as const, mode: "test" as const, environment: {
      APP_NAME: "sync-test", OPS_KEY: opsKey, DATABASE_FILE: join(directory, "target.sqlite"), CACHE_DIR: join(directory, "cache"),
    } };
    const localTarget = await resolveServiceAppContext(host).database();
    const remote = createRemoteDatabaseInstance({ OPS_KEY: opsKey, REMOTE_SERVICE_ORIGIN: "https://sync.example",
      __REMOTE_BRIDGE_FETCH__: (input: RequestInfo | URL, init?: RequestInit) => handleServiceRequest(new Request(input, init), host) });
    const tables = tableSchema.catalog([...migrationTables, tableSchema.define("sync_items", t => [
      t.string("id", 36).primary(),
      t.text("value"),
    ])]);
    try {
      await applySchema(source, tables);
      await applySchema(localTarget, tables);
      await insertMigration(source, "same");
      await insertMigration(localTarget, "same");
      await source.prepare('INSERT INTO "sync_items" ("id", "value") VALUES (?, ?)').bind("new", "value").run();
      await localTarget.prepare('DROP TABLE "sync_items"').run();
      await localTarget.prepare('CREATE TABLE "sync_items" ("id" TEXT PRIMARY KEY NOT NULL)').run();
      await localTarget.prepare('INSERT INTO "sync_items" ("id") VALUES (?)').bind("old").run();
      await assert.rejects(() => syncDatabaseContents(source, remote, tables, "full", () => {}),
        /Sync schema check failed on target table: sync_items/);
      assert.deepEqual(await ids(localTarget, "sync_items"), ["old"]);
      await localTarget.prepare('ALTER TABLE "sync_items" ADD COLUMN "value" TEXT').run();
      await syncDatabaseContents(source, remote, tables, "full", () => {});
      assert.deepEqual(await ids(localTarget, "sync_items"), ["new"]);
    } finally {
      await remote.close?.();
      await localTarget.close?.();
      await source.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("checks D1 columns before writing to the target", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-sync-d1-"));
    const source = createSqliteDatabase(join(directory, "source.sqlite"), await loadSqliteConstructor());
    const runtime = new Miniflare({ workers: [{ config: { name: "sync-schema", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
    try {
      const target = createWorkersD1Database(await runtime.getD1Database("DB"));
      const tables = sampleTables();
      await applySchema(source, tables);
      await applySchema(target, tables);
      await insertMigration(source, "same");
      await insertMigration(target, "same");
      await insertAccount(source, "new");
      await insertAccount(target, "old");
      await target.prepare('DROP TABLE "folders"').run();
      await target.prepare('CREATE TABLE "folders" ("id" TEXT PRIMARY KEY NOT NULL)').run();
      await assert.rejects(() => syncDatabaseContents(source, target, tables, "full", () => {}),
        /Sync schema check failed on target table: folders/);
      assert.deepEqual(await ids(target, "admin_accounts"), ["old"]);
      await target.prepare('ALTER TABLE "folders" ADD COLUMN "parent_id" TEXT').run();
      await syncDatabaseContents(source, target, tables, "full", () => {});
      assert.deepEqual(await ids(target, "admin_accounts"), ["new"]);
    } finally {
      await source.close?.();
      await runtime.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects missing source or target columns before changing any rows", async () => {
    for (const side of ["source", "target"] as const) {
      const directory = await mkdtemp(join(tmpdir(), "sitenera-sync-schema-"));
      const Sqlite = await loadSqliteConstructor();
      const source = createSqliteDatabase(join(directory, "source.sqlite"), Sqlite);
      const target = createSqliteDatabase(join(directory, "target.sqlite"), Sqlite);
      const tables = sampleTables();
      try {
        await applySchema(source, tables);
        await applySchema(target, tables);
        await insertMigration(source, "same");
        await insertMigration(target, "same");
        await insertAccount(source, "new");
        await insertAccount(target, "old");
        const outdated = side === "source" ? source : target;
        await outdated.prepare('DROP TABLE "folders"').run();
        await outdated.prepare('CREATE TABLE "folders" ("id" TEXT PRIMARY KEY NOT NULL)').run();
        await assert.rejects(() => syncDatabaseContents(source, target, tables, "full", () => {}),
          new RegExp(`Sync schema check failed on ${side} table: folders`));
        assert.deepEqual(await ids(target, "admin_accounts"), ["old"]);
      } finally {
        await source.close?.();
        await target.close?.();
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it("replaces rows, clears sessions, and keeps migration mismatches untouched", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-sync-"));
    const Sqlite = await loadSqliteConstructor();
    const source = createSqliteDatabase(join(directory, "source.sqlite"), Sqlite);
    const target = createSqliteDatabase(join(directory, "target.sqlite"), Sqlite);
    const tables = sampleTables();
    try {
      await applySchema(source, tables);
      await applySchema(target, tables);
      await insertMigration(source, "same");
      await insertMigration(target, "same");
      await insertAccount(source, "new");
      await insertAccount(target, "old");
      await insertSession(source, "source-session", "new");
      await insertSession(target, "target-session", "old");
      await insertFolder(source, "b", null);
      await insertFolder(source, "a", "b");
      await insertFolder(target, "old", null);
      const events: string[] = [];
      await syncDatabaseContents(source, target, tables, "full", (event) => {
        if (event.event === "sync_table") events.push(`${event.table}:${event.inserted}:${event.updated}:${event.deleted}`);
        if (event.event === "sync_runtime_cleared") events.push(`${event.table}:cleared:${event.deleted}`);
      });
      assert.deepEqual(await ids(target, "admin_accounts"), ["new"]);
      assert.deepEqual(await ids(target, "admin_sessions"), []);
      assert.deepEqual(await folders(target), [
        { id: "b", parent_id: null },
        { id: "a", parent_id: "b" },
      ]);
      assert.ok(events.includes("admin_sessions:cleared:1"));
      assert.ok(events.includes("admin_accounts:1:0:1"));
      await insertMigration(target, "changed");
      await assert.rejects(
        () => syncDatabaseContents(source, target, tables, "full", () => {}),
        /Migration records differ/,
      );
      assert.deepEqual(await ids(target, "admin_accounts"), ["new"]);
    } finally {
      await source.close?.();
      await target.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("incremental database sync writes only the selected tables", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-sync-incremental-"));
    const Sqlite = await loadSqliteConstructor();
    const source = createSqliteDatabase(join(directory, "source.sqlite"), Sqlite);
    const target = createSqliteDatabase(join(directory, "target.sqlite"), Sqlite);
    const tables = sampleTables();
    try {
      await applySchema(source, tables);
      await applySchema(target, tables);
      await insertMigration(source, "same");
      await insertMigration(target, "same");
      await insertAccount(source, "from-source");
      await insertAccount(target, "local-only");
      await insertSession(target, "stay", "local-only");
      await insertFolder(source, "b", null);
      await insertFolder(source, "a", "b");
      await insertFolder(target, "keep", null);
      await syncDatabaseContents(source, target, tables, "incremental", () => {}, ["folders"]);
      assert.deepEqual(await ids(target, "admin_accounts"), ["local-only"]);
      assert.deepEqual(await ids(target, "admin_sessions"), ["stay"]);
      const stored = await folders(target);
      assert.deepEqual(stored.map((row) => row.id).sort(), ["a", "b", "keep"]);
      assert.equal(stored.find((row) => row.id === "a")?.parent_id, "b");
      await syncDatabaseContents(source, target, tables, "full", () => {}, ["folders"]);
      assert.deepEqual(await ids(target, "admin_accounts"), ["local-only"]);
      assert.deepEqual(await ids(target, "admin_sessions"), ["stay"]);
      assert.deepEqual((await folders(target)).map((row) => row.id).sort(), ["a", "b"]);
    } finally {
      await source.close?.();
      await target.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reads the next page by primary key instead of skipping the boundary row", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-sync-pages-"));
    const Sqlite = await loadSqliteConstructor();
    const source = createSqliteDatabase(join(directory, "source.sqlite"), Sqlite);
    const target = createSqliteDatabase(join(directory, "target.sqlite"), Sqlite);
    const tables = sampleTables();
    const expected = Array.from({ length: 201 }, (_, index) => String(index).padStart(4, "0"));
    try {
      await applySchema(source, tables);
      await applySchema(target, tables);
      await insertMigration(source, "same");
      await insertMigration(target, "same");
      for (const id of expected) await insertAccount(source, id);
      await syncDatabaseContents(source, target, tables, "incremental", () => {}, ["admin_accounts"]);
      assert.deepEqual(await ids(target, "admin_accounts"), expected);
    } finally {
      await source.close?.();
      await target.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("stops when a keyset page repeats a primary key", async () => {
    const page = (start: number) => Array.from({ length: 200 }, (_, index) => ({ id: String(start + index) }));
    let calls = 0;
    const pages = [page(0), page(100)];
    const database = testDouble<Database>({
      prepare() {
        const statement: ReturnType<Database["prepare"]> = testDouble<ReturnType<Database["prepare"]>>({
          bind() { return statement; },
          async all<T>() {
            const results = pages[Math.min(calls, pages.length - 1)] ?? [];
            calls += 1;
            return { results: results as T[] };
          },
        });
        return statement;
      },
    });
    await assert.rejects(() => readRows(database, "admin_accounts", ["id"], ["id"]), /did not advance/);
    assert.equal(calls, 2);
  });

  it("moves a unique value before another row takes it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-sync-unique-"));
    const Sqlite = await loadSqliteConstructor();
    const source = createSqliteDatabase(join(directory, "source.sqlite"), Sqlite);
    const target = createSqliteDatabase(join(directory, "target.sqlite"), Sqlite);
    const tables = labelTables();
    try {
      await applySchema(source, tables);
      await applySchema(target, tables);
      await insertMigration(source, "same");
      await insertMigration(target, "same");
      await insertLabel(source, "a", "beta");
      await insertLabel(source, "b", "alpha");
      await insertLabel(target, "a", "alpha");
      await insertLabel(target, "b", "beta");
      await syncDatabaseContents(source, target, tables, "full", () => {});
      assert.deepEqual(await labels(target), [
        { id: "a", name: "beta" },
        { id: "b", name: "alpha" },
      ]);

      const replaced = createSqliteDatabase(join(directory, "replaced.sqlite"), Sqlite);
      const replacement = createSqliteDatabase(join(directory, "replacement.sqlite"), Sqlite);
      try {
        await applySchema(replaced, tables);
        await applySchema(replacement, tables);
        await insertMigration(replaced, "same");
        await insertMigration(replacement, "same");
        await insertLabel(replaced, "a", "alpha");
        await insertLabel(replacement, "b", "alpha");
        await syncDatabaseContents(replacement, replaced, tables, "full", () => {});
        assert.deepEqual(await labels(replaced), [{ id: "b", name: "alpha" }]);
      } finally {
        await replaced.close?.();
        await replacement.close?.();
      }

      const crowded = createSqliteDatabase(join(directory, "crowded.sqlite"), Sqlite);
      const crowdedSource = createSqliteDatabase(join(directory, "crowded-source.sqlite"), Sqlite);
      try {
        await applySchema(crowded, tables);
        await applySchema(crowdedSource, tables);
        await insertMigration(crowded, "same");
        await insertMigration(crowdedSource, "same");
        await insertLabel(crowded, "a", "~b");
        await insertLabel(crowded, "b", "alpha");
        await insertLabel(crowdedSource, "a", "alpha");
        await insertLabel(crowdedSource, "b", "~b");
        await syncDatabaseContents(crowdedSource, crowded, tables, "full", () => {});
        assert.deepEqual(await labels(crowded), [
          { id: "a", name: "alpha" },
          { id: "b", name: "~b" },
        ]);
      } finally {
        await crowded.close?.();
        await crowdedSource.close?.();
      }

      const shorts = shortTables();
      const narrow = createSqliteDatabase(join(directory, "narrow.sqlite"), Sqlite);
      const narrowSource = createSqliteDatabase(join(directory, "narrow-source.sqlite"), Sqlite);
      try {
        await applySchema(narrow, shorts);
        await applySchema(narrowSource, shorts);
        await insertMigration(narrow, "same");
        await insertMigration(narrowSource, "same");
        await narrow.prepare(`INSERT INTO "shorts" ("id", "name") VALUES (?, ?)`).bind("aaaa", "~bbb").run();
        await narrow.prepare(`INSERT INTO "shorts" ("id", "name") VALUES (?, ?)`).bind("bbbb", "abcd").run();
        await narrowSource.prepare(`INSERT INTO "shorts" ("id", "name") VALUES (?, ?)`).bind("aaaa", "abcd").run();
        await narrowSource.prepare(`INSERT INTO "shorts" ("id", "name") VALUES (?, ?)`).bind("bbbb", "~bbb").run();
        await syncDatabaseContents(narrowSource, narrow, shorts, "full", () => {});
        const rows = await narrow.prepare(`SELECT "id", "name" FROM "shorts" ORDER BY "id"`).all<{ id: string; name: string }>();
        assert.deepEqual(rows.results, [
          { id: "aaaa", name: "abcd" },
          { id: "bbbb", name: "~bbb" },
        ]);
      } finally {
        await narrow.close?.();
        await narrowSource.close?.();
      }

      const flags = flagTables();
      const marked = createSqliteDatabase(join(directory, "marked.sqlite"), Sqlite);
      const marks = createSqliteDatabase(join(directory, "marks.sqlite"), Sqlite);
      try {
        await applySchema(marked, flags);
        await applySchema(marks, flags);
        await insertMigration(marked, "same");
        await insertMigration(marks, "same");
        await marked.prepare(`INSERT INTO "flags" ("id", "scope", "flag") VALUES (?, ?, ?)`).bind("a", "site", 1).run();
        await assert.rejects(
          () => marked.prepare(`INSERT INTO "flags" ("id", "scope", "flag") VALUES (?, ?, ?)`).bind("c", "site", 1).run(),
        );
        await marks.prepare(`INSERT INTO "flags" ("id", "scope", "flag") VALUES (?, ?, ?)`).bind("b", "site", 1).run();
        await syncDatabaseContents(marks, marked, flags, "full", () => {});
        const rows = await marked.prepare(`SELECT "id", "scope", "flag" FROM "flags" ORDER BY "id"`).all<{
          id: string;
          scope: string;
          flag: number;
        }>();
        assert.deepEqual(rows.results, [{ id: "b", scope: "site", flag: 1 }]);
      } finally {
        await marked.close?.();
        await marks.close?.();
      }

      const refs = tableSchema.catalog([
        ...migrationTables,
        tableSchema.define("refs", t => [
          t.string("id", 36).primary(),
          t.string("owner", 36).nullable(),
          t.string("name", 64),
          t.unique(["owner", "name"], "refs_owner_name_idx"),
        ]),
      ]);
      const kept = createSqliteDatabase(join(directory, "kept-null.sqlite"), Sqlite);
      const added = createSqliteDatabase(join(directory, "added-null.sqlite"), Sqlite);
      try {
        await applySchema(kept, refs);
        await applySchema(added, refs);
        await insertMigration(kept, "same");
        await insertMigration(added, "same");
        await kept.prepare(`INSERT INTO "refs" ("id", "owner", "name") VALUES (?, ?, ?)`).bind("a", null, "alpha").run();
        await added.prepare(`INSERT INTO "refs" ("id", "owner", "name") VALUES (?, ?, ?)`).bind("a", null, "alpha").run();
        await added.prepare(`INSERT INTO "refs" ("id", "owner", "name") VALUES (?, ?, ?)`).bind("b", null, "alpha").run();
        await syncDatabaseContents(added, kept, refs, "incremental", () => {}, ["refs"]);
        const rows = await kept.prepare(`SELECT "id", "name" FROM "refs" ORDER BY "id"`).all<{ id: string; name: string }>();
        assert.deepEqual(rows.results, [
          { id: "a", name: "alpha" },
          { id: "b", name: "alpha" },
        ]);
      } finally {
        await kept.close?.();
        await added.close?.();
      }

      const membership = tableSchema.catalog([
        ...migrationTables,
        tableSchema.define("sites", t => [
          t.string("id", 36).primary(),
        ]),
        tableSchema.define("notes", t => [
          t.string("id", 36).primary(),
          t.string("site_id", 36),
          t.unique(["site_id"], "notes_site_idx"),
          t.foreign(["site_id"], "notes_site_fk", "sites", ["id"]),
        ]),
      ]);
      const noted = createSqliteDatabase(join(directory, "noted.sqlite"), Sqlite);
      const notedSource = createSqliteDatabase(join(directory, "noted-source.sqlite"), Sqlite);
      try {
        await applySchema(noted, membership);
        await applySchema(notedSource, membership);
        await insertMigration(noted, "same");
        await insertMigration(notedSource, "same");
        await noted.prepare(`INSERT INTO "sites" ("id") VALUES (?)`).bind("s").run();
        await notedSource.prepare(`INSERT INTO "sites" ("id") VALUES (?)`).bind("s").run();
        await noted.prepare(`INSERT INTO "notes" ("id", "site_id") VALUES (?, ?)`).bind("a", "s").run();
        await assert.rejects(
          () => noted.prepare(`INSERT INTO "notes" ("id", "site_id") VALUES (?, ?)`).bind("c", "missing").run(),
        );
        await notedSource.prepare(`INSERT INTO "notes" ("id", "site_id") VALUES (?, ?)`).bind("b", "s").run();
        await syncDatabaseContents(notedSource, noted, membership, "full", () => {});
        const rows = await noted.prepare(`SELECT "id", "site_id" FROM "notes"`).all<{ id: string; site_id: string }>();
        assert.deepEqual(rows.results, [{ id: "b", site_id: "s" }]);

        const swapped = createSqliteDatabase(join(directory, "swapped.sqlite"), Sqlite);
        const swapSource = createSqliteDatabase(join(directory, "swap-source.sqlite"), Sqlite);
        try {
          await applySchema(swapped, membership);
          await applySchema(swapSource, membership);
          await insertMigration(swapped, "same");
          await insertMigration(swapSource, "same");
          for (const database of [swapped, swapSource]) {
            await database.prepare(`INSERT INTO "sites" ("id") VALUES (?)`).bind("s1").run();
            await database.prepare(`INSERT INTO "sites" ("id") VALUES (?)`).bind("s2").run();
          }
          await swapped.prepare(`INSERT INTO "notes" ("id", "site_id") VALUES (?, ?)`).bind("a", "s1").run();
          await swapped.prepare(`INSERT INTO "notes" ("id", "site_id") VALUES (?, ?)`).bind("b", "s2").run();
          await swapSource.prepare(`INSERT INTO "notes" ("id", "site_id") VALUES (?, ?)`).bind("a", "s2").run();
          await swapSource.prepare(`INSERT INTO "notes" ("id", "site_id") VALUES (?, ?)`).bind("b", "s1").run();
          await syncDatabaseContents(swapSource, swapped, membership, "full", () => {});
          const swappedRows = await swapped.prepare(`SELECT "id", "site_id" FROM "notes" ORDER BY "id"`).all<{
            id: string;
            site_id: string;
          }>();
          assert.deepEqual(swappedRows.results, [
            { id: "a", site_id: "s2" },
            { id: "b", site_id: "s1" },
          ]);
        } finally {
          await swapped.close?.();
          await swapSource.close?.();
        }
      } finally {
        await noted.close?.();
        await notedSource.close?.();
      }

      const blocked = createSqliteDatabase(join(directory, "blocked.sqlite"), Sqlite);
      try {
        await applySchema(blocked, tables);
        await insertMigration(blocked, "same");
        await insertLabel(blocked, "keep", "alpha");
        await assert.rejects(
          () => syncDatabaseContents(source, blocked, tables, "incremental", () => {}, ["labels"]),
          /will not change/,
        );
        assert.deepEqual(await labels(blocked), [{ id: "keep", name: "alpha" }]);
      } finally {
        await blocked.close?.();
      }
    } finally {
      await source.close?.();
      await target.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("renames a referenced key before children point at the new value", async () => {
    const Sqlite = await loadSqliteConstructor();
    const directory = await mkdtemp(join(tmpdir(), "sitenera-sync-"));
    const tables = tableSchema.catalog([
      ...migrationTables,
      tableSchema.define("nodes", t => [
        t.string("id", 36).primary(),
        t.string("site_id", 36),
        t.string("key", 64),
        t.string("parent_key", 64).nullable(),
        t.unique(["site_id", "key"], "nodes_site_key_idx"),
        t.foreign(["site_id", "parent_key"], "nodes_parent_fk", "nodes", ["site_id", "key"]),
      ]),
    ]);
    const target = createSqliteDatabase(join(directory, "nodes.sqlite"), Sqlite);
    const source = createSqliteDatabase(join(directory, "nodes-source.sqlite"), Sqlite);
    try {
      await applySchema(target, tables);
      await applySchema(source, tables);
      await insertMigration(target, "same");
      await insertMigration(source, "same");
      await insertNode(target, "a", "home", null);
      await insertNode(target, "c", "child", "home");
      await assert.rejects(() => target.prepare(`UPDATE "nodes" SET "key" = ? WHERE "id" = ?`).bind("main", "a").run());
      await insertNode(source, "a", "main", null);
      await insertNode(source, "c", "child", "main");
      await syncDatabaseContents(source, target, tables, "full", () => {});
      assert.deepEqual(await nodes(target), [
        { id: "a", key: "main", parent_key: null },
        { id: "c", key: "child", parent_key: "main" },
      ]);

      const swapped = createSqliteDatabase(join(directory, "nodes-swapped.sqlite"), Sqlite);
      const swapSource = createSqliteDatabase(join(directory, "nodes-swap-source.sqlite"), Sqlite);
      try {
        await applySchema(swapped, tables);
        await applySchema(swapSource, tables);
        await insertMigration(swapped, "same");
        await insertMigration(swapSource, "same");
        await insertNode(swapped, "a", "home", null);
        await insertNode(swapped, "b", "main", null);
        await insertNode(swapped, "c", "child", "home");
        await insertNode(swapSource, "a", "main", null);
        await insertNode(swapSource, "b", "home", null);
        await insertNode(swapSource, "c", "child", "home");
        await syncDatabaseContents(swapSource, swapped, tables, "full", () => {});
        assert.deepEqual(await nodes(swapped), [
          { id: "a", key: "main", parent_key: null },
          { id: "b", key: "home", parent_key: null },
          { id: "c", key: "child", parent_key: "home" },
        ]);
      } finally {
        await swapped.close?.();
        await swapSource.close?.();
      }
    } finally {
      await target.close?.();
      await source.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("closes the S3 clients opened for file sync", async () => {
    let closed = 0;
    await closeOpenedStorage({
      close() {
        closed += 1;
      },
    });
    await closeOpenedStorage({});
    assert.equal(closed, 1);
    const storage = createS3Storage({
      endpoint: "http://127.0.0.1:3002",
      publicEndpoint: "http://127.0.0.1:3002",
      region: "us-east-1",
      bucket: "default",
      accessKeyId: "S3RVER",
      secretAccessKey: "S3RVER",
      forcePathStyle: true,
    });
    await closeOpenedStorage(storage);
    let released = 0;
    const closers = [async () => {
      released += 1;
    }];
    assert.equal(await releaseOnFailure(closers, async () => "ok"), "ok");
    assert.equal(released, 0);
    await assert.rejects(
      () => releaseOnFailure(closers, async () => {
        throw new Error("open failed");
      }),
      /open failed/,
    );
    assert.equal(released, 1);
    const order: string[] = [];
    await assert.rejects(
      () => releaseOnFailure([
        async () => {
          order.push("database");
        },
        async () => {
          order.push("storage");
          throw new Error("close failed");
        },
      ], async () => {
        throw new Error("open failed");
      }),
      /open failed/,
    );
    assert.deepEqual(order, ["storage", "database"]);
    let cleaned = false;
    await assert.rejects(
      () => withCleanup(async () => {
        throw new Error("write failed");
      }, async () => {
        cleaned = true;
        throw new Error("close failed");
      }),
      /write failed/,
    );
    assert.equal(cleaned, true);
    await assert.rejects(
      () => withCleanup(async () => undefined, async () => {
        throw new Error("close failed");
      }),
      /close failed/,
    );
  });

  it("deletes target files only after the source list is known", async () => {
    const fileCalls: string[] = [];
    await replaceFiles(sourceStorage(fileCalls), targetStorage(fileCalls), [{ key: "photo" }], "full", () => {});
    assert.deepEqual(fileCalls, ["get:photo", "put:photo", "delete:old"]);
    const hugeCalls: string[] = [];
    const huge = new Uint8Array(syncObjectByteLimit + 1);
    await assert.rejects(
      () => replaceFiles(oversizedStorage(huge, hugeCalls), targetStorage(hugeCalls), [{ key: "video" }], "full", () => {}),
      /video/,
    );
    assert.deepEqual(hugeCalls, ["get:video"]);
  });

  it("streams large local files as multipart uploads and aborts failed uploads", async () => {
    const total = syncObjectByteLimit + 1;
    const source = { async get(key: string) {
      let remaining = total;
      return { key, size: total, contentType: "video/mp4", body: new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!remaining) return controller.close();
          const length = Math.min(3 * 1024 * 1024, remaining);
          remaining -= length;
          controller.enqueue(new Uint8Array(length).fill(7));
        },
      }) };
    } } as ObjectStorage;
    const partSizes: number[] = [];
    let aborted = false;
    let completed = false;
    let fail = false;
    const target = {
      async createMultipart(_key: string, options: { contentType?: string }) { assert.equal(options.contentType, "video/mp4"); return { uploadId: "upload" }; },
      async uploadPart(_key: string, _uploadId: string, number: number, bytes: Uint8Array) {
        if (fail && number === 2) throw new Error("upload failed");
        assert.ok(bytes.every((byte) => byte === 7));
        partSizes.push(bytes.byteLength);
        return { etag: `etag-${number}` };
      },
      async completeMultipart(_key: string, _uploadId: string, parts: { partNumber: number; etag: string }[]) {
        assert.equal(parts.length, 5); completed = true; return {};
      },
      async abortMultipart() { aborted = true; },
    } as unknown as ObjectStorage;
    await replaceFiles(source, target, [{ key: "video", size: total }], "incremental", () => {});
    assert.deepEqual(partSizes, [8, 8, 8, 8].map((size) => size * 1024 * 1024).concat(1));
    assert.equal(completed, true);
    assert.equal(aborted, false);
    fail = true; completed = false;
    await assert.rejects(() => replaceFiles(source, target, [{ key: "video", size: total }], "incremental", () => {}), /upload failed/);
    assert.equal(aborted, true);
    assert.equal(completed, false);
  });

  it("rejects changed or truncated source objects before publishing them", async () => {
    const body = () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array([1])); controller.close(); } });
    const calls: string[] = [];
    const target = {
      async put() { calls.push("put"); return {}; },
      async createMultipart() { calls.push("create"); return { uploadId: "upload" }; },
      async uploadPart() { calls.push("part"); return { etag: "part" }; },
      async completeMultipart() { calls.push("complete"); return {}; },
      async abortMultipart() { calls.push("abort"); },
    } as unknown as ObjectStorage;
    const changed = { async get(key: string) { return { key, size: 1, etag: "new", body: body() }; } } as ObjectStorage;
    await assert.rejects(() => replaceFiles(changed, target, [{ key: "file", size: 1, etag: "old" }], "incremental", () => {}), /Source object changed/);
    assert.deepEqual(calls, []);
    const small = { async get(key: string) { return { key, size: 2, body: body() }; } } as ObjectStorage;
    await assert.rejects(() => replaceFiles(small, target, [{ key: "file", size: 2 }], "incremental", () => {}), /Source object size mismatch/);
    assert.deepEqual(calls, []);
    const large = { async get(key: string) { return { key, size: syncObjectByteLimit + 1, body: body() }; } } as ObjectStorage;
    await assert.rejects(() => replaceFiles(large, target, [{ key: "file", size: syncObjectByteLimit + 1 }], "incremental", () => {}), /Source object size mismatch/);
    assert.deepEqual(calls, ["create", "abort"]);
  });

  it("stops when a storage page repeats its cursor or keys", async () => {
    let cursors = 0;
    await assert.rejects(() => listStorageObjects({
      async list() {
        cursors += 1;
        return { objects: [], truncated: true, cursor: `page-${cursors}` };
      },
    }, false), /repeated cursor/);
    assert.equal(cursors, 1);
    let repeated = 0;
    await assert.rejects(() => listStorageObjects({
      async list() {
        repeated += 1;
        return { objects: [{ key: "photo", size: 1 }], truncated: true, cursor: `page-${repeated}` };
      },
    }, false), /repeated cursor/);
    assert.equal(repeated, 2);
  });
});

describe("sync command", () => {
  it("prints usage when arguments are missing outside a terminal", () => {
    const result = spawnSync(process.execPath, [
      "--import",
      "./apps/sitenera/tests/register-alias.mjs",
      "apps/sitenera/scripts/sync/command.ts",
    ], { cwd: projectRoot, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stderr}`, /Usage: npm run sync/);
  });
});

function shortTables() {
  return tableSchema.catalog([
    ...migrationTables,
    tableSchema.define("shorts", t => [
      t.string("id", 36).primary(),
      t.string("name", 4),
      t.unique(["name"], "shorts_name_idx"),
    ]),
  ]);
}

function flagTables() {
  return tableSchema.catalog([
    ...migrationTables,
    tableSchema.define("flags", t => [
      t.string("id", 36).primary(),
      t.string("scope", 64),
      t.integer("flag"),
      t.unique(["scope"], "flags_scope_idx", "flag = 1"),
    ]),
  ]);
}

function labelTables() {
  return tableSchema.catalog([
    ...migrationTables,
    tableSchema.define("labels", t => [
      t.string("id", 36).primary(),
      t.string("name", 64),
      t.unique(["name"], "labels_name_idx"),
    ]),
  ]);
}

async function insertNode(database: Database, id: string, key: string, parentKey: string | null) {
  await database.prepare(`INSERT INTO "nodes" ("id", "site_id", "key", "parent_key") VALUES (?, ?, ?, ?)`).bind(id, "s", key, parentKey).run();
}

async function nodes(database: Database) {
  const result = await database.prepare(`SELECT "id", "key", "parent_key" FROM "nodes" ORDER BY "id"`).all<{
    id: string;
    key: string;
    parent_key: string | null;
  }>();
  return result.results;
}

async function insertLabel(database: Database, id: string, name: string) {
  await database.prepare(`INSERT INTO "labels" ("id", "name") VALUES (?, ?)`).bind(id, name).run();
}

async function labels(database: Database) {
  const result = await database.prepare(`SELECT "id", "name" FROM "labels" ORDER BY "id"`).all<{
    id: string;
    name: string;
  }>();
  return result.results;
}

function sampleTables() {
  return tableSchema.catalog([
    ...migrationTables,
    tableSchema.define("admin_accounts", t => [
      t.string("id", 36).primary(),
    ]),
    tableSchema.define("admin_sessions", t => [
      t.string("id", 36).primary(),
      t.string("account_id", 36),
      t.foreign(["account_id"], "admin_sessions_account_id_fk", "admin_accounts", ["id"]),
    ]),
    tableSchema.define("folders", t => [
      t.string("id", 36).primary(),
      t.string("parent_id", 36).nullable(),
      t.foreign(["parent_id"], "folders_parent_fk", "folders", ["id"]),
    ]),
  ]);
}

async function applySchema(database: Database, tables: ReturnType<typeof sampleTables>) {
  const statements = renderSqlSchema(tables).split(";").map((statement) => statement.trim()).filter(Boolean);
  for (const statement of statements) await database.prepare(statement).run();
}

async function insertMigration(database: Database, checksum: string) {
  await database.prepare(
    `DELETE FROM "database_migration_records"`,
  ).run();
  await database.prepare(
    `INSERT INTO "database_migration_records" ("version", "name", "checksum", "execution_ms", "applied_at") VALUES (?, ?, ?, ?, ?)`,
  ).bind("0000", "initial", checksum, 1, "2020-01-01T00:00:00.000Z").run();
}

async function insertAccount(database: Database, id: string) {
  await database.prepare(`INSERT INTO "admin_accounts" ("id") VALUES (?)`).bind(id).run();
}

async function insertSession(database: Database, id: string, accountId: string) {
  await database.prepare(`INSERT INTO "admin_sessions" ("id", "account_id") VALUES (?, ?)`).bind(id, accountId).run();
}

async function insertFolder(database: Database, id: string, parentId: string | null) {
  await database.prepare(`INSERT INTO "folders" ("id", "parent_id") VALUES (?, ?)`).bind(id, parentId).run();
}

async function ids(database: Database, table: string) {
  const result = await database.prepare(`SELECT "id" FROM "${table}" ORDER BY "id"`).all<{ id: string }>();
  return result.results.map((row) => row.id);
}

async function folders(database: Database) {
  const result = await database.prepare(`SELECT "id", "parent_id" FROM "folders" ORDER BY "id" DESC`).all<{
    id: string;
    parent_id: string | null;
  }>();
  return result.results;
}

function sourceStorage(calls: string[]): ObjectStorage {
  return {
    async list() {
      return { objects: [], truncated: false };
    },
    async get(key) {
      calls.push(`get:${key}`);
      return {
        key,
        body: bytesStream(new Uint8Array([1])),
        contentType: "image/png",
      } satisfies StorageObject;
    },
    async put() {
      return {};
    },
    async delete() {},
  };
}

function targetStorage(calls: string[]): ObjectStorage {
  return {
    async list() {
      return { objects: [{ key: "old", size: 1 }], truncated: false };
    },
    async get() {
      return null;
    },
    async put(key) {
      calls.push(`put:${key}`);
      return {};
    },
    async delete(key) {
      calls.push(`delete:${key}`);
    },
  };
}

function oversizedStorage(bytes: Uint8Array, calls: string[]): ObjectStorage {
  return {
    async list() {
      return { objects: [], truncated: false };
    },
    async get(key) {
      calls.push(`get:${key}`);
      return { key, body: bytesStream(bytes) };
    },
    async put() {
      return {};
    },
    async delete() {},
  };
}

function bytesStream(bytes: Uint8Array) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}
