import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { configTables } from "@service/common/config/tables.ts";
import type { Storage } from "@service/common/storage/contracts.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { frameworkLogo, frameworkLogoSvg } from "@service/features/cms/site/framework-logo.ts";
import { redirect, redirectExternal } from "@service/common/route/controller.ts";
import { resolveSiteIcon, resolveSiteName } from "@service/features/cms/site/icon.ts";
import { assetStorageMountKey, cmsConfigFrom, cmsSiteFieldsConfigKey } from "@service/features/cms/site/document.ts";
import { installSiteFieldsFixture } from "./cms-entity-fixture.ts";

describe("cms site icon", () => {
  let database: ReturnType<typeof createSqliteDatabase> | undefined;

  afterEach(() => {
    database?.close();
    database = undefined;
  });

  it("returns the framework logo when the site has no favicon", async () => {
    database = await openDatabase();
    await installSiteFieldsFixture(database, [{ key: "seo_favicon", type: "image" }]);
    const icon = await resolveIconBody(database, emptyStorage());
    assert.equal(icon.body, frameworkLogo().body);
    assert.equal(icon.contentType, "image/svg+xml; charset=utf-8");
    assert.equal(icon.etag, '"framework"');
  });

  it("returns a public image favicon and falls back otherwise", async () => {
    database = await openDatabase();
    const assetId = crypto.randomUUID();
    const entryId = crypto.randomUUID();
    const objectKey = `default/${crypto.randomUUID()}`;
    const bytes = new Uint8Array([137, 80, 78, 71]);
    await installFavicon(database, assetId, entryId, objectKey, "image/png", "public");
    const storage = memoryStorage(objectKey, bytes);
    const icon = await resolveIconBody(database, storage);
    assert.equal(icon.contentType, "image/png");
    assert.equal(icon.etag, '"png-etag"');
    assert.deepEqual(await readBody(icon.body), bytes);

    await database.prepare("update cms_asset_resource_extensions set content_type=? where id=?").bind("text/html", assetId).run();
    await database.prepare("update storage_objects set content_type=? where object_key=?").bind("text/html", objectKey).run();
    assert.equal((await resolveIconBody(database, storage)).body, frameworkLogo().body);

    await database.prepare("update cms_asset_resource_extensions set content_type=? where id=?").bind("image/png", assetId).run();
    await database.prepare("update storage_objects set content_type=? where object_key=?").bind("image/png", objectKey).run();
    await database.prepare("update storage_entries set visibility=? where id=?").bind("private", entryId).run();
    assert.equal((await resolveIconBody(database, storage)).body, frameworkLogo().body);
  });

  it("paints the framework logo and leaves a real image unchanged", async () => {
    database = await openDatabase();
    const painted = await resolveIconBody(database, emptyStorage(), "fff");
    assert.equal(painted.body, frameworkLogoSvg.replaceAll("fill: #000000", "fill: #ffffff"));
    assert.equal(painted.etag, '"framework-ffffff"');
    assert.equal((await resolveIconBody(database, emptyStorage(), "#000")).body, frameworkLogoSvg);

    const assetId = crypto.randomUUID();
    const entryId = crypto.randomUUID();
    const objectKey = `default/${crypto.randomUUID()}`;
    const bytes = new Uint8Array([137, 80, 78, 71]);
    await installFavicon(database, assetId, entryId, objectKey, "image/png", "public");
    const icon = await resolveIconBody(database, memoryStorage(objectKey, bytes), "fff");
    assert.equal(icon.contentType, "image/png");
    assert.deepEqual(await readBody(icon.body), bytes);
  });

  it("uses the site title and otherwise Sitenera", async () => {
    database = await openDatabase();
    assert.equal(await resolveSiteName(database), "Sitenera");
    await installSiteFieldsFixture(database, [{ key: "title", type: "text" }]);
    const current = await cmsConfigFrom(database).get(cmsSiteFieldsConfigKey);
    const value = current?.value;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Missing site fields");
    await cmsConfigFrom(database).set(cmsSiteFieldsConfigKey, {
      visibility: "private",
      value: { ...value, fields: { title: "  Example Company  " } },
    });
    assert.equal(await resolveSiteName(database), "Example Company");
    await cmsConfigFrom(database).set(cmsSiteFieldsConfigKey, {
      visibility: "private",
      value: { ...value, fields: { title: "   " } },
    });
    assert.equal(await resolveSiteName(database), "Sitenera");
  });

  it("redirects a public remote or site-path favicon and ignores an unsafe address", async () => {
    database = await openDatabase();
    const remoteId = crypto.randomUUID();
    await installLinkedFavicon(database, remoteId, "https://cdn.example/favicon.png", "remote-url", "remote-file", "image/png");
    const remote = await resolveSiteIcon(database, emptyStorage());
    assert.equal("location" in remote && remote.location, "https://cdn.example/favicon.png");
    if ("location" in remote) assert.deepEqual(redirectExternal(302, remote.location), { type: "redirect", status: 302, location: "https://cdn.example/favicon.png" });

    const pathId = crypto.randomUUID();
    await installLinkedFavicon(database, pathId, "/favicon.png", "site-link", "site-link", "image/png");
    const path = await resolveSiteIcon(database, emptyStorage());
    assert.equal("location" in path && path.location, "/favicon.png");
    if ("location" in path) assert.deepEqual(redirect(302, path.location), { type: "redirect", status: 302, location: "/favicon.png" });

    const unsafeId = crypto.randomUUID();
    await installLinkedFavicon(database, unsafeId, "http://cdn.example/favicon.png", "remote-url", "remote-file", "image/png");
    assert.equal((await resolveIconBody(database, emptyStorage())).body, frameworkLogo().body);
  });
});

async function resolveIconBody(...args: Parameters<typeof resolveSiteIcon>) {
  const icon = await resolveSiteIcon(...args);
  assert.ok("body" in icon);
  return icon;
}

async function openDatabase() {
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(":memory:", Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables]));
  return database;
}

async function installLinkedFavicon(database: Database, assetId: string, resourceId: string, providerKey: string, resourceDriverKey: string, contentType: string) {
  const now = "2026-11-13T00:00:00.000Z";
  const sourceId = crypto.randomUUID();
  await installSiteFieldsFixture(database, [{ key: "seo_favicon", type: "image" }]);
  const current = await cmsConfigFrom(database).get(cmsSiteFieldsConfigKey);
  const value = current?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Missing site fields");
  await cmsConfigFrom(database).set(cmsSiteFieldsConfigKey, {
    visibility: "private",
    value: { ...value, fields: { seo_favicon: { reference: "asset.image", id: assetId } } },
  });
  await database.prepare(
    "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
  ).bind(sourceId, assetId, providerKey, providerKey, resourceDriverKey, "asset-virtual", "{}", now, now).run();
  await database.prepare(
    "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, content_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', ?, 'active', 1, ?, ?)",
  ).bind(assetId, sourceId, resourceId, "Icon", contentType, now, now).run();
}

async function installFavicon(database: Database, assetId: string, entryId: string, objectKey: string, contentType: string, visibility: string) {
  const now = "2026-11-13T00:00:00.000Z";
  const sourceId = crypto.randomUUID();
  await installSiteFieldsFixture(database, [{ key: "seo_favicon", type: "image" }]);
  const current = await cmsConfigFrom(database).get(cmsSiteFieldsConfigKey);
  const value = current?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Missing site fields");
  await cmsConfigFrom(database).set(cmsSiteFieldsConfigKey, {
    visibility: "private",
    value: { ...value, fields: { seo_favicon: { reference: "asset.image", id: assetId } } },
  });
  await database.prepare(
    "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
  ).bind(sourceId, "storage", "Storage", "storage", "storage-entry", "storage-directory", "{}", now, now).run();
  await database.prepare(
    "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, content_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', ?, 'active', 1, ?, ?)",
  ).bind(assetId, sourceId, entryId, "Icon", contentType, now, now).run();
  await database.prepare(
    "insert into storage_objects (id, storage_key, object_key, content_type, size, checksum_sha256, etag, created_at, updated_at, deleted_at) values (?, ?, ?, ?, ?, null, ?, ?, ?, null)",
  ).bind(crypto.randomUUID(), "default", objectKey, contentType, 4, "png-etag", now, now).run();
  await database.prepare(
    "insert into storage_entries (id, storage_key, entry_kind, object_key, mount_key, logical_path, delivery_path, visibility, asset_type, asset_state, created_at, updated_at, deleted_at) values (?, ?, 'file', ?, ?, ?, ?, ?, 'image', 'ready', ?, ?, null)",
  ).bind(entryId, "default", objectKey, assetStorageMountKey, "icon.png", "icon.png", visibility, now, now).run();
}

function emptyStorage(): Storage {
  return { async get() { return null; } } as unknown as Storage;
}

function memoryStorage(objectKey: string, bytes: Uint8Array): Storage {
  return {
    async get(key: string) {
      if (key !== objectKey) return null;
      return {
        key,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        size: bytes.byteLength,
        contentType: "image/png",
        etag: "png-etag",
      };
    },
  } as unknown as Storage;
}

async function readBody(body: BodyInit) {
  return new Uint8Array(await new Response(body).arrayBuffer());
}
