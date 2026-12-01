import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { configTables } from "@service/common/config/tables.ts";
import type { Cache } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Storage } from "@service/common/storage/contracts.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { createCmsAssetService } from "@service/features/cms/asset/service.ts";
import { createCmsInjectionService } from "@service/features/cms/injection/service.ts";
import { refreshInjectionsCache } from "@service/features/cms/page/service.ts";
import { createCmsManifestService } from "@service/features/cms/manifest/service.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { siteStorageMountKey } from "@service/features/cms/asset/providers.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";

function siteInput(host: string) {
  return {
    defaultLocale: "en",
    supportedLocales: ["en", "zh-cn"],
    defaultCurrency: "USD",
    domains: [{ host, canonicalPolicy: "independent" as const }],
  };
}

describe("cms seo, manifest, injection, and asset delivery", { concurrency: 1 }, () => {
  const directory = mkdtemp(join(tmpdir(), "sitenera-cms-delivery-"));
  let database: ReturnType<typeof createSqliteDatabase>;

  before(async () => {
    const Sqlite = await loadSqliteConstructor();
    database = createSqliteDatabase(join(await directory, "cms.sqlite"), Sqlite);
    database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  });

  after(async () => {
    database.close();
    await rm(await directory, { recursive: true, force: true });
  });

  it("serves the admin contracts and keeps folder copy, search, and site cleanup consistent", async () => {
    const sites = createCmsSiteService(database);
    const primary = await sites.create(siteInput("delivery.example"));

    const seo = createCmsSeoService(database);
    const profiles = seo.profiles();
    assert.ok(profiles.profiles.length > 0);
    assert.ok(profiles.profiles.every((item) => item.starter.keywords === "{{ seo.fields.keywords | keywords }}"));
    assert.deepEqual(profiles.profiles.find((item) => item.key === "web-page")?.starter.jsonLd, [{ "@context": "https://schema.org", "@type": "WebPage" }]);
    assert.deepEqual(profiles.profiles.find((item) => item.key === "item-list")?.starter.jsonLd, ["{{ list.itemList }}"]);
    assert.equal(profiles.profiles.find((item) => item.key === "article")?.starter.openGraph.type, "article");
    assert.ok(profiles.variables.includes("entry.createdAt"));
    const template = await seo.ensureSite({ title: "Delivery" });
    assert.equal(template.schemaVersion, "2026-08-01");

    const manifests = createCmsManifestService(database);
    const manifest = await manifests.create(primary.id, { manifestJson: { name: "Delivery" } });
    assert.equal(manifest.domainId, null);

    const injections = createCmsInjectionService(database);
    const injection = await injections.create(primary.id, {
      snippets: [{ placement: "head-end", code: "<script>window.ready = true</script>" }],
      subscriptions: [{ code: 'cms.subscribe("survey_submit", function () {})' }],
      requiredConsent: ["analytics"],
    });
    for (const code of ["plain text", "window.ready = true", "<div><span></div>", "<script>ok()</script> stray", "<script>ok()", "<div></div></span>"]) {
      await assert.rejects(
        () => injections.create(primary.id, { snippets: [{ placement: "head-end", code }], requiredConsent: [] }),
        /complete, properly nested HTML tags/,
      );
    }
    assert.equal(injection.status, "active");
    assert.equal(injection.subscriptions.length, 1);
    await assert.rejects(
      () => injections.create(primary.id, {
        snippets: [{ placement: "head-end", code: "<script>ok()</script>" }],
        subscriptions: [{ code: "cms.subscribe(\"x\", function(){</script>})" }],
      }),
      /script tags|Subscription code/,
    );
    await assert.rejects(
      () => injections.create(primary.id, {
        snippets: [{ placement: "head-end", code: "<script>ok()</script>" }],
        subscriptions: [{ code: "<script>cms.subscribe(\"x\", function () {})" }],
      }),
      /script tags|Subscription code/,
    );
    await assert.rejects(
      () => injections.create(primary.id, {
        snippets: [{ placement: "head-end", code: "document.writeln(1)" }],
        requiredConsent: [],
      }),
      /document\.write|Injection code/,
    );
    await assert.rejects(
      () => injections.create(primary.id, {
        snippets: [{ placement: "head-end", code: "<head/>" }],
        requiredConsent: [],
      }),
      /document elements|Injection code/,
    );
    const headerOk = await injections.create(primary.id, {
      snippets: [{ placement: "body-end", code: "<header>ok</header>" }],
      requiredConsent: [],
    });
    assert.equal(headerOk.snippets[0]?.code.includes("header"), true);
    await injections.delete(headerOk.id, headerOk.revision);
    const updated = await injections.update(injection.id, {
      expectedRevision: injection.revision,
      subscriptions: [{ code: 'cms.subscribe("chat_lead", function () {})' }],
    });
    assert.equal(updated.subscriptions[0]?.code.includes("chat_lead"), true);
    await assert.rejects(
      () => injections.update(updated.id, {
        expectedRevision: updated.revision,
        subscriptions: [{ code: "cms.subscribe(\"x\", function(){</script>})" }],
      }),
      /script tags|Subscription code/,
    );
    const withScripts = await injections.create(primary.id, {
      snippets: [{
        placement: "head-end",
        code: "<script async src=\"https://example.com/a.js\"></script>\n<script>window.ready=true</script>",
      }],
      requiredConsent: [],
    });
    assert.equal(withScripts.snippets.length, 1);
    await injections.delete(withScripts.id, withScripts.revision);

    const assets = createCmsAssetService(database, {} as Storage, {} as Cache);
    const sources = await assets.listSources(primary.id);
    const remote = sources.find((source) => source.key === "remote-url");
    assert.ok(remote);
    const photos = await assets.createDirectory(remote.id, { name: "Photos" });
    const copied = await assets.createDirectory(remote.id, { name: "Photos", copyName: true });
    assert.equal(copied.name, "Photos copy");
    const nested = await assets.createDirectory(remote.id, { name: "Trips", parentId: photos.id });
    const rootAsset = await assets.createExtension(remote.id, { resourceId: "https://example.com/root.jpg", type: "image", titleOverride: "Root" });
    const photo = await assets.createExtension(remote.id, {
      resourceId: "https://example.com/photo.jpg",
      type: "image",
      titleOverride: "Harbor",
      directoryIds: [photos.id],
    });
    const trip = await assets.createExtension(remote.id, {
      resourceId: "https://example.com/trip.jpg",
      type: "image",
      titleOverride: "Harbor trip",
      directoryIds: [nested.id],
    });
    const rootBrowse = await assets.browse(remote.id, { page: 1, pageSize: 50 });
    assert.deepEqual(rootBrowse.items.map((item) => item.extensionId), [rootAsset.extensionId]);
    assert.deepEqual(rootBrowse.breadcrumbs, [{ name: "/" }]);
    const folderBrowse = await assets.browse(remote.id, { directoryId: photos.id, page: 1, pageSize: 50 });
    assert.deepEqual(folderBrowse.items.map((item) => item.extensionId), [photo.extensionId]);
    assert.deepEqual(folderBrowse.breadcrumbs, [
      { name: "/" },
      { id: photos.id, name: "Photos" },
    ]);
    const nestedBrowse = await assets.browse(remote.id, { directoryId: nested.id, page: 1, pageSize: 50 });
    assert.deepEqual(nestedBrowse.breadcrumbs, [
      { name: "/" },
      { id: photos.id, name: "Photos" },
      { id: nested.id, name: "Trips" },
    ]);
    const subtree = await assets.browse(remote.id, {
      directoryId: photos.id,
      keyword: "harbor",
      includeSubfolders: true,
      page: 1,
      pageSize: 50,
    });
    assert.deepEqual(subtree.items.map((item) => item.extensionId).sort(), [photo.extensionId, trip.extensionId].sort());
    await assert.rejects(
      () => assets.updateExtension(photo.extensionId, { expectedRevision: photo.revision, directoryIds: [crypto.randomUUID()] }),
      /must belong to the source/,
    );
    assert.equal((await assets.readExtension(photo.extensionId)).revision, photo.revision);
    await assert.rejects(
      () => assets.createExtension(remote.id, { resourceId: "https://example.com/orphan.jpg", type: "image", directoryIds: [crypto.randomUUID()] }),
      /must belong to the source/,
    );
    await assert.rejects(() => assets.deleteDirectory(photos.id, photos.revision), /not empty/);
    const youtube = sources.find((source) => source.key === "youtube");
    assert.ok(youtube);
    const video = await assets.createExtension(youtube.id, { resourceId: "dQw4w9WgXcQ", type: "video" });
    await assert.rejects(
      () => assets.createExtension(remote.id, { resourceId: "http://example.com/a.jpg", type: "image" }),
      /HTTPS/,
    );
    await assert.rejects(
      () => assets.createExtension(youtube.id, { resourceId: "https://youtu.be/dQw4w9WgXcQ", type: "video" }),
      /Invalid youtube resource/,
    );
    assert.equal(video.delivery?.url, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    const poster = await assets.createExtension(remote.id, {
      resourceId: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      type: "image",
    });
    const filedThumb = await assets.createExtension(remote.id, {
      resourceId: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg",
      type: "image",
      directoryIds: [photos.id],
    });
    const looseThumbs = await assets.browse(remote.id, { keyword: "ytimg.com", type: "image", page: 1, pageSize: 50 });
    assert.equal(looseThumbs.items.some((item) => item.extensionId === poster.extensionId), true);
    assert.equal(looseThumbs.items.some((item) => item.extensionId === filedThumb.extensionId), false);
    const anyThumbs = await assets.browse(remote.id, { keyword: "ytimg.com", includeSubfolders: "true", type: "image", page: 1, pageSize: 50 });
    assert.equal(anyThumbs.items.some((item) => item.extensionId === filedThumb.extensionId), true);
    const covered = await assets.createExtension(youtube.id, {
      resourceId: "abcdefghijk",
      type: "video",
      posterExtensionId: poster.extensionId,
    });
    assert.equal(covered.poster?.url, "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
    const youtubeLibrary = await assets.browse(youtube.id, { page: 1, pageSize: 50 });
    assert.equal(
      youtubeLibrary.items.find((item) => item.extensionId === covered.extensionId)?.poster?.url,
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    );
    assert.equal(youtubeLibrary.items.find((item) => item.extensionId === video.extensionId)?.poster, undefined);
    let parentId: string | undefined;
    for (let index = 0; index < 20; index += 1) {
      const created = await assets.createDirectory(remote.id, { name: `level-${index}`, ...(parentId ? { parentId } : {}) });
      parentId = created.id;
    }
    await assert.rejects(() => assets.createDirectory(remote.id, { name: "level-20", parentId }), /depth cannot exceed 20/);

    const storageSource = sources.find((source) => source.key === "storage");
    assert.ok(storageSource);
    const mountKey = siteStorageMountKey(primary.id);
    const now = new Date().toISOString();
    const sourceFileId = crypto.randomUUID();
    const copyFileId = crypto.randomUUID();
    const objectKey = crypto.randomUUID();
    database
      .prepare(
        "insert into storage_objects (id,storage_key,object_key,content_type,size,etag,created_at,updated_at,deleted_at) values (?,?,?,?,?,?,?,?,null)",
      )
      .bind(crypto.randomUUID(), "default", objectKey, "image/jpeg", 12, "etag", now, now)
      .run();
    for (const [id, path] of [
      [sourceFileId, "album/source.jpg"],
      [copyFileId, "album/copy.jpg"],
    ] as const) {
      database
        .prepare(
          "insert into storage_entries (id,storage_key,entry_kind,object_key,mount_key,logical_path,delivery_path,visibility,asset_type,asset_state,created_at,updated_at,deleted_at) values (?,?,?,?,?,?,?,?,?,?,?,?,null)",
        )
        .bind(id, "default", "file", `${objectKey}-${id}`, mountKey, path, path, "public", "image", "ready", now, now)
        .run();
    }
    const registered = await assets.ensureStorage({ siteId: primary.id, sourceId: storageSource.id, storageEntryId: sourceFileId });
    await assets.updateStorage({
      assetId: registered.assetId,
      expectedRevision: registered.asset.revision,
      expectedStorageUpdatedAt: now,
      titleOverride: "Album cover",
      alt: "harbor",
    });
    await assert.rejects(
      () =>
        assets.updateStorage({
          assetId: registered.assetId,
          expectedRevision: registered.asset.revision + 1,
          expectedStorageUpdatedAt: now,
          posterExtensionId: crypto.randomUUID(),
          visibility: "public",
        }),
      /Poster must be an active image asset/,
    );
    assert.equal((await assets.readExtension(registered.assetId)).revision, registered.asset.revision + 1);
    const copiedFile = await assets.ensureStorage({
      siteId: primary.id,
      sourceId: storageSource.id,
      storageEntryId: copyFileId,
      sourceStorageEntryId: sourceFileId,
    });
    assert.equal(copiedFile.created, true);
    assert.equal(copiedFile.asset.titleOverride, "Album cover");
    assert.equal(copiedFile.asset.alt, "harbor");
    const library = await assets.browse(storageSource.id, { page: 1, pageSize: 50 });
    assert.equal(library.directories[0]?.name, "album");
    assert.ok(library.directories[0] && "entryCount" in library.directories[0]);
    assert.equal(library.directories[0]?.entryCount, 2);
    assert.equal(library.items.length, 0);
    assert.deepEqual(library.breadcrumbs, [{ name: "/", path: "" }]);
    const album = await assets.browse(storageSource.id, { directory: "album", includeSubfolders: "true", page: 1, pageSize: 50 });
    assert.equal(album.items.length, 2);
    const nestedFileId = crypto.randomUUID();
    database
      .prepare(
        "insert into storage_entries (id,storage_key,entry_kind,object_key,mount_key,logical_path,delivery_path,visibility,asset_type,asset_state,created_at,updated_at,deleted_at) values (?,?,?,?,?,?,?,?,?,?,?,?,null)",
      )
      .bind(nestedFileId, "default", "file", `${objectKey}-${nestedFileId}`, mountKey, "album/sub/nested.jpg", "album/sub/nested.jpg", "public", "image", "ready", now, now)
      .run();
    const directAlbum = await assets.browse(storageSource.id, { directory: "album", page: 1, pageSize: 1 });
    assert.equal(directAlbum.total, 2);
    assert.equal(directAlbum.items.length, 1);
    assert.equal(directAlbum.items[0]?.logicalPath, "album/copy.jpg");
    assert.equal(directAlbum.directories[0]?.name, "sub");
    assert.ok(directAlbum.directories[0] && "entryCount" in directAlbum.directories[0]);
    assert.equal(directAlbum.directories[0]?.entryCount, 1);
    const withNested = await assets.browse(storageSource.id, { directory: "album", includeSubfolders: "true", page: 1, pageSize: 50 });
    assert.equal(withNested.items.length, 3);
    const rooted = await assets.browse(storageSource.id, { page: 1, pageSize: 50 });
    assert.ok(rooted.directories[0] && "entryCount" in rooted.directories[0]);
    assert.equal(rooted.directories[0]?.entryCount, 2);
    const orphanId = crypto.randomUUID();
    database
      .prepare(
        "insert into cms_asset_resource_extensions (id,source_id,resource_id,title,alt,asset_type,content_type,width,height,duration_seconds,published_at,poster_extension_id,status,revision,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)",
      )
      .bind(orphanId, storageSource.id, crypto.randomUUID(), "Gone", null, "image", "image/jpeg", null, null, null, null, null, "active", now, now)
      .run();
    const withMissing = await assets.browse(storageSource.id, { page: 1, pageSize: 50 });
    assert.equal(withMissing.items.length, 1);
    assert.equal(withMissing.items[0]?.extensionId, orphanId);
    assert.equal(withMissing.items[0]?.resolution, "missing");
    assert.equal(withMissing.total, 1);
    const rootFileId = crypto.randomUUID();
    database
      .prepare(
        "insert into storage_entries (id,storage_key,entry_kind,object_key,mount_key,logical_path,delivery_path,visibility,asset_type,asset_state,created_at,updated_at,deleted_at) values (?,?,?,?,?,?,?,?,?,?,?,?,null)",
      )
      .bind(rootFileId, "default", "file", `${objectKey}-${rootFileId}`, mountKey, "root.jpg", "root.jpg", "public", "image", "ready", now, now)
      .run();
    const rootedPage = await assets.browse(storageSource.id, { page: 1, pageSize: 1 });
    assert.equal(rootedPage.total, 2);
    assert.equal(rootedPage.items[0]?.logicalPath, "root.jpg");
    const missingPage = await assets.browse(storageSource.id, { page: 2, pageSize: 1 });
    assert.equal(missingPage.items[0]?.extensionId, orphanId);
    const later = new Date(Date.parse(now) + 1000).toISOString();
    database
      .prepare(
        "insert into cms_asset_resource_extensions (id,source_id,resource_id,title,alt,asset_type,content_type,width,height,duration_seconds,published_at,poster_extension_id,status,revision,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)",
      )
      .bind(crypto.randomUUID(), storageSource.id, sourceFileId, "Video copy", null, "video", "video/mp4", null, null, null, null, null, "active", later, later)
      .run();
    const albumImages = await assets.browse(storageSource.id, { directory: "album", type: "image", page: 1, pageSize: 50 });
    assert.deepEqual(albumImages.items.map((item) => item.logicalPath), ["album/copy.jpg"]);
    const albumVideos = await assets.browse(storageSource.id, { directory: "album", type: "video", page: 1, pageSize: 50 });
    assert.deepEqual(albumVideos.items.map((item) => item.logicalPath), ["album/source.jpg"]);
    assert.equal(albumVideos.total, 1);
    await database.prepare("update cms_asset_resource_extensions set status='inactive' where id=?").bind(copiedFile.assetId).run();
    const inactiveAlbum = await assets.browse(storageSource.id, { directory: "album", status: "inactive", page: 1, pageSize: 50 });
    assert.deepEqual(inactiveAlbum.items.map((item) => item.logicalPath), ["album/copy.jpg"]);
    const activeAlbum = await assets.browse(storageSource.id, { directory: "album", status: "active", page: 1, pageSize: 50 });
    assert.deepEqual(activeAlbum.items.map((item) => item.logicalPath), ["album/source.jpg"]);
    const emojiDir = "😀😀";
    for (const [id, path] of [
      [crypto.randomUUID(), `${emojiDir}/direct.jpg`],
      [crypto.randomUUID(), `${emojiDir}/a/file.jpg`],
    ] as const) {
      database
        .prepare(
          "insert into storage_entries (id,storage_key,entry_kind,object_key,mount_key,logical_path,delivery_path,visibility,asset_type,asset_state,created_at,updated_at,deleted_at) values (?,?,?,?,?,?,?,?,?,?,?,?,null)",
        )
        .bind(id, "default", "file", `${objectKey}-${id}`, mountKey, path, path, "public", "image", "ready", now, now)
        .run();
    }
    const emojiPage = await assets.browse(storageSource.id, { directory: emojiDir, page: 1, pageSize: 50 });
    assert.deepEqual(emojiPage.items.map((item) => item.logicalPath), [`${emojiDir}/direct.jpg`]);
    assert.equal(emojiPage.total, 1);
    assert.equal(emojiPage.directories[0]?.name, "a");
    assert.ok(emojiPage.directories[0] && "entryCount" in emojiPage.directories[0]);
    assert.equal(emojiPage.directories[0]?.entryCount, 1);
    assert.deepEqual(album.breadcrumbs, [
      { name: "/", path: "" },
      { name: "album", path: "album" },
    ]);

    await database.prepare("insert into cms_index_references (owner_type,owner_id,field_key,locale,path,resource_type,resource_id,reference_key) values ('site',?,'cover','en','$','image',?,'asset.image')")
      .bind(primary.id, photo.extensionId).run();
    await assert.rejects(() => assets.deleteExtension(photo.extensionId, photo.revision), /referenced/);
    await database.prepare("delete from cms_index_references where owner_id=? and field_key='cover'").bind(primary.id).run();
    assert.equal(
      (await database.prepare("select count(*) as count from config_records where key = 'cms.site.seo' and deleted_at is null").first<{ count: number }>())?.count,
      1,
    );
  });

  it("rewrites the injection list from the database when the config cache is stale", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-injection-refresh-"));
    const Sqlite = await loadSqliteConstructor();
    const isolated = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
    isolated.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
    try {
      const site = await createCmsSiteService(isolated).create(siteInput("refresh.example"));
      const injection = await createCmsInjectionService(isolated).create(site.id, {
        snippets: [{ placement: "head-end", code: "<script>db()</script>" }],
        requiredConsent: ["analytics"],
      });
      const memory = new Map<string, string>();
      const cache: Cache = {
        async get(key) { return memory.get(key) ?? null; },
        async getMany(keys) { return keys.map((key) => memory.get(key) ?? null); },
        async put(key, value) { memory.set(key, value); },
        async delete(key) { memory.delete(key); },
        async list() { return [...memory.keys()]; },
      };
      const configKey = `cms.site.injection.${injection.id}`;
      memory.set(`config:record:${configKey}`, JSON.stringify({
        version: 99,
        record: {
          key: configKey,
          value: {
            remark: null,
            snippets: [{ placement: "head-end", code: "<script>stale()</script>", sandbox: false }],
            subscriptions: [],
            requiredConsent: ["analytics"],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
          encoding: "json-row",
          visibility: "private",
          version: 99,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      }));
      const [cached] = await createConfigService({ database: isolated, cache }).getMany([configKey]);
      const cachedSnippets = cached?.value as { snippets?: readonly { code?: string }[] } | undefined;
      assert.equal(cachedSnippets?.snippets?.[0]?.code, "<script>stale()</script>");
      await refreshInjectionsCache(isolated, cache, site.id);
      const listed = JSON.parse(memory.get("injections") ?? "[]") as readonly { id: string; snippets: readonly { code: string }[] }[];
      assert.equal(listed.find((item) => item.id === injection.id)?.snippets[0]?.code, "<script>db()</script>");
    } finally {
      isolated.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
