import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import type { Translation } from "@service/common/translation/contracts.ts";
import { reconcileCmsTranslationSources, readCmsTranslationStates } from "@service/features/cms/translation-sources.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Storage } from "@service/common/storage/contracts.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { createCmsAssetService, readNavigableAssetHref } from "@service/features/cms/asset/service.ts";
import { compileModelFields } from "@service/features/cms/entry/model-fields.ts";
import { decodeEntityValue } from "@service/features/cms/entry/entity-codec.ts";
import { validateValueTypeValue } from "@service/features/cms/value/types.ts";
import { collectValueReferences } from "@service/features/cms/field/structured-references.ts";
import { CmsConflictError, CmsNotFoundError, CmsValidationError } from "@service/features/cms/shared.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { coerceCmsLinkStored, isCmsLinkAssetRef, isCmsLinkStored, isCmsLinkValue } from "@service/features/cms/value/index.ts";

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-link-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...analyticsTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function createSite(database: ReturnType<typeof createSqliteDatabase>, host: string) {
  return createCmsSiteService(database).create({
    defaultLocale: "en",
    supportedLocales: ["en"],
    defaultCurrency: "usd",
    domains: [{ host, canonicalPolicy: "independent" }],
  });
}

function assets(database: ReturnType<typeof createSqliteDatabase>) {
  return createCmsAssetService(database, {} as Storage, {} as Cache);
}

async function siteLinkSource(database: ReturnType<typeof createSqliteDatabase>) {
  const sources = await assets(database).listSources();
  const source = sources.find((item) => item.providerKey === "site-link");
  if (!source) throw new Error("Site link source is missing");
  return source.id;
}

describe("cms links", () => {
  it("stores a custom link on the site-link source and blocks deletion while it is used", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createSite(database, "www.example.com");
      const library = assets(database);
      const listed = await library.listSources();
      assert.equal(listed.find((item) => item.providerKey === "site-link")?.label, "Link");
      assert.equal(listed.some((item) => item.providerKey === "youtube"), true);
      assert.equal(await database.prepare("select name from sqlite_master where name='cms_links'").first(), null);
      const sourceId = await siteLinkSource(database);
      const created = await library.createExtension(sourceId, {
        type: "link",
        titleOverride: "Docs",
        remark: "Handbook",
        resourceId: "https://example.com/docs",
      });
      assert.equal(created.title, "Docs");
      assert.equal(created.remark, "Handbook");
      assert.equal(created.resourceId, "https://example.com/docs");
      assert.equal(created.assetType, "link");
      assert.equal(created.delivery?.url, "https://example.com/docs");
      await database.prepare("update cms_asset_sources set label='Links' where provider_key='site-link'").run();
      assert.equal((await library.listSources()).find((item) => item.providerKey === "site-link")?.label, "Link");
      assert.equal(created.revision, 1);
      assert.equal(isCmsLinkAssetRef({ reference: "asset.link", id: created.assetId }), true);
      assert.equal(isCmsLinkAssetRef({ reference: "link", id: created.assetId }), false);
      assert.equal(isCmsLinkStored({ reference: "asset.link", id: created.assetId, target: "_self" }), true);
      assert.equal(isCmsLinkStored({ reference: "asset.image", id: created.assetId, target: "_blank" }), true);
      assert.equal(isCmsLinkStored({ reference: "module.article", id: created.assetId, target: "_blank" }), true);
      assert.equal(isCmsLinkStored({ reference: "link", id: created.assetId, target: "_self" }), false);
      assert.equal(isCmsLinkStored({ reference: "asset.link", id: created.assetId }), false);
      assert.equal(isCmsLinkStored({ reference: "asset.link", id: created.assetId, title: "Docs", target: "_self" }), false);
      const directAnchor = { href: "#faq", target: "_blank" };
      assert.equal(isCmsLinkValue(directAnchor), true);
      assert.equal(isCmsLinkValue({ href: "#", target: "_self" }), true);
      const directJavascript = { href: "javascript:alert(1)", target: "_self" };
      assert.equal(isCmsLinkValue(directJavascript), true);
      assert.equal(isCmsLinkValue({ href: "/docs", target: "_self" }), false);
      assert.equal(isCmsLinkValue({ href: "https://example.com/docs", target: "_self" }), false);
      assert.equal(isCmsLinkValue({ href: "http://example.com/docs", target: "_self" }), false);
      assert.equal(isCmsLinkValue({ href: "#faq", target: "_self", reference: "asset.link" }), false);
      assert.equal(validateValueTypeValue({ type: "link" }, directAnchor), true);
      assert.equal(validateValueTypeValue({ type: "link" }, directJavascript), true);
      assert.equal(validateValueTypeValue({ type: "links" }, [directAnchor, { reference: "asset.link", id: created.assetId, target: "_self" }]), true);
      assert.deepEqual(collectValueReferences({ type: "link" }, directAnchor), []);
      assert.equal(collectValueReferences({ type: "links" }, [directAnchor, { reference: "asset.link", id: created.assetId, target: "_self" }]).length, 1);
      assert.equal(
        coerceCmsLinkStored({ type: "path", title: "Docs", target: "_self", href: "/docs" }),
        null,
      );
      const kept = decodeEntityValue(compileModelFields("page", [{ key: "body", type: "html" }]).fields[0]!, JSON.stringify({
          content: "<p><a data-cms-ref=\"a\">Docs</a></p>",
          references: [{
            key: "a",
            type: "link",
            value: { target: "_blank", reference: "module.article", id: created.assetId },
          }],
      })) as { content: string; references: { value: unknown }[] };
      assert.match(kept.content, /Docs/);
      assert.deepEqual(kept.references[0]?.value, { target: "_blank", reference: "module.article", id: created.assetId });
      assert.equal(validateValueTypeValue({ type: "html" }, {
        content: "<p><a data-cms-ref=\"a\">Docs</a></p>",
        references: [{
          key: "a",
          type: "link",
          value: { target: "_self", reference: "module.article", id: created.assetId },
        }, {
          key: "b",
          type: "link",
          value: { type: "path", title: "Docs", target: "_self", href: "/docs" },
        }],
      }), false);

      const external = await library.createExtension(sourceId, {
        type: "link",
        titleOverride: "Example",
        resourceId: "https://example.com/start",
      });
      assert.equal(external.remark, undefined);
      const anchor = await library.createExtension(sourceId, {
        type: "link",
        titleOverride: "External reference",
        resourceId: "https://example.com/abc",
      });
      assert.equal(anchor.delivery?.url, "https://example.com/abc");
      const updated = await library.updateExtension(created.assetId, {
        expectedRevision: created.revision,
        remark: null,
        resourceId: "https://example.com/var",
      });
      assert.equal(updated.revision, 2);
      assert.equal(updated.remark, undefined);
      assert.equal(updated.resourceId, "https://example.com/var");
      assert.equal((await library.readExtension(created.assetId)).delivery?.url, "https://example.com/var");
      assert.equal(await readNavigableAssetHref(database, "asset.link", created.assetId), "https://example.com/var");
      await assert.rejects(
        () => library.updateExtension(created.assetId, { expectedRevision: 1, titleOverride: "Stale" }),
        CmsConflictError,
      );
      await assert.rejects(
        () => library.createExtension(sourceId, { type: "link", titleOverride: "Bad", resourceId: "javascript:alert(1)" }),
        CmsValidationError,
      );
      await assert.rejects(
        () => library.createExtension(sourceId, { type: "link", titleOverride: "Bad", resourceId: "#abc" }),
        CmsValidationError,
      );
      for (const resourceId of [" https://example.com/docs", "https://example.com/docs ", "https:/example.com/docs", "https:\\\\example.com/docs", "https://example.com/do\tcs", "https://example.com/docs\u007f"]) {
        await assert.rejects(
          () => library.createExtension(sourceId, { type: "link", titleOverride: "Bad", resourceId }),
          CmsValidationError,
        );
      }
      await assert.rejects(
        () => library.createExtension(sourceId, { type: "link", titleOverride: "Bad", resourceId: "https://example.com/\r\nSet-Cookie: a=1" }),
        CmsValidationError,
      );

      const now = new Date().toISOString();
      await database.prepare("insert into cms_index_references (owner_type,owner_id,field_key,locale,path,resource_type,resource_id,reference_key) values ('site',?,'home','en','$','link',?,'asset.link')")
        .bind(site.id, created.assetId).run();
      await assert.rejects(
        () => library.deleteExtension(created.assetId, updated.revision),
        CmsConflictError,
      );
      await library.deleteExtension(external.assetId, external.revision);
      await assert.rejects(() => library.readExtension(external.assetId), CmsNotFoundError);
    } finally {
      await close();
    }
  });

  it("removes the link title translation when the custom link is deleted", async () => {
    const { database, close } = await openDatabase();
    try {
      await createSite(database, "translations.example.com");
      const removed: string[] = [];
      const submitted: string[] = [];
      const translation = {
        async get() { return undefined; },
        async getMany(keys: readonly string[]) { return keys.map(() => undefined); },
        async list() { return { items: [], total: 0, page: 1, pageSize: 20, pageCount: 0 }; },
        async put() { throw new Error("unused"); },
        async delete() { return false; },
        async deletePrefix(prefix: string) {
          removed.push(prefix);
          return 1;
        },
        async submitGuarded(_groupKey: string, key: string, _source: unknown, guard: Parameters<Translation["submitGuarded"]>[3]) {
          if (!(await guard.run()).rowsWritten) return;
          submitted.push(key);
          return { checksum: "a".repeat(64) };
        },
        async syncGroup() {},
        async clear(input: { key: string }) { removed.push(input.key); },
        async copySource() {},
        async enqueueSource() {},
        async setGroupLocales() { return { added: [], removed: [] }; },
        async progress() {
          return { declared: { sources: 0, targets: 0, translated: 0, expired: 0, untranslated: 0 }, undeclaredSources: 0, groups: [] };
        },
        async listSources() { return { items: [], total: 0, page: 1, pageSize: 20, pageCount: 0 }; },
        async readSource() { return undefined; },
      };
      const library = assets(database);
      const sourceId = await siteLinkSource(database);
      const created = await library.createExtension(sourceId, { type: "link", titleOverride: "Docs", resourceId: "https://example.com/docs" });
      const key = `cms.link.${created.assetId}`;
      assert.equal(submitted.length, 0);
      await reconcileCmsTranslationSources(database, translation as unknown as Translation, async () => { throw new Error("unused"); });
      assert.deepEqual(submitted, [key]);
      const updated = await library.updateExtension(created.assetId, { expectedRevision: created.revision, titleOverride: "New docs" });
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const catalog = async () => { throw new Error("unused"); };
      const prior = reconcileCmsTranslationSources(database, {
        ...translation,
        async submitGuarded(...args: Parameters<typeof translation.submitGuarded>) {
          entered.resolve();
          await release.promise;
          return translation.submitGuarded(...args);
        },
      } as unknown as Translation, catalog);
      await entered.promise;
      try {
        await library.deleteExtension(created.assetId, updated.revision);
        await reconcileCmsTranslationSources(database, translation as unknown as Translation, catalog);
      } finally {
        release.resolve();
        await prior;
      }
      assert.deepEqual(submitted, [key]);
      assert.deepEqual(removed.sort(), [key, `cms.storage.${created.assetId}`]);
      assert.equal((await readCmsTranslationStates(database, [key])).has(key), false);
    } finally {
      await close();
    }
  });

  it("copies a custom link remark and its title translations", async () => {
    const { database, close } = await openDatabase();
    try {
      await createSite(database, "copy.example.com");
      const sources = new Map<string, { groupKey: string; version: number; source: { title: string } }>();
      const submitted: Array<{ key: string; copies?: readonly { locale: string; value: { title: string } }[] }> = [];
      const translation = {
        async get() { return undefined; },
        async getMany(keys: readonly string[]) { return keys.map(() => undefined); },
        async list() {
          return {
            items: [{ origin: "translated", sourceVersion: 1, locale: "zh", value: { title: "\u6587\u6863" } }],
            total: 1,
            page: 1,
            pageSize: 100,
            pageCount: 1,
          };
        },
        async put() { throw new Error("unused"); },
        async delete() { return false; },
        async deletePrefix() { return 0; },
        async submitGuarded(groupKey: string, key: string, source: { title: string }, guard: Parameters<Translation["submitGuarded"]>[3], copies?: readonly { locale: string; value: { title: string } }[]) {
          if (!(await guard.run()).rowsWritten) return;
          sources.set(key, { groupKey, version: 1, source });
          submitted.push({ key, ...(copies ? { copies } : {}) });
          return { checksum: "a".repeat(64) };
        },
        async syncGroup() {},
        async clear() {},
        async copySource() {},
        async enqueueSource() {},
        async setGroupLocales() { return { added: [], removed: [] }; },
        async progress() {
          return { declared: { sources: 0, targets: 0, translated: 0, expired: 0, untranslated: 0 }, undeclaredSources: 0, groups: [] };
        },
        async listSources() { return { items: [], total: 0, page: 1, pageSize: 20, pageCount: 0 }; },
        async readSource(key: string) { return sources.get(key); },
      };
      const library = assets(database);
      const sourceId = await siteLinkSource(database);
      const created = await library.createExtension(sourceId, {
        type: "link",
        titleOverride: "Docs",
        remark: "Handbook",
        resourceId: "https://example.com/docs",
      });
      const reconcile = () => reconcileCmsTranslationSources(database, translation as unknown as Translation, async () => { throw new Error("unused"); });
      await reconcile();
      const copy = await library.createExtension(sourceId, {
        type: "link",
        titleOverride: "Docs",
        resourceId: "https://example.com/docs",
        copyTranslationFromExtensionId: created.assetId,
      });
      assert.notEqual(copy.assetId, created.assetId);
      assert.equal(copy.remark, "Handbook");
      await reconcile();
      assert.deepEqual(submitted.find((item) => item.key === `cms.link.${copy.assetId}`)?.copies, [
        { locale: "zh", value: { title: "\u6587\u6863" } },
      ]);
    } finally {
      await close();
    }
  });
});
