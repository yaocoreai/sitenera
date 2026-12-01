import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import { createR2Storage, openR2Storage } from "@platform/storage/r2.ts";
import { createS3Storage, readS3StorageConfig } from "@platform/storage/s3.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { createCryptoService } from "@service/common/crypto/service.ts";
import { readAdminStorageRuntime } from "@service/common/storage/admin.ts";
import type { RequestContext } from "@service/common/route/controller.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { createStorageCatalog } from "@service/common/storage/catalog.ts";
import { storageSiteContentRequest } from "@sitenera/service/storage-site.ts";
import { createStorageReadUrl, storageReadUrlPurpose } from "@service/common/storage/read-url.ts";
import { createStorageService } from "@service/common/storage/service.ts";
import { createStorageUploadSessions } from "@service/common/storage/upload-session.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { startLocalS3 } from "./local-s3.ts";

const application = defineServiceApplication({ modules: appRouteModules });

describe("storage", () => {
  let endpoint = "";
  let closeServer = async () => {};

  before(async () => {
    const server = await startLocalS3();
    endpoint = server.origin;
    closeServer = () => server.close();
  });

  after(async () => {
    await closeServer();
  });

  it("keeps object counts available when aggregate storage bytes exceed the safe integer range", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(storageTables));
      const at = "2026-01-01T00:00:00.000Z";
      for (const [id, size] of [["first", Number.MAX_SAFE_INTEGER], ["second", 2]] as const) {
        await database.prepare("insert into storage_objects (id,storage_key,object_key,content_type,size,etag,created_at,updated_at) values (?,'default',?,'application/octet-stream',?,'etag',?,?)")
          .bind(id, id, size, at, at).run();
      }
      for (const [id, status, expiresAt] of [
        ["pending", "pending", "2000-01-01T00:00:00.000Z"],
        ["cleanup", "cleanup_pending", "2099-01-01T00:00:00.000Z"],
        ["finished", "completed", "2000-01-01T00:00:00.000Z"],
      ]) {
        await database.prepare(`insert into storage_upload_sessions
          (id, storage_key, object_key, mount_key, logical_path, delivery_path, asset_type, content_type,
           transport, upload_mode, visibility, status, session_key_hash, expires_at, created_at, updated_at)
          values (?, 'default', ?, 'media', ?, ?, 'file', 'application/octet-stream',
           'direct', 'single', 'private', ?, 'hash', ?, ?, ?)`)
          .bind(id, id, id, id, status, expiresAt, at, at).run();
      }
      const filters = { status: "completed" };
      const runtime = await readAdminStorageRuntime({
        state: { auth: { audience: "admin" } }, query: filters,
        parse() { return filters; }, app: { async storage() {}, async database() { return database; } },
        json(value: unknown) { return value; },
        fail(_status: number, _code: string, message: string) { throw new Error(message); },
      } as unknown as RequestContext) as unknown as {
        summary: { objects: number; bytes: number | null; uploadSessions: number; pending: number; expiredPending: number };
        sessions: { status: string }[];
      };
      assert.equal(runtime.summary.objects, 2);
      assert.equal(runtime.summary.bytes, null);
      assert.equal(runtime.summary.uploadSessions, 3);
      assert.equal(runtime.summary.pending, 2);
      assert.equal(runtime.summary.expiredPending, 1);
      assert.deepEqual(runtime.sessions.map(({ status }) => status), ["completed"]);
    } finally {
      database.close();
    }
  });

  it("selects the S3 client for standalone and container, and R2 for workers", async () => {
    const standalone = readS3StorageConfig({}, "standalone");
    assert.equal(standalone.endpoint, "http://localhost:3002");
    assert.equal(standalone.bucket, "default");
    assert.equal(standalone.accessKeyId, "S3RVER");
    assert.equal(standalone.forcePathStyle, true);
    assert.equal(
      readS3StorageConfig({ S3_FORCE_PATH_STYLE: " 0 " }, "standalone").forcePathStyle,
      false,
    );
    assert.throws(
      () => readS3StorageConfig({ S3_FORCE_PATH_STYLE: "yes" }, "standalone"),
      /S3_FORCE_PATH_STYLE must be true, false, 1, or 0/,
    );
    const configured = readS3StorageConfig(
      {
        S3_ENDPOINT: "https://s3.example",
        S3_BUCKET: "bucket",
        S3_ACCESS_KEY_ID: "key",
        S3_SECRET_ACCESS_KEY: "secret",
        S3_FORCE_PATH_STYLE: "false",
      },
      "container",
    );
    assert.equal(configured.endpoint, "https://s3.example");
    assert.equal(configured.forcePathStyle, false);
    assert.throws(() => readS3StorageConfig({}, "container"), /S3_ENDPOINT is required/);
    assert.throws(() => openR2Storage({}), /STORAGE binding is not configured/);
    const secret = "r2-upload-secret-with-at-least-32-characters";
    const writes: Array<{ key: string; body: string }> = [];
    const bucket = {
      get: async () => null,
      put: async (key: string, body: BodyInit | null, options?: Readonly<Record<string, unknown>>) => {
        const condition = options?.onlyIf;
        if (condition instanceof Headers && condition.get("if-none-match") === "*" && writes.some((item) => item.key === key)) return null;
        writes.push({ key, body: await new Response(body).text() });
        return { etag: "r2-etag" };
      },
      delete: async () => {},
      list: async () => ({ objects: [], truncated: false }),
    };
    const configuredR2 = openR2Storage({ STORAGE: bucket, S3_ENDPOINT: "https://account.r2.cloudflarestorage.com", S3_BUCKET: "private", S3_ACCESS_KEY_ID: "key", S3_SECRET_ACCESS_KEY: secret });
    const target = await configuredR2.signPut!("assets/image.png", 60, { sizeBytes: 5 });
    const url = new URL(target.url);
    assert.equal(url.origin, "https://account.r2.cloudflarestorage.com");
    assert.equal(url.pathname, "/private/assets/image.png");
    assert.ok(url.searchParams.get("X-Amz-Signature"));
    assert.match(url.searchParams.get("X-Amz-SignedHeaders")!, /content-length/);
    assert.equal(target.headers?.["if-none-match"], "*");
    const part = await configuredR2.signUploadPart!("assets/image.png", "upload-id", 2, 60, 5);
    assert.equal(new URL(part.url).searchParams.get("uploadId"), "upload-id");
    assert.equal(new URL(part.url).searchParams.get("partNumber"), "2");
    await configuredR2.close?.();
    const checksum = "ab".repeat(32);
    const checksumBytes = Uint8Array.from(Buffer.from(checksum, "hex"));
    const recorded = createR2Storage({
      get: async (key: string) =>
        key === "assets/declared.png"
          ? { key, body: null, customMetadata: { checksumSha256: checksum.toUpperCase() } }
          : { key, body: null, checksums: { sha256: checksumBytes } },
      put: async () => ({ etag: "r2-etag" }),
      delete: async () => {},
      list: async () => ({ objects: [], truncated: false }),
    });
    assert.equal((await recorded.get("assets/declared.png"))?.checksumSha256, undefined);
    assert.equal((await recorded.get("assets/hashed.png"))?.checksumSha256, checksum);
    assert.throws(
      () => createCryptoService({ appKey: "too-short" }),
      /APP_KEY must contain at least 32 bytes/,
    );
  });

  it("lists multiple pages from the local S3 simulator", async () => {
    const objects = createS3Storage({ endpoint, publicEndpoint: endpoint, region: "us-east-1", bucket: "default", accessKeyId: "S3RVER", secretAccessKey: "S3RVER", forcePathStyle: true });
    try {
      await objects.put("pagination/a.txt", "a");
      await objects.put("pagination/b.txt", "b");
      await objects.put("pagination/c.txt", "c");
      const found: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await objects.list({ prefix: "pagination/", limit: 1, ...(cursor ? { cursor } : {}) });
        found.push(...page.objects.map((object) => object.key));
        cursor = page.cursor;
      } while (cursor);
      assert.deepEqual(found, ["pagination/a.txt", "pagination/b.txt", "pagination/c.txt"]);
    } finally { await objects.close?.(); }
  });

  it("reads and writes objects, tickets, and catalog entries", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-storage-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const storage = createStorageService({
      getCache: () => cache,
      getObjectStorage: () =>
        createS3Storage({
          endpoint,
          publicEndpoint: endpoint,
          region: "us-east-1",
          bucket: "default",
          accessKeyId: "S3RVER",
          secretAccessKey: "S3RVER",
          forcePathStyle: true,
        }),
    });
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      await storage.put("notes/hello", new TextEncoder().encode("hello"), { contentType: "text/plain" });
      const stored = await storage.get("notes/hello");
      assert.equal(await new Response(stored?.body).text(), "hello");
      const signed = await storage.signGet("notes/hello", 60);
      assert.equal(signed.method, "GET");
      assert.equal(signed.url.startsWith(endpoint), true);

      const ticket = await storage.uploadTickets.create({
        subject: "tester",
        maxFileSize: 100,
        mountKey: "public",
        logicalPathPrefix: "docs",
        visibility: "private",
      });
      const verified = await storage.uploadTickets.verify(ticket.token, {
        sizeBytes: 4,
        mountKey: "public",
        logicalPath: "docs/a.txt",
        visibility: "private",
      });
      assert.equal(verified.id, ticket.id);

      const session = await createStorageUploadSessions(database, storage).create({
        ticketId: ticket.id,
        mountKey: "public",
        logicalPath: "docs/a.txt",
        sizeBytes: 4,
        uploadMode: "single",
      });
      assert.equal(session.upload.mode, "single");
      assert.equal(session.upload.method, "PUT");
      if (session.upload.mode === "single") {
        assert.equal(session.upload.headers?.["if-none-match"], "*");
        assert.ok(new URL(session.upload.url).searchParams.get("X-Amz-SignedHeaders")?.split(";").includes("if-none-match"));
        assert.ok(new URL(session.upload.url).searchParams.get("X-Amz-SignedHeaders")?.split(";").includes("content-length"));
      }

      const digest = "00".repeat(32);
      const spoofed = await createStorageUploadSessions(database, storage).create({
        ticketId: crypto.randomUUID(),
        mountKey: "public",
        logicalPath: "docs/spoofed.txt",
        sizeBytes: 4,
        checksumSha256: digest,
        uploadMode: "single",
      });
      await storage.put(spoofed.objectKey, new TextEncoder().encode("evil"), {
        metadata: { checksumSha256: digest },
      });
      await assert.rejects(
        () => createStorageUploadSessions(database, storage).complete(spoofed.id, spoofed.sessionKey),
        /checksum does not match/,
      );
      const spoofedParts = await createStorageUploadSessions(database, storage).create({
        ticketId: crypto.randomUUID(),
        mountKey: "public",
        logicalPath: "security/spoofed-multipart.txt",
        sizeBytes: 4,
        checksumSha256: digest,
        uploadMode: "multipart",
      });
      assert.equal(spoofedParts.upload.mode, "multipart");
      if (spoofedParts.upload.mode !== "multipart") throw new Error("Expected multipart upload");
      assert.ok(new URL(spoofedParts.upload.parts[0]!.url).searchParams.get("X-Amz-SignedHeaders")?.split(";").includes("content-length"));
      const [signedPart] = await createStorageUploadSessions(database, storage)
        .signParts(spoofedParts.id, spoofedParts.sessionKey, [1]);
      assert.equal(signedPart?.partNumber, 1);
      assert.equal(signedPart.method, "PUT");
      assert.equal(new URL(signedPart.url).searchParams.get("partNumber"), "1");
      assert.deepEqual(signedPart.headers, spoofedParts.upload.parts[0]!.headers);
      const spoofedPart = await storage.uploadPart!(
        spoofedParts.objectKey, spoofedParts.upload.uploadId, 1, new TextEncoder().encode("evil"),
      );
      await assert.rejects(
        () => createStorageUploadSessions(database, storage).complete(spoofedParts.id, spoofedParts.sessionKey, {
          parts: [{ partNumber: 1, etag: spoofedPart.etag }],
        }),
        /checksum does not match/,
      );
      const content = new TextEncoder().encode("valid");
      const checksum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", content))]
        .map((byte) => byte.toString(16).padStart(2, "0")).join("");
      for (const mode of ["single", "multipart"] as const) {
        const upload = await createStorageUploadSessions(database, storage).create({
          ticketId: crypto.randomUUID(),
          mountKey: "public",
          logicalPath: `security/valid-${mode}.txt`,
          visibility: "public",
          deliveryPath: `file/published-${mode}.txt`,
          sizeBytes: content.byteLength,
          checksumSha256: checksum,
          uploadMode: mode,
        });
        const parts = upload.upload.mode === "multipart"
          ? [{ partNumber: 1, etag: (await storage.uploadPart!(upload.objectKey, upload.upload.uploadId, 1, content)).etag }]
          : undefined;
        if (upload.upload.mode === "single") await storage.put(upload.objectKey, content);
        const completed = await createStorageUploadSessions(database, storage).complete(
          upload.id, upload.sessionKey, parts ? { parts } : undefined,
        );
        assert.equal(completed.entry?.checksumSha256, checksum);
        assert.equal(completed.entry?.objectKey, `file/published-${mode}.txt`);
        const published = await storage.get(`file/published-${mode}.txt`);
        assert.deepEqual(new Uint8Array(await new Response(published?.body).arrayBuffer()), content);
        assert.equal(await storage.get(upload.objectKey), null);
      }

      const catalog = createStorageCatalog(database, storage);
      await catalog.put({
        mountKey: "public",
        logicalPath: "docs/hello.txt",
        deliveryPath: "docs/hello.txt",
        visibility: "public",
        contentType: "text/plain",
        body: new TextEncoder().encode("catalog"),
      });
      const found = await catalog.getByDeliveryPath("docs/hello.txt", "default", "public");
      assert.equal(found?.logicalPath, "docs/hello.txt");
      const occupiedTicket = await storage.uploadTickets.create({
        subject: "tester",
        maxFileSize: 100,
        mountKey: "public",
        logicalPathPrefix: "docs",
        visibility: "private",
      });
      await assert.rejects(
        () =>
          createStorageUploadSessions(database, storage).create({
            ticketId: occupiedTicket.id,
            storageKey: "default",
            mountKey: "public",
            logicalPath: "docs/hello.txt",
            deliveryPath: "docs/elsewhere.txt",
            sizeBytes: 4,
            uploadMode: "single",
          }),
        /Storage logical path or delivery path already exists/,
      );
      const read = await catalog.readByDeliveryPath("docs/hello.txt", "default", "public");
      assert.equal(await new Response(read?.body).text(), "catalog");
      const pooled = Buffer.allocUnsafeSlow(8);
      pooled.set(Buffer.from("XXviewYY"));
      await catalog.put({
        mountKey: "public",
        logicalPath: "docs/view.txt",
        deliveryPath: "docs/view.txt",
        visibility: "public",
        contentType: "text/plain",
        body: pooled.subarray(2, 6),
      });
      const view = await catalog.readByDeliveryPath("docs/view.txt", "default", "public");
      assert.equal(await new Response(view?.body).text(), "view");
      await assert.rejects(
        () => catalog.createDirectory({ mountKey: "public", name: "folder", visibility: "shared" }),
        /Invalid Storage visibility/,
      );
      await assert.rejects(
        () => catalog.createDirectory({ mountKey: "public", name: "a\\b" }),
        /Invalid Storage directory name/,
      );
      const directory = await catalog.createDirectory({
        mountKey: "public",
        directory: "docs",
        name: "notes",
      });
      assert.equal(directory?.logicalPath, "docs/notes");
      assert.equal(directory.objectKey, null);
      assert.equal(directory.deliveryPath, null);
      await catalog.put({
        mountKey: "public",
        logicalPath: "a_b/one.txt",
        deliveryPath: "wild/one.txt",
        visibility: "private",
        contentType: "text/plain",
        body: new TextEncoder().encode("one"),
      });
      await catalog.put({
        mountKey: "public",
        logicalPath: "axb/two.txt",
        deliveryPath: "wild/two.txt",
        visibility: "private",
        contentType: "text/plain",
        body: new TextEncoder().encode("two"),
      });
      const underscored = await catalog.browse({ mountKey: "public", directory: "a_b", keyword: "a_b" });
      assert.deepEqual(
        underscored.items.map((item) => item.logicalPath),
        ["a_b/one.txt"],
      );
      await catalog.put({
        mountKey: "public",
        logicalPath: "😀😀/direct.txt",
        deliveryPath: "emoji/direct.txt",
        visibility: "private",
        contentType: "text/plain",
        body: new TextEncoder().encode("direct"),
      });
      await catalog.put({
        mountKey: "public",
        logicalPath: "😀😀/a/file.txt",
        deliveryPath: "emoji/file.txt",
        visibility: "private",
        contentType: "text/plain",
        body: new TextEncoder().encode("nested"),
      });
      const emojiDirect = await catalog.browse({ mountKey: "public", directory: "😀😀", direct: true });
      assert.deepEqual(
        emojiDirect.items.map((item) => item.logicalPath),
        ["😀😀/direct.txt"],
      );
      const directDocs = await catalog.browse({ mountKey: "public", directory: "docs", direct: true });
      assert.deepEqual(
        directDocs.items.map((item) => item.logicalPath),
        ["docs/hello.txt", "docs/notes", "docs/view.txt"],
      );
      const directRoot = await catalog.browse({ mountKey: "public", direct: true });
      assert.equal(directRoot.items.some((item) => item.logicalPath.includes("/")), false);
      const offsetDocs = await catalog.browse({
        mountKey: "public",
        directory: "docs",
        direct: true,
        limit: 1,
        offset: 1,
      });
      assert.deepEqual(offsetDocs.items.map((item) => item.logicalPath), ["docs/notes"]);
      const readBack = await catalog.getById(directDocs.items[0]!.id);
      assert.equal(readBack?.logicalPath, "docs/hello.txt");
      const sameDirectory = await catalog.renameDirectory({
        mountKey: "public",
        sourceDirectory: "docs",
        targetDirectory: "docs",
      });
      assert.equal(sameDirectory.affectedCount, 0);
      assert.deepEqual(sameDirectory.entryIds, []);
      assert.equal(sameDirectory.path, "docs");
      const docsAfterSameMove = await catalog.browse({ mountKey: "public", directory: "docs", direct: true });
      assert.deepEqual(
        docsAfterSameMove.items.map((item) => item.logicalPath),
        ["docs/hello.txt", "docs/notes", "docs/view.txt"],
      );
      await assert.rejects(
        () => catalog.renameDirectory({
          mountKey: "public",
          sourceDirectory: "docs",
          targetDirectory: "docs/notes",
        }),
        /Storage directory cannot be moved into itself/,
      );
      const renamed = await catalog.renameDirectory({
        mountKey: "public",
        sourceDirectory: "a_b",
        targetDirectory: "moved_a_b",
      });
      assert.equal(renamed.affectedCount, 1);
      assert.equal(renamed.entryIds.length, 1);
      assert.equal((await catalog.getById(renamed.entryIds[0]!))?.logicalPath.startsWith("moved_a_b"), true);
      const untouched = await catalog.browse({ mountKey: "public", directory: "axb" });
      assert.deepEqual(
        untouched.items.map((item) => item.logicalPath),
        ["axb/two.txt"],
      );
      const past = new Date(Date.now() - 60_000).toISOString();
      const sessionId = crypto.randomUUID();
      await database
        .prepare(
          [
            "insert into storage_upload_sessions (id,ticket_id,storage_key,object_key,mount_key,logical_path,delivery_path,asset_type,content_type,transport,upload_mode,size_bytes,checksum_sha256,part_size,multipart_upload_id,visibility,status,session_key_hash,expires_at,created_at,updated_at)",
            "values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          ].join(" "),
        )
        .bind(
          sessionId,
          null,
          "default",
          found?.objectKey,
          "public",
          "docs/hello.txt",
          "docs/hello.txt",
          "document",
          "text/plain",
          "direct",
          "single",
          7,
          null,
          null,
          null,
          "public",
          "pending",
          "hash",
          past,
          past,
          past,
        )
        .run();
      assert.equal(
        await createStorageUploadSessions(database, storage).cleanupSession(sessionId, new Date().toISOString()),
        true,
      );
      assert.equal(await new Response((await catalog.readByDeliveryPath("docs/hello.txt", "default", "public"))?.body).text(), "catalog");
      const multipartKey = "default/uploads/completed-multipart";
      assert.ok(storage.createMultipart && storage.uploadPart && storage.completeMultipart);
      const multipart = await storage.createMultipart(multipartKey, { contentType: "text/plain" });
      const part = await storage.uploadPart(multipartKey, multipart.uploadId, 1, new TextEncoder().encode("part"));
      await storage.completeMultipart(multipartKey, multipart.uploadId, [{ partNumber: 1, etag: part.etag }]);
      const multipartSessionId = crypto.randomUUID();
      await database
        .prepare(
          [
            "insert into storage_upload_sessions (id,ticket_id,storage_key,object_key,mount_key,logical_path,delivery_path,asset_type,content_type,transport,upload_mode,size_bytes,checksum_sha256,part_size,multipart_upload_id,visibility,status,session_key_hash,expires_at,created_at,updated_at)",
            "values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          ].join(" "),
        )
        .bind(
          multipartSessionId,
          null,
          "default",
          multipartKey,
          "public",
          "docs/multipart.txt",
          "docs/multipart.txt",
          "document",
          "text/plain",
          "direct",
          "multipart",
          4,
          null,
          5 * 1024 * 1024,
          multipart.uploadId,
          "private",
          "pending",
          "hash",
          past,
          past,
          past,
        )
        .run();
      assert.equal(
        await createStorageUploadSessions(database, storage).cleanupSession(multipartSessionId, new Date().toISOString()),
        true,
      );
      assert.equal(await storage.get(multipartKey), null);
      await storage.delete("notes/hello");
      assert.equal(await storage.get("notes/hello"), null);
    } finally {
      database.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("stores config bodies in the database row", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-storage-config-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const storage = createStorageService({
      getCache: () => cache,
      getObjectStorage: () =>
        createS3Storage({
          endpoint,
          publicEndpoint: endpoint,
          region: "us-east-1",
          bucket: "default",
          accessKeyId: "S3RVER",
          secretAccessKey: "S3RVER",
          forcePathStyle: true,
        }),
    });
    const config = createConfigService({ cache, database });
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      const written = await config.set("site.theme", { value: { name: "datas" }, visibility: "private" });
      assert.equal(written.encoding, "json-row");
      assert.deepEqual(written.value, { name: "datas" });
      const row = await database
        .prepare("select value_raw, encoding from config_records where key = ?")
        .bind("site.theme")
        .first<{ value_raw: string; encoding: string }>();
      assert.equal(row?.encoding, "json-row");
      assert.equal(row?.value_raw, JSON.stringify({ name: "datas" }));
      const catalog = createStorageCatalog(database, storage);
      assert.deepEqual((await catalog.browse({ mountKey: "sys", directory: "config" })).items, []);
      const updated = await config.set("site.theme", { value: { name: "next" }, visibility: "private" });
      assert.equal(updated.version, 2);
      assert.deepEqual((await config.get("site.theme"))?.value, { name: "next" });
      const huge = "x".repeat(1024 * 1024);
      const storedHuge = await config.set("site.huge", { value: huge });
      assert.equal(storedHuge.value, huge);
    } finally {
      database.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("caches a translation and keeps the body in the database row", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-storage-translation-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const objects = createS3Storage({
      endpoint,
      publicEndpoint: endpoint,
      region: "us-east-1",
      bucket: "default",
      accessKeyId: "S3RVER",
      secretAccessKey: "S3RVER",
      forcePathStyle: true,
    });
    const storage = createStorageService({
      getCache: () => cache,
      getObjectStorage: () => objects,
    });
    const translation = createTranslationService({ cache, database });
    try {
      database.execute(renderSqlSchema(applicationDatabaseSchema));
      await translation.put({ key: "cms.site.title", locale: "en", value: { title: "cached" } });
      const catalog = createStorageCatalog(database, storage);
      assert.deepEqual((await catalog.browse({ mountKey: "sys", directory: "translation" })).items, []);
      const stored = await database
        .prepare("select value_json from translation_records where key = ? and locale = ?")
        .bind("cms.site.title", "en")
        .first<{ value_json: string }>();
      assert.equal(stored?.value_json, JSON.stringify({ title: "cached" }));
      await translation.put({ key: "a/b", locale: "en", value: { title: "slash" } });
      await translation.put({ key: "a／b", locale: "en", value: { title: "full" } });
      await translation.put({ key: "a\\b", locale: "en", value: { title: "backslash" } });
      assert.deepEqual((await translation.get("a/b", "en"))?.value, { title: "slash" });
      assert.deepEqual((await translation.get("a／b", "en"))?.value, { title: "full" });
      assert.deepEqual((await translation.get("a\\b", "en"))?.value, { title: "backslash" });
      const occupiedTranslation = await catalog.put({
        mountKey: "sys",
        logicalPath: "translation/en/taken.json",
        visibility: "private",
        contentType: "text/plain",
        body: new TextEncoder().encode("kept"),
      });
      assert.deepEqual((await translation.put({ key: "taken", locale: "en", value: { title: "nope" } })).value, {
        title: "nope",
      });
      assert.equal(
        (await catalog.browse({ mountKey: "sys", directory: "translation/en" })).items.find(
          (item) => item.logicalPath === "translation/en/taken.json",
        )?.objectKey,
        occupiedTranslation?.objectKey,
      );
      const cacheKey = "translation:record:en:cms.site.title";
      assert.equal(JSON.parse((await cache.get(cacheKey)) ?? "").record.value.title, "cached");
      assert.deepEqual((await translation.list({ key: "cms.site.title", locale: "en", page: 1, pageSize: 10 })).items[0]?.value, {
        title: "cached",
      });
      await cache.delete(cacheKey);
      assert.deepEqual((await translation.get("cms.site.title", "en"))?.value, { title: "cached" });
      const large = "a".repeat(1_100_000);
      await translation.put({
        key: "cms.site.title",
        locale: "en",
        value: { title: large },
        expectedRevision: 1,
      });
      assert.equal(JSON.parse((await cache.get(cacheKey)) ?? "").bypass, true);
      assert.equal((await translation.get("cms.site.title", "en"))?.value && large, large);
      const racedWrites = await Promise.allSettled([
        translation.put({ key: "cms.site.race", locale: "en", value: { title: "one" } }),
        translation.put({ key: "cms.site.race", locale: "en", value: { title: "two" } }),
      ]);
      assert.equal(racedWrites.filter((item) => item.status === "fulfilled").length, 1);
      const live = await translation.get("cms.site.race", "en");
      const title = live?.value && typeof live.value === "object" && "title" in live.value ? live.value.title : undefined;
      assert.ok(title === "one" || title === "two");
    } finally {
      database.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns a stored object from the public content route", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-storage-route-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        CACHE_DIR: join(directory, "cache"),
        S3_ENDPOINT: endpoint,
        S3_PUBLIC_ENDPOINT: endpoint,
        S3_BUCKET: "default",
        S3_ACCESS_KEY_ID: "S3RVER",
        S3_SECRET_ACCESS_KEY: "S3RVER",
        S3_FORCE_PATH_STYLE: "true",
        APP_KEY: "storage-read-secret-at-least-32-chars",
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const executable = database as typeof database & { execute?(sql: string): void };
      if (typeof executable.execute !== "function") throw new Error("database execute is missing");
      executable.execute(renderSqlSchema(applicationDatabaseSchema));
      const storage = await app.storage();
      const catalog = createStorageCatalog(database, storage);
      await catalog.put({
        logicalPath: "hello.txt",
        visibility: "public",
        contentType: "text/plain",
        body: new TextEncoder().encode("public-file"),
      });
      await catalog.put({
        logicalPath: "page.html",
        visibility: "public",
        contentType: "text/html",
        body: new TextEncoder().encode("<script>alert(1)</script>"),
      });
      await catalog.put({
        logicalPath: "app.js",
        visibility: "public",
        contentType: "text/javascript",
        body: new TextEncoder().encode("alert(1)"),
      });
      const runtime = await openServiceRuntime(application, app);
      const gateway = createServiceGateway(runtime);
      const { result } = await runtime.call("GET public.storage.content", {
        query: { deliveryPath: "hello.txt" },
      });
      assert.equal(result.type, "file");
      if (result.type === "file") {
        assert.equal(result.contentType, "text/plain");
        assert.equal(await new Response(result.body).text(), "public-file");
      }
      const signer = await app.crypto();
      const sign = (canonical: string) => signer.digest(canonical, storageReadUrlPurpose);
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      const preview = await createStorageReadUrl({
        disposition: "inline",
        storageKey: "default",
        deliveryPath: "hello.txt",
        visibility: "public",
        purpose: "preview",
        expiresAt,
        sign,
      });
      const previewResponse = await gateway(new Request(`http://service.example${preview}`));
      assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
      assert.equal(previewResponse.headers.get("content-disposition")?.startsWith("inline;"), true);
      assert.equal(previewResponse.headers.get("x-content-type-options"), "nosniff");
      assert.equal(await previewResponse.text(), "public-file");
      const site = storageSiteContentRequest(new URL("http://www.example.com/storage/hello.txt"));
      const siteResponse = await gateway(new Request(site!));
      assert.equal(siteResponse.status, 200);
      assert.equal(siteResponse.headers.get("location"), null);
      assert.equal(siteResponse.headers.get("content-type")?.startsWith("text/plain"), true);
      assert.equal(await siteResponse.text(), "public-file");
      const htmlResponse = await gateway(new Request("http://service.example/_/public/storage/content?deliveryPath=page.html"));
      assert.equal(htmlResponse.status, 200);
      assert.equal(htmlResponse.headers.get("content-type")?.startsWith("text/html"), true);
      assert.equal(htmlResponse.headers.get("content-disposition")?.startsWith("attachment;"), true);
      assert.equal(htmlResponse.headers.get("content-security-policy"), "default-src 'none'; sandbox");
      assert.equal(htmlResponse.headers.get("x-content-type-options"), "nosniff");
      const scriptResponse = await gateway(new Request("http://service.example/_/public/storage/content?deliveryPath=app.js"));
      assert.equal(scriptResponse.headers.get("content-type")?.startsWith("application/octet-stream"), true);
      assert.equal(scriptResponse.headers.get("content-disposition")?.startsWith("attachment;"), true);
      assert.equal(scriptResponse.headers.get("x-content-type-options"), "nosniff");
      const download = await createStorageReadUrl({
        disposition: "attachment",
        storageKey: "default",
        deliveryPath: "hello.txt",
        visibility: "public",
        purpose: "download",
        expiresAt,
        sign,
      });
      const downloadResponse = await gateway(new Request(`http://service.example${download}`));
      assert.equal(downloadResponse.headers.get("content-disposition")?.startsWith("attachment;"), true);
      await assert.rejects(
        () =>
          runtime.call("POST public.storage.upload-create", {
            body: { ticket: "sut-missing", logicalPath: "docs/a.txt" },
          }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "invalid_input",
      );
      await assert.rejects(
        () =>
          runtime.call("POST public.storage.upload-create", {
            body: { ticket: "sut-missing", logicalPath: "docs/a.txt", sizeBytes: 4 },
          }),
        (error: unknown) =>
          error instanceof ServiceFailure && error.status === 403 && error.code === "storage_access_denied",
      );
      await assert.rejects(
        () => runtime.call("GET public.storage.content", { query: { deliveryPath: "../../../secret" } }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "storage_validation_failed",
      );
      const brokenExpiry = new URL(preview, "http://service.example");
      brokenExpiry.searchParams.set("expiresAt", "not-a-date");
      await assert.rejects(
        () => runtime.call("GET public.storage.read", { query: Object.fromEntries(brokenExpiry.searchParams) }),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400 && error.code === "storage_validation_failed",
      );
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
