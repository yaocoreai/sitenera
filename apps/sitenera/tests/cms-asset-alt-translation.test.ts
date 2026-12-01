import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import type { JsonValue } from "@platform/schema/index.ts";
import type { Translation, TranslationRecord, TranslationSourceDetail } from "@service/common/translation/contracts.ts";
import { reconcileCmsTranslationSources, readCmsTranslationStates, registerHistoricalAssetTranslationSources } from "@service/features/cms/translation-sources.ts";
import { translatePageDocuments } from "@service/features/cms/page/fields.ts";
import { createCmsAssetService } from "@service/features/cms/asset/service.ts";
import { CmsNotFoundError, CmsValidationError } from "@service/features/cms/shared.ts";
import { siteStorageMountKey } from "@service/features/cms/asset/providers.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { cmsTables } from "@service/features/cms/tables.ts";

const harborChecksum = createHash("sha256").update(JSON.stringify({ alt: "Harbor" })).digest("hex");

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-asset-alt-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function memoryTranslation() {
  const records: TranslationRecord[] = [];
  const removed: string[] = [];
  const puts: Parameters<Translation["put"]>[0][] = [];
  const submitted: { groupKey: string; key: string; source: JsonValue; copies?: readonly { locale: string; value: JsonValue }[] }[] = [];
  const translation: Translation = {
    async get(key, locale) {
      return records.find((item) => item.key === key && item.locale === locale);
    },
    async getMany(keys, locale) {
      return keys.map((key) => records.find((item) => item.key === key && item.locale === locale));
    },
    async readCachedCurrent(keys) {
      return keys.map(() => undefined);
    },
    async retry() { throw new Error("unused"); },
    async getManyWithSource(keys, locale) {
      return Promise.all(keys.map(async (key) => {
        const source = await this.readSource(key);
        return source ? { source: { ...source, checksum: "" }, record: await this.get(key, locale) } : undefined;
      }));
    },
    async list(input) {
      const items = records.filter((item) => input.key === undefined || item.key === input.key);
      return { items, total: items.length, page: input.page, pageSize: input.pageSize, pageCount: items.length ? 1 : 0 };
    },
    async put(input) {
      puts.push({
        key: input.key,
        locale: input.locale,
        value: input.value,
        expectedRevision: input.expectedRevision,
        origin: input.origin,
        sourceChecksum: input.sourceChecksum,
        sourceVersion: input.sourceVersion,
      });
      const index = records.findIndex((item) => item.key === input.key && item.locale === input.locale);
      const current = index >= 0 ? records[index] : undefined;
      if (current && input.expectedRevision === undefined) throw new Error("expectedRevision");
      if (current && current.revision !== input.expectedRevision) throw new Error("stale");
      const next: TranslationRecord = {
        key: input.key,
        locale: input.locale,
        value: input.value,
        revision: current ? current.revision + 1 : 1,
        sourceChecksum: input.sourceChecksum ?? current?.sourceChecksum ?? null,
        sourceVersion: input.sourceVersion ?? current?.sourceVersion ?? null,
        origin: input.origin ?? current?.origin ?? null,
        createdAt: current?.createdAt ?? "now",
        updatedAt: "now",
      };
      if (index >= 0) records[index] = next;
      else records.push(next);
      return next;
    },
    async delete() {
      return false;
    },
    async deletePrefix(prefix) {
      removed.push(prefix);
      return 1;
    },
    async submitGuarded(groupKey, key, source, guard, copies) {
      if (!(await guard.run()).rowsWritten) return;
      await this.submit(groupKey, key, source, copies?.length ? copies : undefined);
      return { checksum: "a".repeat(64) };
    },
    async submitIfMissing() { throw new Error("unused"); },
    async submit(groupKey, key, source, copies) {
      submitted.push({ groupKey, key, source, ...(copies ? { copies } : {}) });
    },
    async clear() {},
    async setGroupLocales() {
      return { added: [], removed: [] };
    },
    async progress() {
      return { declared: { sources: 0, targets: 0, translated: 0, expired: 0, untranslated: 0 }, undeclaredSources: 0, groups: [] };
    },
    async listSources() {
      return { items: [], total: 0, page: 1, pageSize: 20, pageCount: 0 };
    },
    async readSource(key) {
      const found = [...submitted].reverse().find((item) => item.key === key);
      const source = found?.source ?? (records.some((item) => item.key === key) ? { alt: "Harbor" } : undefined);
      if (source === undefined) return undefined;
      return {
        key,
        groupKey: found?.groupKey ?? "site",
        sourceLocale: "en",
        updatedAt: "now",
        targets: 0,
        translated: 0,
        expired: 0,
        untranslated: 0,
        version: 1,
        source,
        locales: [],
      };
    },
  };
  return { translation, records, removed, puts, submitted };
}

const unusedCatalog = async () => { throw new Error("Unexpected theme catalog read"); };

describe("cms asset alternative text translations", () => {
  it("clears image translations when the saved alternative text is empty", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "USD",
        domains: [{ host: "alt.example", canonicalPolicy: "independent" }],
      });
      const { translation, removed, submitted } = memoryTranslation();
      const assets = createCmsAssetService(database, {} as Storage, {} as Cache);
      const remote = (await assets.listSources(site.id)).find((source) => source.key === "remote-url");
      assert.ok(remote);
      const image = await assets.createExtension(remote.id, {
        resourceId: "https://example.com/cover.jpg",
        type: "image",
        titleOverride: "Cover",
        remark: "Use as the homepage cover",
        alt: "Harbor",
      });
      const saved = await assets.readExtension(image.extensionId);
      assert.equal(saved.titleOverride, "Cover");
      assert.equal(saved.remark, "Use as the homepage cover");
      assert.deepEqual(submitted, []);
      await reconcileCmsTranslationSources(database, translation, unusedCatalog);
      assert.deepEqual(submitted, [{
        groupKey: "site",
        key: `cms.storage.${image.extensionId}`,
        source: { alt: "Harbor" },
      }]);
      const historicalKey = `cms.storage.${image.extensionId}`;
      await database.prepare("delete from translation_source_intents where key=?").bind(historicalKey).run();
      await database.prepare("update cms_asset_resource_extensions set alt=? where id=?").bind("Current copy", image.extensionId).run();
      await registerHistoricalAssetTranslationSources(database);
      assert.equal((await readCmsTranslationStates(database, [historicalKey])).get(historicalKey)?.state, "pending");
      await reconcileCmsTranslationSources(database, translation, unusedCatalog);
      assert.deepEqual((await translation.readSource(historicalKey))?.source, { alt: "Current copy" });
      const cleared = await assets.updateExtension(image.extensionId, {
        expectedRevision: image.revision,
        alt: null,
      });
      assert.equal(cleared.alt, undefined);
      const key = `cms.storage.${image.extensionId}`;
      assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "clearing");
      const rendered = await translatePageDocuments(database, translation, { ...site, siteId: site.id }, "zh-cn", [key]);
      assert.equal(rendered.value(key), undefined);
      assert.equal(rendered.complete, true);
      await reconcileCmsTranslationSources(database, translation, unusedCatalog);
      assert.deepEqual((await translation.readSource(key))?.source, {});
      assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "empty");
      await assets.updateExtension(image.extensionId, {
        expectedRevision: cleared.revision,
        titleOverride: "Renamed",
      });
      const file = await assets.createExtension(remote.id, {
        resourceId: "https://example.com/notes.pdf",
        type: "file",
        titleOverride: "Notes",
      });
      await assets.updateExtension(file.extensionId, {
        expectedRevision: file.revision,
        alt: null,
      });
      assert.equal(removed.length, 0);
      translation.clear = async () => { throw new Error("translation down"); };
      await assets.deleteExtension(image.extensionId, cleared.revision + 1);
      assert.equal((await reconcileCmsTranslationSources(database, translation, unusedCatalog)).failed, 2);
      assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "retiring");
      translation.clear = async input => {
        if ("key" in input && input.key) removed.push(input.key);
      };
      assert.equal((await reconcileCmsTranslationSources(database, translation, unusedCatalog)).failed, 0);
      assert.deepEqual(removed.sort(), [`cms.link.${image.extensionId}`, key]);
      assert.equal((await readCmsTranslationStates(database, [key])).has(key), false);
      await assert.rejects(() => assets.readExtension(image.extensionId), CmsNotFoundError);
    } finally {
      await close();
    }
  });

  it("copies alternative text translations onto a storage copy and fills gaps on retry", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "USD",
        domains: [{ host: "copy.example", canonicalPolicy: "independent" }],
      });
      const { translation, records, submitted } = memoryTranslation();
      const assets = createCmsAssetService(database, {} as Storage, {} as Cache);
      const storage = (await assets.listSources(site.id)).find((source) => source.key === "storage");
      assert.ok(storage);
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
          .bind(id, "default", "file", `${objectKey}-${id}`, siteStorageMountKey(site.id), path, path, "public", "image", "ready", now, now)
          .run();
      }
      const registered = await assets.ensureStorage({
        siteId: site.id,
        sourceId: storage.id,
        storageEntryId: sourceFileId,
      });
      await assets.updateExtension(registered.assetId, { expectedRevision: registered.asset.revision, alt: "Harbor" });
      await reconcileCmsTranslationSources(database, translation, unusedCatalog);
      records.push({
        key: `cms.storage.${registered.assetId}`,
        locale: "zh-cn",
        value: { alt: "\u6e2f\u53e3" },
        revision: 4,
        sourceChecksum: harborChecksum,
        sourceVersion: 1,
        origin: "translated",
        createdAt: now,
        updatedAt: now,
      });
      records.push({
        key: `cms.storage.${registered.assetId}`,
        locale: "fr",
        value: { title: "Cover" },
        revision: 1,
        sourceChecksum: null,
        sourceVersion: null,
        origin: null,
        createdAt: now,
        updatedAt: now,
      });
      records.push({
        key: `cms.storage.${registered.assetId}`,
        locale: "de",
        value: { alt: "Hafen" },
        revision: 1,
        sourceChecksum: "a".repeat(64),
        sourceVersion: 1,
        origin: "copied",
        createdAt: now,
        updatedAt: now,
      });
      records.push({
        key: `cms.storage.${registered.assetId}`,
        locale: "ja",
        value: { alt: "\u53e4\u3044" },
        revision: 1,
        sourceChecksum: "a".repeat(64),
        sourceVersion: 2,
        origin: "translated",
        createdAt: now,
        updatedAt: now,
      });
      const copied = await assets.ensureStorage({
        siteId: site.id,
        sourceId: storage.id,
        storageEntryId: copyFileId,
        sourceStorageEntryId: sourceFileId,
      });
      assert.equal(copied.created, true);
      await reconcileCmsTranslationSources(database, translation, unusedCatalog);
      const copiedSubmit = submitted.find((item) => item.key === `cms.storage.${copied.assetId}`);
      assert.deepEqual(copiedSubmit?.copies, [{ locale: "zh-cn", value: { alt: "\u6e2f\u53e3" } }]);
      const beforeRetry = submitted.length;
      await assets.ensureStorage({
        siteId: site.id,
        sourceId: storage.id,
        storageEntryId: copyFileId,
        sourceStorageEntryId: sourceFileId,
      });
      assert.equal(submitted.length, beforeRetry);
      await reconcileCmsTranslationSources(database, translation, unusedCatalog);
      assert.equal(submitted.length, beforeRetry + 1);
      await assets.ensureStorage({
        siteId: site.id,
        sourceId: storage.id,
        storageEntryId: copyFileId,
        sourceStorageEntryId: sourceFileId,
      });
      assert.deepEqual(submitted.at(-1)?.copies, [{ locale: "zh-cn", value: { alt: "\u6e2f\u53e3" } }]);
    } finally {
      await close();
    }
  });

  it("copies alternative text translations when an extension is created from another extension", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "USD",
        domains: [{ host: "extension-copy.example", canonicalPolicy: "independent" }],
      });
      const { translation, records, submitted } = memoryTranslation();
      const assets = createCmsAssetService(database, {} as Storage, {} as Cache);
      const remote = (await assets.listSources(site.id)).find((source) => source.key === "remote-url");
      assert.ok(remote);
      const image = await assets.createExtension(remote.id, {
        resourceId: "https://example.com/cover.jpg",
        type: "image",
        alt: "Harbor",
      });
      records.push({
        key: `cms.storage.${image.extensionId}`,
        locale: "zh-cn",
        value: { alt: "\u6e2f\u53e3" },
        revision: 2,
        sourceChecksum: harborChecksum,
        sourceVersion: 1,
        origin: "translated",
        createdAt: "now",
        updatedAt: "now",
      });
      await assert.rejects(
        () => assets.createExtension(remote.id, {
          resourceId: "https://example.com/missing.jpg",
          type: "image",
          alt: "Harbor",
          copyTranslationFromExtensionId: crypto.randomUUID(),
        }),
        CmsValidationError,
      );
      const submittedBefore = submitted.length;
      const copied = await assets.createExtension(remote.id, {
        resourceId: "https://example.com/cover-copy.jpg",
        type: "image",
        alt: "Harbor",
        copyTranslationFromExtensionId: image.extensionId,
      });
      assert.equal(submitted.length, submittedBefore);
      await reconcileCmsTranslationSources(database, translation, unusedCatalog);
      const copySubmit = submitted.slice(submittedBefore).find((item) => item.key === `cms.storage.${copied.extensionId}`);
      assert.deepEqual(copySubmit?.source, { alt: "Harbor" });
      assert.deepEqual(copySubmit?.copies, [{ locale: "zh-cn", value: { alt: "\u6e2f\u53e3" } }]);
      const readSource = translation.readSource;
      translation.readSource = async () => { throw new Error("copy down"); };
      const saved = await assets.createExtension(remote.id, {
        resourceId: "https://example.com/retry.jpg",
        type: "image",
        alt: "Harbor",
        copyTranslationFromExtensionId: image.extensionId,
      });
      const key = `cms.storage.${saved.extensionId}`;
      assert.equal((await reconcileCmsTranslationSources(database, translation, unusedCatalog)).failed, 1);
      assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "pending");
      translation.readSource = readSource;
      assert.equal((await reconcileCmsTranslationSources(database, translation, unusedCatalog)).failed, 0);
      assert.deepEqual(submitted.find(item => item.key === key)?.copies, [{ locale: "zh-cn", value: { alt: "\u6e2f\u53e3" } }]);
    } finally {
      await close();
    }
  });
});
