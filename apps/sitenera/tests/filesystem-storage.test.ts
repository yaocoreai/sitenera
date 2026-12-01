import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { openObjectStorage } from "@platform/storage/index.ts";
import { ALL } from "@sitenera/service/pages/_/[...path].ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import type { RequestContext } from "@service/common/route/controller.ts";
import {
  createAdminStorageReadUrl, deleteAdminStorageObject, issueAdminStorageUploadTicket, readAdminStorageEntry,
} from "@service/common/storage/admin.ts";
import { abortStorageUpload, createStorageUpload, completeStorageUpload } from "@service/common/storage/public.ts";
import { createServiceGateway } from "@sitenera/service/gateway.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { buildSuitePlan } from "../scripts/dev/suite.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

test("filesystem storage serves admin single and multipart uploads, downloads and deletes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-filesystem-storage-"));
  const site = "http://service.example";
  const admin = "http://admin.example";
  const environment = {
    DATABASE_FILE: join(directory, "site.sqlite"),
    CACHE_DIR: join(directory, "cache"),
    STORAGE_DRIVER: "filesystem",
    STORAGE_DIR: join(directory, "storage"),
    APP_KEY: "filesystem-storage-secret-at-least-32-chars",
    SERVICE_ORIGINS: `${site},${admin}`,
    S3_ENDPOINT: "https://unused.example",
    STORAGE_ORIGIN: "https://old-r2.example",
  };
  assert.deepEqual(buildSuitePlan({
    mode: "dev", target: "standalone",
    fileEnv: { ...environment, S3_ENDPOINT: "http://localhost:3002" },
  }).processes.map(process => process.name), ["web", "admin"]);
  const processSettings = { ...environment, SERVICE_DEPLOYMENT: "standalone", SERVICE_REMOTE_PROXY: "false" };
  const oldSettings = Object.fromEntries(Object.keys(processSettings).map(key => [key, process.env[key]]));
  Object.assign(process.env, processSettings);
  const app = createServiceAppContext({ environment, deployment: "standalone", mode: "test" });
  try {
    const database = await app.database();
    const sqlite = database as typeof database & { execute(sql: string): void };
    sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
    const store = await openObjectStorage("standalone", environment);
    const gateway = createServiceGateway(await openServiceRuntime(defineServiceApplication({ modules: appRouteModules }), app));
    function context(body: object, query?: object) {
      return {
        app, body, query, state: { auth: { audience: "admin" } },
        parse(_schema: unknown, value: unknown) { return value; },
        json(value: unknown) { return value; },
        fail(status: number, code: string, message: string) { throw new Error(`${status} ${code} ${message}`); },
      } as unknown as RequestContext;
    }
    for (const [uploadMode, visibility] of [
      ["single", "private"], ["single", "public"], ["multipart", "public"],
    ] as const) {
      const deliveryPath = `test/${uploadMode}-${visibility}.txt`;
      const payload = uploadMode === "multipart" ? "a".repeat(5 * 1024 * 1024) + "hello" : "hello";
      const issued = await issueAdminStorageUploadTicket(context({ maxFileSize: payload.length })) as unknown as { token: string };
      const session = await createStorageUpload(app, {
        ticket: issued.token, logicalPath: deliveryPath, contentType: "text/plain",
        visibility, sizeBytes: payload.length, uploadMode,
      });
      const targets = session.upload.mode === "single" ? [session.upload] : session.upload.parts;
      const request = (url: string, method: string, body?: string, headers?: Readonly<Record<string, string>>) => ALL({
        request: new Request(url, { method, body, headers: { ...headers, origin: admin } }),
        url: new URL(url),
        locals: {},
      } as Parameters<typeof ALL>[0]);
      const first = targets[0]!;
      assert.equal(new URL(first.url).origin, site);
      const preflight = await request(first.url, "OPTIONS");
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get("access-control-allow-origin"), admin);
      const forged = new URL(first.url);
      forged.searchParams.set("signature", "0".repeat(64));
      assert.equal((await request(forged.href, "PUT", "hello")).status, 403);
      assert.equal((await request(first.url, "PUT", "wrong length")).status, 400);
      const parts = [];
      let offset = 0;
      const partSize = session.upload.mode === "multipart" ? session.upload.partSize : payload.length;
      assert.equal(targets.length, uploadMode === "multipart" ? 2 : 1);
      for (const target of targets) {
        const response = await request(target.url, "PUT", payload.slice(offset, offset + partSize), target.headers);
        assert.equal(response.status, 204, await response.clone().text());
        assert.equal(response.headers.get("access-control-allow-origin"), admin);
        const etag = response.headers.get("etag");
        assert.ok(etag);
        if ("partNumber" in target) parts.push({ partNumber: target.partNumber, etag });
        offset += partSize;
      }
      if (uploadMode === "single") assert.equal((await request(first.url, "PUT", "again")).status, 412);
      const entry = await completeStorageUpload(app, {
        id: session.id, sessionKey: session.sessionKey,
        parts: uploadMode === "multipart" ? parts : undefined,
      });
      assert.ok(entry.objectKey);
      assert.equal((await readdir(join(environment.STORAGE_DIR, "objects"))).length, 1);
      assert.deepEqual((await store.list()).objects.map(object => object.key), [entry.objectKey]);
      const signed = await createAdminStorageReadUrl(context({
        deliveryPath, visibility, purpose: "download",
      })) as unknown as { url: string };
      const url = new URL(signed.url, site);
      const download = await gateway(new Request(url));
      assert.equal(download.status, 200);
      if (visibility === "private") {
        assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);
      } else {
        const published = await readAdminStorageEntry(context({}, { id: entry.id })) as unknown as { publishedUrl: string };
        assert.equal(published.publishedUrl, `/storage/${deliveryPath}`);
        assert.equal(entry.objectKey, deliveryPath);
        assert.equal(await store.get(session.objectKey), null);
        assert.equal((await request(first.url, "PUT", payload.slice(0, partSize), first.headers)).status, 404);
      }
      assert.equal(await download.text(), payload);
      await deleteAdminStorageObject(context({ objectKey: entry.objectKey }));
      assert.equal(await store.get(entry.objectKey), null);
      assert.deepEqual(await readdir(join(environment.STORAGE_DIR, "objects")), []);
      assert.equal((await gateway(new Request(url))).status, 404);
      assert.equal((await request(first.url, "PUT", payload.slice(0, partSize), first.headers)).status, 404);
      assert.deepEqual(await readdir(join(environment.STORAGE_DIR, "objects")), []);
    }
    const issued = await issueAdminStorageUploadTicket(context({ maxFileSize: 5 })) as unknown as { token: string };
    const invalid = await createStorageUpload(app, {
      ticket: issued.token, logicalPath: "test/bad-checksum.txt", sizeBytes: 5, uploadMode: "multipart",
      checksumSha256: "0".repeat(64),
    });
    assert.equal(invalid.upload.mode, "multipart");
    const part = await store.uploadPart!(invalid.objectKey, invalid.upload.uploadId, 1, "hello");
    const completion = { id: invalid.id, sessionKey: invalid.sessionKey, parts: [{ partNumber: 1, etag: part.etag }] };
    await assert.rejects(completeStorageUpload(app, completion), /checksum does not match/);
    await abortStorageUpload(app, completion);
    assert.equal(await store.get(invalid.objectKey), null);

  } finally {
    for (const [key, previous] of Object.entries(oldSettings)) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    await (await app.database()).close?.();
    await rm(directory, { recursive: true, force: true });
  }
});

test("filesystem multipart completion retries verify the same parts and abort removes staged parts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-filesystem-parts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { createFilesystemStorage } = await import("@platform/storage/filesystem.ts");
  const store = createFilesystemStorage(directory);
  const key = "files/sample.txt";
  const { uploadId } = await store.createMultipart!(key);
  const part = await store.uploadPart(key, uploadId, 1, "first");
  const parts = [{ partNumber: 1, etag: part.etag }];
  const result = await store.completeMultipart!(key, uploadId, parts);
  assert.deepEqual(await store.completeMultipart!(key, uploadId, parts), result);
  await assert.rejects(
    store.completeMultipart!(key, uploadId, [{ partNumber: 1, etag: "different" }]),
    /completed with different parts/,
  );
  const abandoned = await store.createMultipart!(key);
  await store.uploadPart(key, abandoned.uploadId, 1, "abandoned");
  await store.abortMultipart!(key, abandoned.uploadId);
  assert.deepEqual(await readdir(join(directory, "multipart")), []);
  await assert.rejects(store.uploadPart(key, abandoned.uploadId, 1, "late"), { code: "ENOENT" });
  assert.equal(await new Response((await store.get(key))?.body).text(), "first");
});

test("deleting a filesystem object revokes a signed write even while bytes are arriving", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-filesystem-revoke-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { createFilesystemStorage } = await import("@platform/storage/filesystem.ts");
  const store = createFilesystemStorage(directory);
  const key = "files/revoked.txt";
  const writeId = await store.prepareWrite(key);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      started.resolve();
      await resume.promise;
      controller.enqueue(new TextEncoder().encode("late"));
      controller.close();
    },
  }, { highWaterMark: 0 });
  const upload = store.receiveWrite(key, writeId, body, { sizeBytes: 4 });
  const rejection = assert.rejects(upload, { code: "ENOENT" });
  await started.promise;
  try {
    await store.delete(key);
  } finally {
    resume.resolve();
  }
  await rejection;
  const newWriteId = await store.prepareWrite(key);
  await assert.rejects(store.receiveWrite(key, writeId, "late", { sizeBytes: 4 }), { code: "ENOENT" });
  await store.receiveWrite(key, newWriteId, "new", { sizeBytes: 3 });
  assert.equal(await new Response((await store.get(key))?.body).text(), "new");
});
