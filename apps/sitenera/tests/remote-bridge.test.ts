import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { openCache } from "@platform/cache/index.ts";
import { runCacheCommand } from "@platform/cache/clear.ts";
import { openCoordination } from "@platform/coordination/index.ts";
import { isDatabaseConstraintError } from "@platform/database/error.ts";
import { withRemoteDatabaseDialect } from "@platform/database/remote.ts";
import { orm } from "@platform/database/builder.ts";
import { openDatabase } from "@platform/database/index.ts";
import { openQueue } from "@platform/queue/index.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCryptoService } from "@service/common/crypto/service.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import {
  buildCanonicalPayload,
  HEADER_CONTENT_SHA256,
  HEADER_NONCE,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  INTERNAL_BRIDGE_PATH,
  opsAccessConfigKey,
} from "@service/common/bridge/index.ts";
import { callRemoteJson } from "@platform/remote/client.ts";
import { handleServiceRequest } from "@sitenera/service/gateway.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { shouldStartBackgroundLoop } from "@sitenera/service/background.ts";
import { readServiceHost, type ServiceHost } from "@platform/service/host.ts";
import { resolveServiceAppContext } from "@sitenera/service/scope.ts";
import { openObjectStorage } from "@platform/storage/index.ts";
import type { ObjectStorage } from "@service/common/storage/contracts.ts";
import { buildSuitePlan, probeRemoteBridge, stopSuiteChildren } from "../scripts/dev/suite.ts";

const TEST_OPS_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef";

function createInMemoryObjectStorage(): ObjectStorage {
  const objects = new Map<
    string,
    { bytes: Uint8Array; contentType?: string; etag: string }
  >();
  const multiparts = new Map<
    string,
    { key: string; contentType?: string; parts: Map<number, Uint8Array> }
  >();

  return {
    capabilities: () => ({
      signedPut: true,
      signedUploadPart: true,
      signedGet: true,
    }),
    async get(key) {
      if (key === "null-body") return { key, body: null, size: 0 };
      const item = objects.get(key);
      if (!item) return null;
      const copy = new Uint8Array(item.bytes);
      return {
        key,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        }),
        size: copy.byteLength,
        ...(item.contentType ? { contentType: item.contentType } : {}),
        etag: item.etag,
      };
    },
    async put(key, value, options) {
      const bytes =
        value === null
          ? new Uint8Array(0)
          : new Uint8Array(await new Response(value).arrayBuffer());
      const etag = `"etag-${bytes.byteLength}"`;
      objects.set(key, {
        bytes,
        ...(options?.contentType ? { contentType: options.contentType } : {}),
        etag,
      });
      return { etag };
    },
    async delete(key) {
      objects.delete(key);
    },
    async list(options) {
      const prefix = options?.prefix ?? "";
      const matched = [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => ({ key: k, size: v.bytes.byteLength, etag: v.etag }));
      return { objects: matched, truncated: false };
    },
    async createMultipart(key, options) {
      const uploadId = `mp-${crypto.randomUUID()}`;
      multiparts.set(uploadId, {
        key,
        ...(options?.contentType ? { contentType: options.contentType } : {}),
        parts: new Map(),
      });
      return { uploadId };
    },
    async uploadPart(_key, uploadId, partNumber, value) {
      const mp = multiparts.get(uploadId);
      if (!mp) throw new Error("Multipart upload not found");
      const bytes = new Uint8Array(await new Response(value).arrayBuffer());
      mp.parts.set(partNumber, bytes);
      return { etag: `"part-${partNumber}"` };
    },
    async completeMultipart(key, uploadId, parts) {
      const mp = multiparts.get(uploadId);
      if (!mp) throw new Error("Multipart upload not found");
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (const p of parts) {
        const partBytes = mp.parts.get(p.partNumber);
        if (!partBytes) throw new Error(`Missing part ${p.partNumber}`);
        chunks.push(partBytes);
        total += partBytes.byteLength;
      }
      const combined = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      multiparts.delete(uploadId);
      const etag = `"mp-etag-${total}"`;
      objects.set(key, {
        bytes: combined,
        ...(mp.contentType ? { contentType: mp.contentType } : {}),
        etag,
      });
      return { etag };
    },
    async abortMultipart(_key, uploadId) {
      multiparts.delete(uploadId);
    },
    async signPut(key, expiresInSeconds) {
      return {
        method: "PUT",
        url: `https://storage.example.com/${key}?exp=${expiresInSeconds}`,
      };
    },
    async signUploadPart(key, uploadId, partNumber, expiresInSeconds) {
      return {
        method: "PUT",
        url: `https://storage.example.com/${key}?uploadId=${uploadId}&partNumber=${partNumber}&exp=${expiresInSeconds}`,
      };
    },
    async signGet(key, expiresInSeconds) {
      return {
        method: "GET",
        url: `https://storage.example.com/${key}?exp=${expiresInSeconds}`,
      };
    },
  };
}

describe("Internal Bridge Gateway & Security", () => {
  it("fails closed with 404 when OPS_KEY is missing, short, or self-looping, and returns 405 for GET", async () => {
    assert.equal(INTERNAL_BRIDGE_PATH, "/_/internal/bridge/exec");
    const tempDir = await mkdtemp(join(tmpdir(), "sitenera-bridge-sec-"));
    try {
      const body = JSON.stringify({ ping: true });
      const request = new Request(`https://service.example.com${INTERNAL_BRIDGE_PATH}`, {
        method: "POST",
        body,
      });

      const noKeyHost: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: {
          DATABASE_FILE: join(tempDir, "db.sqlite"),
          CACHE_DIR: join(tempDir, "cache"),
        },
      };
      const resNoKey = await handleServiceRequest(request.clone(), noKeyHost);
      assert.equal(resNoKey.status, 404);

      const shortKeyHost: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: {
          OPS_KEY: "too-short",
          DATABASE_FILE: join(tempDir, "db.sqlite"),
          CACHE_DIR: join(tempDir, "cache"),
        },
      };
      const resShortKey = await handleServiceRequest(request.clone(), shortKeyHost);
      assert.equal(resShortKey.status, 404);

      const proxyHost: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: {
          OPS_KEY: TEST_OPS_KEY,
          SERVICE_REMOTE_PROXY: "true",
          REMOTE_SERVICE_ORIGIN: "https://service.example.com",
        },
      };
      const resProxy = await handleServiceRequest(request.clone(), proxyHost);
      assert.equal(resProxy.status, 404);

      const validHost: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: {
          OPS_KEY: TEST_OPS_KEY,
          DATABASE_FILE: join(tempDir, "db.sqlite"),
          CACHE_DIR: join(tempDir, "cache"),
        },
      };
      const resGet = await handleServiceRequest(
        new Request(`https://service.example.com${INTERNAL_BRIDGE_PATH}`, {
          method: "GET",
        }),
        validHost,
      );
      assert.equal(resGet.status, 405);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("enforces HMAC-SHA256 signature, 60s clock window, SHA-256 body hash, and Nonce anti-replay", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "sitenera-bridge-hmac-"));
    try {
      const host: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: {
          OPS_KEY: TEST_OPS_KEY,
          DATABASE_FILE: join(tempDir, "db.sqlite"),
          CACHE_DIR: join(tempDir, "cache"),
        },
      };

      const bodyBytes = new TextEncoder().encode(
        JSON.stringify({ ping: true }),
      );
      const signer = createCryptoService({ opsKey: TEST_OPS_KEY });
      const contentSha256 = await signer.sha256(bodyBytes);
      const timestamp = String(Date.now());
      const nonce = crypto.randomUUID();
      const signature = await signer.sign(
        buildCanonicalPayload({
          method: "POST",
          path: INTERNAL_BRIDGE_PATH,
          timestamp,
          nonce,
          contentSha256,
        }),
      );

      const validReq = new Request(
        `https://service.example.com${INTERNAL_BRIDGE_PATH}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [HEADER_TIMESTAMP]: timestamp,
            [HEADER_NONCE]: nonce,
            [HEADER_CONTENT_SHA256]: contentSha256,
            [HEADER_SIGNATURE]: signature,
          },
          body: bodyBytes,
        },
      );
      const concurrent = await Promise.all([
        handleServiceRequest(validReq.clone(), host),
        handleServiceRequest(validReq.clone(), host),
      ]);
      assert.deepEqual(concurrent.map((response) => response.status).sort(), [200, 401]);

      const replayRes = await handleServiceRequest(validReq.clone(), host);
      assert.equal(replayRes.status, 401);
      const replayJson = (await replayRes.json()) as {
        data: null;
        error: { code: string };
      };
      assert.equal(replayJson.data, null);
      assert.equal(replayJson.error.code, "bridge_replay_detected");

      const oldTs = String(Date.now() - 120_000);
      const oldNonce = crypto.randomUUID();
      const oldSig = await signer.sign(
        buildCanonicalPayload({
          method: "POST",
          path: INTERNAL_BRIDGE_PATH,
          timestamp: oldTs,
          nonce: oldNonce,
          contentSha256,
        }),
      );
      const expiredRes = await handleServiceRequest(
        new Request(`https://service.example.com${INTERNAL_BRIDGE_PATH}`, {
          method: "POST",
          headers: {
            [HEADER_TIMESTAMP]: oldTs,
            [HEADER_NONCE]: oldNonce,
            [HEADER_CONTENT_SHA256]: contentSha256,
            [HEADER_SIGNATURE]: oldSig,
          },
          body: bodyBytes,
        }),
        host,
      );
      assert.equal(expiredRes.status, 401);

      const tamperedBytes = new TextEncoder().encode(
        JSON.stringify({ capability: "cache", steps: [{ method: "list" }] }),
      );
      const tamperedNonce = crypto.randomUUID();
      const tamperedSignature = await signer.sign(buildCanonicalPayload({
        method: "POST", path: INTERNAL_BRIDGE_PATH, timestamp,
        nonce: tamperedNonce, contentSha256,
      }));
      const tamperedRes = await handleServiceRequest(
        new Request(`https://service.example.com${INTERNAL_BRIDGE_PATH}`, {
          method: "POST",
          headers: {
            [HEADER_TIMESTAMP]: timestamp,
            [HEADER_NONCE]: tamperedNonce,
            [HEADER_CONTENT_SHA256]: contentSha256,
            [HEADER_SIGNATURE]: tamperedSignature,
          },
          body: tamperedBytes,
        }),
        host,
      );
      assert.equal(tamperedRes.status, 401);
      assert.equal((await tamperedRes.json() as { error: { code: string } }).error.code, "bridge_body_hash_mismatch");

      let pulled = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(1024));
          if (pulled === 128) controller.close();
        },
      });
      const unauthenticated = new Request(`https://service.example.com${INTERNAL_BRIDGE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          [HEADER_TIMESTAMP]: timestamp,
          [HEADER_NONCE]: crypto.randomUUID(),
          [HEADER_CONTENT_SHA256]: contentSha256,
          [HEADER_SIGNATURE]: "00".repeat(32),
        },
        body: stream,
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      const denied = await handleServiceRequest(unauthenticated, host);
      assert.equal(denied.status, 401);
      assert.equal((await denied.json() as { error: { code: string } }).error.code, "bridge_invalid_signature");
      assert.ok(pulled <= 3, `Unauthenticated stream was consumed: ${pulled} chunks`);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps the remote bridge closed after an admin exists until OPS access is enabled", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "sitenera-bridge-ops-"));
    try {
      const environment = {
        OPS_KEY: TEST_OPS_KEY,
        DATABASE_FILE: join(tempDir, "db.sqlite"),
        CACHE_DIR: join(tempDir, "cache"),
      };
      const host: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment,
      };
      const app = resolveServiceAppContext(host);
      const database = await app.database();
      for (const statement of renderSqlSchema(applicationDatabaseSchema)
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const signer = createCryptoService({ opsKey: TEST_OPS_KEY });
      const ping = async (active = signer, target = host) => {
        const bodyBytes = new TextEncoder().encode(JSON.stringify({ ping: true }));
        const contentSha256 = await active.sha256(bodyBytes);
        const timestamp = String(Date.now());
        const nonce = crypto.randomUUID();
        const signature = await active.sign(
          buildCanonicalPayload({
            method: "POST",
            path: INTERNAL_BRIDGE_PATH,
            timestamp,
            nonce,
            contentSha256,
          }),
        );
        return handleServiceRequest(
          new Request(`https://service.example.com${INTERNAL_BRIDGE_PATH}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              [HEADER_TIMESTAMP]: timestamp,
              [HEADER_NONCE]: nonce,
              [HEADER_CONTENT_SHA256]: contentSha256,
              [HEADER_SIGNATURE]: signature,
            },
            body: bodyBytes,
          }),
          target,
        );
      };

      assert.equal((await ping()).status, 200);

      const config = await app.config();
      await config.set(opsAccessConfigKey, { value: false, visibility: "private" }, "test");
      const closedWithoutAdmin = await ping();
      assert.equal(closedWithoutAdmin.status, 404);
      assert.equal(((await closedWithoutAdmin.json()) as { error: { code: string } }).error.code, "route_not_found");
      await config.delete(opsAccessConfigKey, "test");
      assert.equal((await ping()).status, 200);

      const now = new Date().toISOString();
      await database
        .prepare(
          "insert into admin_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, null, ?, ?, 'active', null, ?, ?)",
        )
        .bind(crypto.randomUUID(), "owner", "Owner", "hash", now, now)
        .run();
      const closed = await ping();
      assert.equal(closed.status, 404);
      assert.equal(((await closed.json()) as { error: { code: string } }).error.code, "route_not_found");

      await (await app.config()).set(opsAccessConfigKey, { value: true, visibility: "private" }, "test");
      assert.equal((await ping()).status, 200);

      await (await app.config()).set(
        opsAccessConfigKey,
        { value: { enabled: true }, visibility: "private" },
        "test",
      );
      assert.equal((await ping()).status, 200);

      const storedKey = `ops-${"ab".repeat(16)}`;
      const storedSigner = createCryptoService({ opsKey: storedKey });
      await (await app.config()).set(
        opsAccessConfigKey,
        { value: { enabled: true, key: storedKey }, visibility: "private" },
        "test",
      );
      const envSigned = await ping();
      assert.equal(envSigned.status, 401);
      assert.equal(((await envSigned.json()) as { error: { code: string } }).error.code, "bridge_invalid_signature");
      assert.equal((await ping(storedSigner)).status, 200);

      const configOnlyHost: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: {
          APP_KEY: TEST_OPS_KEY,
          DATABASE_FILE: environment.DATABASE_FILE,
          CACHE_DIR: join(tempDir, "cache-config-key"),
        },
      };
      const configOnly = await ping(storedSigner, configOnlyHost);
      assert.equal(configOnly.status, 200);

      await (await app.config()).set(
        opsAccessConfigKey,
        { value: { enabled: false, key: storedKey }, visibility: "private" },
        "test",
      );
      const closedAgain = await ping(storedSigner);
      assert.equal(closedAgain.status, 404);
      assert.equal(((await closedAgain.json()) as { error: { code: string } }).error.code, "route_not_found");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("reconstructs bridge failures and capability exceptions", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "sitenera-bridge-error-"));
    try {
      const remoteHost: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: {
          OPS_KEY: TEST_OPS_KEY,
          DATABASE_FILE: join(tempDir, "db.sqlite"),
          CACHE_DIR: join(tempDir, "cache"),
        },
      };
      const bridgeFetch: typeof fetch = async (input, init) =>
        handleServiceRequest(new Request(input, init), remoteHost);
      await assert.rejects(
        () => callRemoteJson({
          OPS_KEY: "ffffffffffffffffffffffffffffffffffffffffffffffff",
          REMOTE_SERVICE_ORIGIN: "https://service.example.com",
          __REMOTE_BRIDGE_FETCH__: bridgeFetch,
        }, { ping: true }),
        (error: unknown) => {
          assert.ok(error instanceof ServiceFailure);
          assert.equal(error.status, 401);
          assert.equal(error.code, "bridge_invalid_signature");
          assert.equal(error.message, "Invalid bridge HMAC signature");
          assert.equal(error.details, undefined);
          assert.equal(typeof error.requestId, "string");
          assert.ok(error.requestId);
          return true;
        },
      );

      await assert.rejects(
        () => callRemoteJson({
          OPS_KEY: TEST_OPS_KEY,
          REMOTE_SERVICE_ORIGIN: "https://service.example.com",
          __REMOTE_BRIDGE_FETCH__: bridgeFetch,
        }, {
          capability: "cache",
          steps: [{ method: "get", property: "names", args: ["k"] }],
        }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error instanceof ServiceFailure, false);
          assert.equal(error.name, "BridgeCallError");
          assert.equal(error.message, "Invalid capability call");
          return true;
        },
      );

      await assert.rejects(
        () => callRemoteJson({
          OPS_KEY: TEST_OPS_KEY,
          REMOTE_SERVICE_ORIGIN: "https://service.example.com",
          __REMOTE_BRIDGE_FETCH__: bridgeFetch,
        }, { capability: "cache", steps: [{ method: "missing", args: [] }] }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error instanceof ServiceFailure, false);
          assert.equal(error.name, "BridgeCallError");
          assert.match(error.message, /Unknown capability method: cache\.missing/);
          return true;
        },
      );

      for (const status of [200, 400]) {
        await assert.rejects(() => callRemoteJson({
          OPS_KEY: TEST_OPS_KEY,
          REMOTE_SERVICE_ORIGIN: "https://service.example.com",
          __REMOTE_BRIDGE_FETCH__: async () => Response.json(status === 200
            ? { ok: true, result: "old" }
            : { ok: false, error: { code: "old", message: "old" } }, { status }),
        }, { ping: true }), /Invalid remote bridge response/);
      }

      await assert.rejects(
        () => callRemoteJson({
          OPS_KEY: TEST_OPS_KEY,
          REMOTE_SERVICE_ORIGIN: "https://service.example.com",
          __REMOTE_BRIDGE_FETCH__: async () => Response.json({
            data: null,
            error: {
              code: "email_invalid",
              message: "Bad email",
              details: { name: "ServiceFailure" },
            },
            meta: { requestId: "req-empty" },
          }, { status: 400 }),
        }, { ping: true }),
        (error: unknown) => {
          assert.ok(error instanceof ServiceFailure);
          assert.equal(error.status, 400);
          assert.equal(error.code, "email_invalid");
          assert.equal(error.message, "Bad email");
          assert.equal(error.details, undefined);
          assert.equal(error.requestId, "req-empty");
          return true;
        },
      );

      await assert.rejects(
        () => callRemoteJson({
          OPS_KEY: TEST_OPS_KEY,
          REMOTE_SERVICE_ORIGIN: "https://service.example.com",
          __REMOTE_BRIDGE_FETCH__: async () => Response.json({
            data: null,
            error: {
              code: "email_invalid",
              message: "Bad email",
              details: { name: "ServiceFailure", failure: { field: "to" } },
            },
            meta: { requestId: "req-field" },
          }, { status: 400 }),
        }, { ping: true }),
        (error: unknown) => {
          assert.ok(error instanceof ServiceFailure);
          assert.equal(error.status, 400);
          assert.equal(error.code, "email_invalid");
          assert.deepEqual(error.details, { field: "to" });
          assert.equal(error.requestId, "req-field");
          return true;
        },
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("Remote Platform Drivers End-to-End", () => {
  it("bridges Database (including NamedDatabases & DatabaseConstraintError), Cache, Coordination, Queue, and Storage", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "sitenera-bridge-e2e-"));
    try {
      const remoteEnv: Record<string, unknown> = {
        APP_NAME: "sitenera-prod",
        OPS_KEY: TEST_OPS_KEY,
        DATABASE_FILE: join(tempDir, "default.sqlite"),
        DATABASE_NAMES: "analytics",
        DATABASE_ANALYTICS_DRIVER: "sqlite",
        DATABASE_ANALYTICS_FILE: join(tempDir, "analytics.sqlite"),
        CACHE_DIR: join(tempDir, "cache"),
        STORAGE_ORIGIN: "http://localhost:3002",
        S3_ENDPOINT: "http://localhost:3002",
        S3_REGION: "us-east-1",
        S3_BUCKET: "default",
        S3_ACCESS_KEY_ID: "S3RVER",
        S3_SECRET_ACCESS_KEY: "S3RVER",
        S3_FORCE_PATH_STYLE: "true",
      };

      const remoteHost: ServiceHost = {
        deployment: "standalone",
        mode: "test",
        environment: remoteEnv,
      };

      const memStorage = createInMemoryObjectStorage();
      remoteEnv.__OBJECT_STORAGE__ = memStorage;
      const remoteApp = resolveServiceAppContext(remoteHost);

      const bridgeFetch: typeof fetch = async (input, init) => {
        const req = new Request(input, init);
        return handleServiceRequest(req, remoteHost);
      };

      const localProxyEnv: Record<string, unknown> = {
        OPS_KEY: TEST_OPS_KEY,
        SERVICE_REMOTE_PROXY: "true",
        REMOTE_SERVICE_ORIGIN: "https://prod.example.com",
        __REMOTE_BRIDGE_FETCH__: bridgeFetch,
      };

      const ping = await probeRemoteBridge(localProxyEnv);
      assert.equal(ping.deployment, "standalone");
      assert.equal(ping.appName, "sitenera-prod");
      assert.equal(ping.publicStorageBase, "http://localhost:3002/default");
      assert.deepEqual(ping.databases, ["default", "analytics"]);

      const openedDb = await openDatabase("workers", localProxyEnv);
      assert.deepEqual(openedDb.databases.names, ["analytics"]);

      await openedDb.database
        .prepare(
          "create table users (id text primary key, email text not null unique)",
        )
        .run();

      const batchResults = await openedDb.database.batch([
        openedDb.database
          .prepare("insert into users (id, email) values (?, ?)")
          .bind("u1", "alice@example.com"),
        openedDb.database
          .prepare("insert into users (id, email) values (?, ?)")
          .bind("u2", "bob@example.com"),
      ]);
      assert.equal(batchResults.length, 2);
      assert.equal(batchResults[0]?.rowsWritten, 1);

      const user = await openedDb.database
        .prepare("select id, email from users where id = ?")
        .bind("u1")
        .first<{ id: string; email: string }>();
      assert.deepEqual(user, { id: "u1", email: "alice@example.com" });

      const migrationDatabase = await withRemoteDatabaseDialect(openedDb.database, localProxyEnv);
      assert.equal(migrationDatabase.dialect, "sqlite");
      const users = orm(migrationDatabase).table("users");
      assert.deepEqual(await users.select("id").where("id", "u1").first(), { id: "u1" });

      const allUsers = await openedDb.database
        .prepare("select id from users order by id")
        .all<{ id: string }>();
      assert.deepEqual(allUsers.results, [{ id: "u1" }, { id: "u2" }]);

      await assert.rejects(
        () => openedDb.database.prepare("select * from missing_table").all(),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.name, "SqliteError");
          assert.match(error.message, /missing_table/);
          assert.equal((error as { code?: string }).code, "SQLITE_ERROR");
          return true;
        },
      );

      await assert.rejects(
        () =>
          openedDb.database
            .prepare("insert into users (id, email) values (?, ?)")
            .bind("u3", "alice@example.com")
            .run(),
        (error: unknown) => {
          assert.equal(isDatabaseConstraintError(error, "unique", "users"), true);
          return true;
        },
      );

      const analyticsDb = openedDb.databases.get("analytics");
      await analyticsDb
        .prepare("create table events (name text primary key)")
        .run();
      await analyticsDb
        .prepare("insert into events (name) values (?)")
        .bind("page_view")
        .run();
      const evt = await analyticsDb
        .prepare("select name from events where name = ?")
        .bind("page_view")
        .first<{ name: string }>();
      assert.deepEqual(evt, { name: "page_view" });

      await assert.rejects(
        () =>
          openedDb.database.batch([
            analyticsDb.prepare("select name from events"),
          ]),
        /Database batch received a statement from another adapter/,
      );

      await analyticsDb.close?.();
      await assert.rejects(
        () => analyticsDb.prepare("select name from events").first(),
        /not open/,
      );

      // 3. Cache: get, put, delete, and clear
      const cache = await openCache("workers", localProxyEnv);
      assert.equal(await cache.get("k1"), null);
      await cache.put("k1", "v1", { expirationTtl: 60 });
      assert.equal(await cache.get("k1"), "v1");
      await cache.delete("k1");
      assert.equal(await cache.get("k1"), null);

      await cache.put("k2", "v2");
      await cache.put("k3", "v3");
      const cleared = await runCacheCommand({
        action: "clear",
        deployment: "workers",
        environment: localProxyEnv,
      });
      assert.deepEqual(cleared, { removed: 2 });
      assert.equal(await cache.get("k2"), null);

      const coordination = await openCoordination("workers", localProxyEnv);
      await assert.rejects(
        () => coordination.claim("", 30_000),
        /Invalid coordination resource name/,
      );
      await assert.rejects(
        () => coordination.claim("lock:job-1", 0),
        /Invalid coordination claim TTL/,
      );
      assert.equal(await coordination.claim("lock:job-1", 30_000), true);
      assert.equal(await coordination.claim("lock:job-1", 30_000), false);
      const diag = await coordination.diagnostics();
      assert.equal(diag.claimSuccesses >= 1, true);
      assert.equal(diag.claimConflicts >= 1, true);

      assert.equal(
        shouldStartBackgroundLoop({
          mode: "test",
          deployment: "standalone",
          environment: localProxyEnv,
        }),
        false,
      );
      const queue = await openQueue("workers", localProxyEnv, []);
      assert.equal(queue.startConsumers, undefined);

      const storage = await openObjectStorage("workers", localProxyEnv);
      const caps = await storage.capabilities?.();
      assert.deepEqual(caps, {
        signedPut: true,
        signedUploadPart: true,
        signedGet: true,
      });

      assert.equal(await storage.get("missing.bin"), null);
      const nullBody = await storage.get("null-body");
      assert.ok(nullBody);
      assert.equal(nullBody.body, null);
      assert.equal(nullBody.size, 0);
      assert.equal(nullBody.etag, undefined);

      const payloadBytes = new Uint8Array([1, 2, 3, 4, 250, 251, 252, 255]);
      const putRes = await storage.put("dir/test.bin", payloadBytes, {
        contentType: "application/octet-stream",
      });
      assert.equal(putRes.etag, '"etag-8"');

      const downloaded = await storage.get("dir/test.bin");
      assert.ok(downloaded);
      assert.equal(downloaded.size, 8);
      assert.equal(downloaded.contentType, "application/octet-stream");
      const readBytes = new Uint8Array(
        await new Response(downloaded.body).arrayBuffer(),
      );
      assert.deepEqual([...readBytes], [...payloadBytes]);

      const listed = await storage.list({ prefix: "dir/" });
      assert.equal(listed.objects.length, 1);
      assert.equal(listed.objects[0]?.key, "dir/test.bin");

      const mp = await storage.createMultipart!("dir/large.bin", {
        contentType: "application/octet-stream",
      });
      const p1 = await storage.uploadPart!(
        "dir/large.bin",
        mp.uploadId,
        1,
        new Uint8Array([10, 20]),
      );
      const p2 = await storage.uploadPart!(
        "dir/large.bin",
        mp.uploadId,
        2,
        new Uint8Array([30, 40, 50]),
      );
      await storage.completeMultipart!("dir/large.bin", mp.uploadId, [
        { partNumber: 1, etag: p1.etag },
        { partNumber: 2, etag: p2.etag },
      ]);
      const mpObj = await storage.get("dir/large.bin");
      assert.ok(mpObj);
      const mpBytes = new Uint8Array(await new Response(mpObj.body).arrayBuffer());
      assert.deepEqual([...mpBytes], [10, 20, 30, 40, 50]);

      await storage.delete("dir/test.bin");
      assert.equal(await storage.get("dir/test.bin"), null);

      const closeable = await remoteApp.database();
      await closeable.close?.();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("Dev & Ops Full-Stack Suite Orchestrator Plan", () => {
  it("waits for the previous dev suite to finish stopping before taking over", { timeout: 10_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), "sitenera-restart-"));
    const cwd = fileURLToPath(new URL("../../..", import.meta.url));
    const first = spawn(process.execPath, ["--input-type=module", "--eval", `
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      import { replaceDevSuite } from "./apps/sitenera/scripts/dev/restart.ts";
      const root = process.argv[1];
      await replaceDevSuite(root, () => setTimeout(() => {
        writeFileSync(join(root, "stopped"), "");
        process.exit(0);
      }, 150));
      console.log("ready");
      setInterval(() => {}, 1000);
    `, root], { cwd, stdio: ["ignore", "pipe", "inherit"] });
    const firstExit = once(first, "exit");
    try {
      await readUntil(first, "ready");
      const next = spawn(process.execPath, ["--input-type=module", "--eval", `
        import { accessSync } from "node:fs";
        import { join } from "node:path";
        import { stopPreviousDevSuite } from "./apps/sitenera/scripts/dev/restart.ts";
        const root = process.argv[1];
        await stopPreviousDevSuite(root);
        accessSync(join(root, "stopped"));
      `, root], { cwd, stdio: "inherit" });
      assert.deepEqual(await once(next, "exit"), [0, null]);
      assert.deepEqual(await firstExit, [0, null]);
    } finally {
      if (first.exitCode === null && first.signalCode === null) first.kill("SIGKILL");
      await rm(root, { recursive: true, force: true });
    }
  });

  it("force-stops a frozen dev suite and leaves another workspace running", {
    skip: process.platform === "win32" || spawnSync("lsof", ["-v"]).error !== undefined,
    timeout: 25_000,
  }, async (t) => {
    const processList = spawnSync("ps", [
      "-axww", "-o", "pid=,ppid=,pgid=,uid=,state=,lstart=,command=",
    ], { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"], timeout: 3_000 });
    const errorCode = (processList.error as NodeJS.ErrnoException | undefined)?.code;
    if (errorCode === "EPERM" || errorCode === "EACCES" ||
      (processList.status !== 0 && /operation not permitted|permission denied/i.test(processList.stderr ?? ""))) {
      t.skip("The environment blocks process enumeration with ps");
      return;
    }

    const directory = await mkdtemp(join(tmpdir(), "sitenera-force-restart-"));
    const restartModule = JSON.stringify(new URL("../scripts/dev/restart.ts", import.meta.url).href);
    const supervisors = [];
    const servicePids: number[] = [];
    try {
      for (const name of ["first", "other"]) {
        const root = join(directory, name);
        await mkdir(join(root, "apps/sitenera/scripts/dev"), { recursive: true });
        await mkdir(join(root, "apps/sitenera/tests"), { recursive: true });
        await mkdir(join(root, "apps/admin/scripts"), { recursive: true });
        await writeFile(join(root, "apps/sitenera/tests/register-alias.mjs"), "");
        await writeFile(join(root, "apps/admin/scripts/dev.mjs"), "setInterval(() => {}, 1000);");
        await writeFile(join(root, "apps/sitenera/scripts/dev/command.ts"), `
          import { spawn } from "node:child_process";
          import { replaceDevSuite } from ${restartModule};
          await replaceDevSuite(process.cwd(), () => process.exit(0));
          const child = spawn(process.execPath, ["apps/admin/scripts/dev.mjs", "standalone"], {
            detached: true,
            stdio: "ignore",
          });
          console.log(child.pid);
        `);
        const supervisor = spawn(process.execPath, [
          "--import", "./apps/sitenera/tests/register-alias.mjs",
          "apps/sitenera/scripts/dev/command.ts", "dev", "standalone",
        ], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
        supervisors.push(supervisor);
        const pid = Number((await readUntil(supervisor, "\n")).trim());
        assert.ok(Number.isSafeInteger(pid) && pid > 1);
        servicePids.push(pid);
      }

      const [first, other] = supervisors;
      const stopped = once(first, "exit");
      assert.equal(first.kill("SIGSTOP"), true);
      const next = spawn(process.execPath, ["--input-type=module", "--eval", `
        import { replaceDevSuite, stopPreviousDevSuite } from ${restartModule};
        await stopPreviousDevSuite(process.cwd());
        await replaceDevSuite(process.cwd(), () => process.exit(0));
      `], { cwd: join(directory, "first"), stdio: "inherit" });
      assert.deepEqual(await once(next, "exit"), [0, null]);
      assert.deepEqual(await stopped, [null, "SIGKILL"]);
      const serviceState = spawnSync("ps", ["-p", String(servicePids[0]), "-o", "state="], { encoding: "utf8" });
      assert.match(serviceState.stdout.trim(), /^(?:Z\S*)?$/);
      assert.equal(other.exitCode, null);
      assert.equal(other.signalCode, null);
      assert.equal(pidAlive(servicePids[1]), true);
    } finally {
      for (const supervisor of supervisors) supervisor.kill("SIGKILL");
      for (const pid of servicePids) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps supervised Astro in the foreground when started from Codex", () => {
    for (const mode of ["dev", "ops"] as const) {
      const plan = buildSuitePlan({
        mode,
        target: "standalone",
        fileEnv: {
          REMOTE_SERVICE_ORIGIN: "https://site.example",
          OPS_KEY: TEST_OPS_KEY,
        },
        processEnv: { CODEX_THREAD_ID: "test-thread" },
      });
      const web = plan.processes.find((process) => process.name === "web");
      assert.ok(web);
      assert.equal(Object.hasOwn(web.env, "CODEX_THREAD_ID"), false);
      assert.equal(plan.env.CODEX_THREAD_ID, "test-thread");
    }
  });

  it("builds 100% isolated local sandbox plans for dev standalone, container, and cloudflare", () => {
    const standalonePlan = buildSuitePlan({
      mode: "dev",
      target: "standalone",
      fileEnv: {
        APP_NAME: "sitenera",
        SERVICE_ORIGINS: "https://prod.example.com",
        SERVICE_REMOTE_PROXY: "true",
        PORT: "8080",
        DATABASE_DRIVER: "postgres",
        DATABASE_URL: "postgres://prod.example.com/sitenera",
        DATABASE_FILE: "/tmp/custom.sqlite",
        DATABASE_NAMES: "analytics",
        DATABASE_ANALYTICS_URL: "postgres://prod.example.com/analytics",
        CACHE_REDIS_URL: "redis://prod.example.com:6379",
        COORDINATION_REDIS_URL: "redis://prod.example.com:6379",
        QUEUE_REDIS_URL: "redis://prod.example.com:6379",
      },
      processEnv: {},
    });
    assert.equal(standalonePlan.env.NODE_ENV, "development");
    assert.equal(standalonePlan.env.SERVICE_REMOTE_PROXY, "false");
    assert.equal(standalonePlan.env.REMOTE_SERVICE_ORIGIN, "");
    assert.equal(standalonePlan.env.SERVICE_ORIGINS, "https://prod.example.com");
    assert.equal(standalonePlan.env.SERVICE_ROLE, "all");
    assert.equal(standalonePlan.env.QUEUE_CONSUMER_ENABLED, "true");
    assert.equal(standalonePlan.env.PORT, "3000");
    assert.equal(standalonePlan.env.DATABASE_DRIVER, "");
    assert.equal(standalonePlan.env.DATABASE_URL, "");
    assert.equal(standalonePlan.env.DATABASE_FILE, "");
    assert.equal(standalonePlan.env.DATABASE_NAMES, "");
    assert.equal(standalonePlan.env.DATABASE_ANALYTICS_URL, "");
    assert.equal(standalonePlan.env.CACHE_REDIS_URL, "");
    assert.equal(standalonePlan.env.COORDINATION_REDIS_URL, "");
    assert.equal(standalonePlan.env.QUEUE_REDIS_URL, "");
    assert.equal(
      standalonePlan.processes.find((p) => p.name === "admin")?.env.PORT,
      "3001",
    );
    assert.equal(
      standalonePlan.processes.find((p) => p.name === "admin")?.env.SERVICE_ORIGINS,
      "https://prod.example.com",
    );
    assert.equal(buildSuitePlan({
      mode: "dev",
      target: "standalone",
      fileEnv: { NODE_ENV: "production" },
      processEnv: { NODE_ENV: "production" },
    }).env.NODE_ENV, "development");
    assert.equal(buildSuitePlan({
      mode: "dev",
      target: "standalone",
      fileEnv: {},
      processEnv: {},
    }).env.SERVICE_ORIGINS, "http://localhost:3000,http://localhost:3001");
    assert.deepEqual(
      standalonePlan.processes.map((p) => p.name),
      ["s3", "web", "admin"],
    );
    assert.deepEqual(
      standalonePlan.processes.find((p) => p.name === "web")?.args,
      ["node_modules/astro/bin/astro.mjs", "dev", "--root", "apps/sitenera", "--mode", "standalone"],
    );
    assert.deepEqual(
      standalonePlan.processes.find((p) => p.name === "admin")?.args,
      ["apps/admin/scripts/dev.mjs", "standalone"],
    );

    const containerPlan = buildSuitePlan({
      mode: "dev",
      target: "container",
      fileEnv: { APP_NAME: "sitenera" },
      processEnv: {},
    });
    assert.equal(containerPlan.env.CACHE_REDIS_URL, "redis://127.0.0.1:6379");
    assert.equal(containerPlan.env.COORDINATION_REDIS_URL, "redis://127.0.0.1:6379");
    assert.equal(containerPlan.env.QUEUE_REDIS_URL, "redis://127.0.0.1:6379");
    assert.equal(buildSuitePlan({
      mode: "dev",
      target: "container",
      fileEnv: { CACHE_REDIS_URL: "redis://10.0.0.8:6379" },
      processEnv: {},
    }).env.CACHE_REDIS_URL, "redis://10.0.0.8:6379");
    assert.equal(containerPlan.env.STORAGE_ORIGIN, "http://localhost:3002");
    assert.deepEqual(
      containerPlan.processes.map((p) => p.name),
      ["s3", "web", "admin"],
    );

    const cloudflarePlan = buildSuitePlan({
      mode: "dev",
      target: "cloudflare",
      fileEnv: { SERVICE_DEPLOYMENT: "workers" },
      processEnv: {},
    });
    assert.equal(cloudflarePlan.env.SERVICE_DEPLOYMENT, "");
    assert.equal(cloudflarePlan.env.CLOUDFLARE_ENV, "cloudflare");
    assert.equal(buildSuitePlan({
      mode: "dev",
      target: "cloudflare",
      fileEnv: { CLOUDFLARE_ENV: "other" },
      processEnv: { CLOUDFLARE_ENV: "shell" },
    }).env.CLOUDFLARE_ENV, "cloudflare");
    assert.deepEqual(
      cloudflarePlan.processes.map((p) => p.name),
      ["web", "admin"],
    );

    const externalS3 = buildSuitePlan({
      mode: "dev",
      target: "container",
      fileEnv: {
        S3_ENDPOINT: "https://s3.example.com",
        STORAGE_ORIGIN: "http://localhost:3002",
      },
      processEnv: {},
    });
    assert.deepEqual(
      externalS3.processes.map((p) => p.name),
      ["web", "admin"],
    );

    const splitStorage = buildSuitePlan({
      mode: "dev",
      target: "standalone",
      fileEnv: {
        S3_ENDPOINT: "http://127.0.0.1:3002",
        STORAGE_ORIGIN: "https://cdn.example.com",
      },
      processEnv: {},
    });
    assert.equal(splitStorage.env.S3_ENDPOINT, "http://127.0.0.1:3002");
    assert.equal(splitStorage.env.STORAGE_ORIGIN, "https://cdn.example.com");
    assert.equal(
      splitStorage.processes.find((p) => p.name === "s3")?.env.STORAGE_ORIGIN,
      "http://127.0.0.1:3002",
    );
    assert.equal(
      splitStorage.processes.find((p) => p.name === "web")?.env.STORAGE_ORIGIN,
      "https://cdn.example.com",
    );
  });

  it("builds remote bridge ops plans with consumer disabled and local origins merged", () => {
    const opsPlan = buildSuitePlan({
      mode: "ops",
      target: "cloudflare",
      fileEnv: {
        SERVICE_ORIGINS: "https://edge.example.com,https://admin.example.com",
        OPS_KEY: TEST_OPS_KEY,
        PORT: "8080",
      },
      processEnv: {},
    });
    assert.equal(opsPlan.remoteOrigin, "https://edge.example.com");
    assert.equal(opsPlan.env.NODE_ENV, "development");
    assert.equal(opsPlan.env.SERVICE_REMOTE_PROXY, "true");
    assert.equal(opsPlan.env.SERVICE_DEPLOYMENT, "workers");
    assert.equal(opsPlan.env.SERVICE_ROLE, "web");
    assert.equal(opsPlan.env.QUEUE_CONSUMER_ENABLED, "false");
    assert.equal(opsPlan.env.PORT, "3000");
    assert.equal(
      opsPlan.processes.find((p) => p.name === "admin")?.env.PORT,
      "3001",
    );
    assert.equal(
      opsPlan.env.SERVICE_ORIGINS,
      "https://edge.example.com,https://admin.example.com,http://localhost:3000,http://localhost:3001",
    );
    assert.deepEqual(
      opsPlan.processes.map((p) => p.name),
      ["web", "admin"],
    );
    assert.deepEqual(
      opsPlan.processes.find((p) => p.name === "web")?.args,
      ["node_modules/astro/bin/astro.mjs", "dev", "--root", "apps/sitenera", "--mode", "cloudflare"],
    );
    assert.equal(
      opsPlan.processes.find((p) => p.name === "admin")?.env.SERVICE_ORIGINS,
      "http://localhost:3000",
    );
    const sameAddress = buildSuitePlan({
      mode: "ops",
      target: "standalone",
      fileEnv: {
        NODE_ENV: "production",
        SERVICE_ORIGINS: "http://127.0.0.1:3000",
        REMOTE_SERVICE_ORIGIN: "https://edge.example.com",
        OPS_KEY: TEST_OPS_KEY,
      },
      processEnv: { NODE_ENV: "production" },
    });
    const devAddress = buildSuitePlan({
      mode: "dev",
      target: "standalone",
      fileEnv: { SERVICE_ORIGINS: "http://127.0.0.1:3000" },
      processEnv: {},
    });
    assert.equal(sameAddress.env.NODE_ENV, "development");
    assert.equal(sameAddress.remoteOrigin, "https://edge.example.com");
    assert.equal(sameAddress.env.SERVICE_ORIGINS.split(",")[0], devAddress.env.SERVICE_ORIGINS.split(",")[0]);
    assert.equal(sameAddress.processes.find((p) => p.name === "admin")?.env.SERVICE_ORIGINS, "http://localhost:3000");
    assert.throws(
      () => buildSuitePlan({
        mode: "ops",
        target: "container",
        fileEnv: { SERVICE_ORIGINS: "http://localhost:3000,http://localhost:3001", OPS_KEY: TEST_OPS_KEY },
        processEnv: {},
      }),
      /REMOTE_SERVICE_ORIGIN/,
    );

    const prevDeployment = process.env.SERVICE_DEPLOYMENT;
    const prevProxy = process.env.SERVICE_REMOTE_PROXY;
    try {
      process.env.SERVICE_DEPLOYMENT = "workers";
      process.env.SERVICE_REMOTE_PROXY = "true";
      const host = readServiceHost(undefined);
      assert.equal(host.deployment, "workers");
    } finally {
      if (prevDeployment === undefined) delete process.env.SERVICE_DEPLOYMENT;
      else process.env.SERVICE_DEPLOYMENT = prevDeployment;
      if (prevProxy === undefined) delete process.env.SERVICE_REMOTE_PROXY;
      else process.env.SERVICE_REMOTE_PROXY = prevProxy;
    }
  });

  it("stops suite children as soon as they exit, then kills a group that ignores SIGTERM", { skip: process.platform === "win32" }, async () => {
    const grandchildSource = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
    const leaderSource = `
      const { spawn } = require("node:child_process");
      const grandchild = spawn(process.execPath, ["-e", ${JSON.stringify(grandchildSource)}], { stdio: "ignore" });
      process.on("SIGTERM", () => {});
      console.log(String(grandchild.pid));
      setInterval(() => {}, 1000);
    `;
    const cooperative = spawn(
      process.execPath,
      ["-e", "process.on('SIGTERM', () => process.exit(0)); console.log('ready'); setInterval(() => {}, 1000);"],
      { detached: true, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    const leader = spawn(process.execPath, ["-e", leaderSource], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const children = [cooperative, leader];
    try {
      const [cooperativeReady, leaderOutput] = await Promise.all([
        readUntil(cooperative, "ready"),
        readUntil(leader, "\n"),
      ]);
      assert.match(cooperativeReady, /ready/);
      const grandchildPid = Number(leaderOutput.trim());
      assert.equal(Number.isInteger(grandchildPid) && grandchildPid > 0, true);
      const started = Date.now();
      const code = await stopSuiteChildren([cooperative], { graceMs: 5_000, exitCode: 130 });
      assert.equal(code, 130);
      assert.ok(Date.now() - started < 2_000);
      assert.equal(cooperative.exitCode, 0);
      const stopped = await stopSuiteChildren([leader], { graceMs: 200, exitCode: 143 });
      assert.equal(stopped, 143);
      assert.equal(leader.signalCode, "SIGKILL");
      assert.equal(pidAlive(grandchildPid), false);
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            try {
              child.kill("SIGKILL");
            } catch {
              // already exited
            }
          }
        }
      }
    }
  });

  it("kills detached suite children on SIGHUP", { skip: process.platform === "win32" }, async () => {
    const root = fileURLToPath(new URL("../../..", import.meta.url));
    const childSource = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
    const supervisor = spawn(
      process.execPath,
      [
        "--import",
        "./apps/sitenera/tests/register-alias.mjs",
        "--input-type=module",
        "--eval",
        `
          import { spawn } from "node:child_process";
          import { installSuiteSupervisor } from "./apps/sitenera/scripts/dev/suite.ts";
          const child = spawn(process.execPath, ["-e", ${JSON.stringify(childSource)}], {
            detached: true,
            stdio: "ignore",
          });
          installSuiteSupervisor([child], { graceMs: 30_000 });
          console.log(String(child.pid));
        `,
      ],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
    );
    let childPid = 0;
    try {
      const output = await readUntil(supervisor, "\n");
      childPid = Number(output.trim());
      assert.equal(Number.isInteger(childPid) && childPid > 0, true);
      process.kill(supervisor.pid ?? 0, "SIGHUP");
      const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => {
        supervisor.once("exit", (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
      });
      assert.equal(signal, null);
      assert.equal(code, 129);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(pidAlive(childPid), false);
    } finally {
      if (supervisor.exitCode === null && supervisor.signalCode === null && supervisor.pid !== undefined) {
        try {
          process.kill(supervisor.pid, "SIGKILL");
        } catch {
          // already exited
        }
      }
      if (childPid > 0 && pidAlive(childPid)) {
        try {
          process.kill(childPid, "SIGKILL");
        } catch {
          // already exited
        }
      }
    }
  });
});

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function readUntil(child: { stdout: NodeJS.ReadableStream | null }, marker: string): Promise<string> {
  let output = "";
  child.stdout?.setEncoding("utf8");
  for await (const chunk of child.stdout ?? []) {
    output += chunk;
    if (marker.length === 0 || output.includes(marker)) return output;
  }
  return output;
}
