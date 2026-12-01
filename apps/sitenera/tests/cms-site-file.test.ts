import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import { testDouble } from "./test-double.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import type { Cache } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Storage } from "@service/common/storage/contracts.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { createCmsAssetService } from "@service/features/cms/asset/service.ts";
import { siteStorageMountKey } from "@service/features/cms/asset/providers.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { createCmsSiteFileService } from "@service/features/cms/file/service.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "@service/features/cms/shared.ts";
import { CmsSiteValidationError, createCmsSiteService } from "@service/features/cms/site/service.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-file-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function createSite(database: ReturnType<typeof createSqliteDatabase>) {
  return createCmsSiteService(database).create({
    defaultLocale: "en",
    supportedLocales: ["en"],
    defaultCurrency: "usd",
    domains: [
      { host: "www.example.com", canonicalPolicy: "independent" },
      { host: "files.example.com", canonicalPolicy: "independent" },
    ],
  });
}

describe("cms site files", () => {
  it("stores text, asset, and url files", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createSite(database);
      const domain = site.domains.find((item) => item.host === "files.example.com");
      assert.ok(domain);
      const now = new Date().toISOString();
      const storageSourceId = crypto.randomUUID();
      const remoteSourceId = crypto.randomUUID();
      const embedSourceId = crypto.randomUUID();
      const storageEntryId = crypto.randomUUID();
      await database
        .prepare(
          "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, connection_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, null, ?, ?, 'active', 1, ?, ?)",
        )
        .bind(storageSourceId, "storage", "Storage", "storage", "storage-entry", "storage-directory", "{}", 0, now, now)
        .run();
      await database
        .prepare(
          "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, connection_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, null, ?, ?, 'active', 1, ?, ?)",
        )
        .bind(remoteSourceId, "remote-url", "External URL", "remote-url", "remote-file", "asset-virtual", "{}", 1, now, now)
        .run();
      await database
        .prepare(
          "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, connection_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, null, ?, ?, 'active', 1, ?, ?)",
        )
        .bind(embedSourceId, "youtube", "YouTube", "youtube", "video-embed", "asset-virtual", "{}", 2, now, now)
        .run();
      await database
        .prepare(
          "insert into storage_entries (id,storage_key,entry_kind,object_key,mount_key,logical_path,delivery_path,visibility,asset_type,asset_state,created_at,updated_at,deleted_at) values (?,'default','file',?,?,?,?,?,?,?,?,?,null)",
        )
        .bind(
          storageEntryId,
          "site-guide",
          siteStorageMountKey(site.id),
          "files/guide.pdf",
          "downloads/guide.pdf",
          "public",
          "document",
          "ready",
          now,
          now,
        )
        .run();
      const storageAssetId = crypto.randomUUID();
      const remoteAssetId = crypto.randomUUID();
      const embedAssetId = crypto.randomUUID();
      const mentionedAssetId = crypto.randomUUID();
      await insertAsset(database, storageAssetId, site.id, storageSourceId, storageEntryId, "file", now);
      await insertAsset(database, remoteAssetId, site.id, remoteSourceId, "https://cdn.example.com/notes.txt", "file", now);
      await insertAsset(database, embedAssetId, site.id, embedSourceId, "abc", "video", now);
      await insertAsset(database, mentionedAssetId, site.id, remoteSourceId, "https://cdn.example.com/mentioned.txt", "file", now);
      const storage = testDouble<Storage>({ get: async () => null });
      const files = createCmsSiteFileService(database);
      await assert.rejects(
        () => files.create(site.id, { path: "/video", content: { reference: "asset.file", id: embedAssetId }, contentType: "video/mp4" }),
        CmsValidationError,
      );
      const stored = await files.create(site.id, {
        path: "/guide.pdf",
        content: { reference: "asset.file", id: storageAssetId },
        contentType: "application/x-guide",
      });
      assert.deepEqual(stored.content, { reference: "asset.file", id: storageAssetId });
      assert.equal(stored.domainId, null);
      assert.equal(stored.status, "active");
      const listed = await files.list(site.id);
      assert.equal(listed[0]?.id, stored.id);
      const resolvedIds = await files.resolveIds(site.id, [crypto.randomUUID(), stored.id]);
      assert.deepEqual(resolvedIds.map((file) => file.id), [stored.id]);
      assert.equal(resolvedIds[0]?.path, "/guide.pdf");
      await assert.rejects(() => files.resolveIds(site.id, []), CmsValidationError);

      await files.create(site.id, {
        domainId: domain.id,
        path: "/notes.txt",
        content: { reference: "asset.file", id: remoteAssetId },
        contentType: "application/x-notes",
      });
      const siteWide = await files.create(site.id, {
        path: "/notes.txt",
        content: { type: "text", text: "fallback" },
        contentType: "text/plain; charset=utf-8",
      });
      const retyped = await files.update(siteWide.id, { expectedRevision: siteWide.revision, contentType: "text/markdown; charset=utf-8" });
      assert.equal(retyped.contentType, "text/markdown; charset=utf-8");
      const keptType = await files.update(retyped.id, { expectedRevision: retyped.revision, path: "/notes.txt" });
      assert.equal(keptType.contentType, "text/markdown; charset=utf-8");

      await files.create(site.id, { path: "/mention.txt", content: { type: "text", text: mentionedAssetId }, contentType: "text/plain" });
      const assets = createCmsAssetService(database, storage, {} as Cache);
      await assets.deleteExtension(mentionedAssetId, 1);
      await assert.rejects(() => assets.updateExtension(storageAssetId, { expectedRevision: 1, status: "inactive" }), CmsConflictError);
      await assert.rejects(() => assets.deleteExtension(storageAssetId, 1), CmsConflictError);

      const slashed = await files.create(site.id, { path: "/hello.txt/", content: { type: "text", text: "hi" }, contentType: "text/plain" });
      assert.equal(slashed.path, "/hello.txt");
      const prefixed = await files.create(site.id, { path: "llms.txt", content: { type: "text", text: "llms" }, contentType: "text/plain" });
      assert.equal(prefixed.path, "/llms.txt");
      const renamed = await files.update(prefixed.id, { expectedRevision: prefixed.revision, path: "renamed2" });
      assert.equal(renamed.path, "/renamed2");
      const nested = await files.create(site.id, { path: "xxx/dadfsd/sf.txt", content: { type: "text", text: "nested" }, contentType: "text/plain" });
      assert.equal(nested.path, "/xxx/dadfsd/sf.txt");
      const directLocalePath = await files.create(site.id, { path: "/en/dadfsd/sf.txt", content: { type: "text", text: "direct" }, contentType: "text/plain" });
      assert.equal(directLocalePath.path, "/en/dadfsd/sf.txt");
      const hyphenated = await files.create(site.id, { path: "/aa-aa/dsfsd/fdsf", content: { type: "text", text: "hyphen" }, contentType: "text/plain" });
      assert.equal(hyphenated.path, "/aa-aa/dsfsd/fdsf");
      const plain = await files.create(site.id, { path: "fsdfsf", content: { type: "text", text: "plain" }, contentType: "text/plain" });
      assert.equal(plain.path, "/fsdfsf");
      const www = site.domains.find((item) => item.host === "www.example.com");
      assert.ok(www);
      await files.create(site.id, { path: "/scope.txt", content: { type: "text", text: "site" }, contentType: "text/plain" });
      await files.create(site.id, { domainId: www.id, path: "/scope.txt", content: { type: "text", text: "domain" }, contentType: "text/plain" });
      await assert.rejects(
        () => files.create(site.id, { path: "/scope.txt", content: { type: "text", text: "again" }, contentType: "text/plain" }),
        CmsConflictError,
      );
      await assert.rejects(
        () => files.create(site.id, { path: "/bad_name.txt", content: { type: "text", text: "x" }, contentType: "text/plain" }),
        (error: unknown) => error instanceof CmsValidationError && error.message === "path must use English letters, numbers, and hyphens",
      );
      await assert.rejects(
        () => files.create(site.id, { path: "a".repeat(512), content: { type: "text", text: "x" }, contentType: "text/plain" }),
        (error: unknown) => error instanceof CmsValidationError && error.message === "path must be 512 characters or less",
      );
      const linked = await files.create(site.id, {
        path: "/download",
        content: { type: "url", url: "https://cdn.example.com/file.pdf" },
        status: "inactive",
      });
      assert.equal(linked.status, "active");
      assert.equal(linked.contentType, null);
      assert.equal(linked.revision, 1);

      await assert.rejects(
        () => files.create(site.id, { path: "/notype.txt", content: { type: "text", text: "x" } }),
        CmsValidationError,
      );
      await assert.rejects(
        () => files.create(site.id, { path: "/badtype.txt", content: { type: "text", text: "x" }, contentType: "plain" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => files.create(site.id, { path: "/Sitemap.XML/", content: { type: "text", text: "no" }, contentType: "application/xml" }),
        (error: unknown) => error instanceof CmsValidationError && error.message === "path is reserved for a Web-generated document",
      );
      await assert.rejects(
        () => files.create(site.id, { path: "robots.TXT", content: { type: "url", url: "https://example.com/robots.txt" }, contentType: "text/plain" }),
        (error: unknown) => error instanceof CmsValidationError && error.message === "robots.txt must be a text SiteFile",
      );
      await assert.rejects(
        () => files.create(site.id, { path: "/offsite.txt", content: { type: "url", url: "https://bank.com@evil.com/file" }, contentType: "text/plain" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => files.create(site.id, { path: "/\\evil.com", content: { type: "text", text: "x" }, contentType: "text/plain" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => files.create(site.id, { path: "/hello.txt", content: { type: "text", text: "again" }, contentType: "text/plain" }),
        CmsConflictError,
      );
      await assert.rejects(
        () => files.update(slashed.id, { expectedRevision: 2, path: "/moved.txt" }),
        CmsConflictError,
      );
      await assert.rejects(
        () => files.create(site.id, { domainId: crypto.randomUUID(), path: "/other.txt", content: { type: "text", text: "x" }, contentType: "text/plain" }),
        CmsConflictError,
      );
      await assert.rejects(
        () => createCmsDomainService(database).delete(domain.id, domain.revision),
        CmsValidationError,
      );
      assert.deepEqual(await files.delete(slashed.id, slashed.revision), { id: slashed.id, deleted: true });
      await assert.rejects(() => files.delete(slashed.id, slashed.revision), CmsNotFoundError);
    } finally {
      await close();
    }
  });

  it("keeps a referenced domain when the site domain list changes", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createSite(database);
      const domain = site.domains.find((item) => item.host === "files.example.com");
      const www = site.domains.find((item) => item.host === "www.example.com");
      assert.ok(domain);
      assert.ok(www);
      const files = createCmsSiteFileService(database);
      const created = await files.create(site.id, {
        domainId: domain.id,
        path: "/keep.txt",
        content: { type: "text", text: "keep" },
        contentType: "text/plain",
      });
      const sites = createCmsSiteService(database);
      const kept = await sites.update(site.id, {
        expectedRevision: site.revision,
        domains: [
          ...site.domains.map((item) => ({ host: item.host, canonicalPolicy: item.canonicalPolicy })),
          { host: "extra.example.com", canonicalPolicy: "independent" as const },
        ],
      });
      assert.ok(kept);
      assert.equal(kept.domains.find((item) => item.host === "files.example.com")?.id, domain.id);
      assert.ok(kept.domains.some((item) => item.host === "extra.example.com"));
      await assert.rejects(
        () =>
          sites.update(site.id, {
            expectedRevision: kept.revision,
            domains: site.domains
              .filter((item) => item.host !== "files.example.com")
              .map((item) => ({ host: item.host, canonicalPolicy: item.canonicalPolicy })),
          }),
        CmsSiteValidationError,
      );
      await files.create(site.id, {
        domainId: www.id,
        path: "/www-keep.txt",
        content: { type: "text", text: "keep" },
        contentType: "text/plain",
      });
      const currentWww = (await createCmsDomainService(database).list(site.id, { offset: 0, limit: 20 })).items.find((item) => item.id === www.id);
      assert.ok(currentWww);
      await assert.rejects(() => createCmsDomainService(database).delete(currentWww.id, currentWww.revision), CmsValidationError);
      await assert.rejects(
        () => sites.create({
          defaultLocale: "en",
          supportedLocales: ["en"],
          defaultCurrency: "usd",
        }),
        /already exists/,
      );
      assert.equal((await files.get(created.id))?.id, created.id);
    } finally {
      await close();
    }
  });
});

function insertAsset(
  database: ReturnType<typeof createSqliteDatabase>,
  id: string,
  siteId: string,
  sourceId: string,
  resourceId: string,
  assetType: string,
  now: string,
) {
  return database
    .prepare(
      "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, alt, asset_type, content_type, width, height, duration_seconds, published_at, poster_extension_id, status, revision, created_at, updated_at) values (?, ?, ?, null, null, ?, null, null, null, null, null, null, 'active', 1, ?, ?)",
    )
    .bind(id, sourceId, resourceId, assetType, now, now)
    .run();
}
