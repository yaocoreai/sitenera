import { pageSnapshotArchivePrefix, pageSnapshotVersionKeys, readPageSnapshot } from "@service/features/cms/page/snapshot.ts";
import { pageSnapshotWorkMarker, unappliedPageSnapshotWork } from "@service/features/cms/page/snapshot-work.ts";
import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import { translationPublicationLocaleTable } from "@service/common/translation/release-tables.ts";
import { documentGenerationKey, htmlDocumentGenerationKey, htmlDocumentPathGenerationKey, localeRoutingCacheGenerationKey, pageDocumentPathGenerationKey, translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { createQueryMemo, withQueryMemo } from "@platform/service/query-memo.ts";
import { runWithWorkersEnvironment } from "@platform/service/host.ts";
import { invalidatePublicFiles, publicFileCacheKey, publicFilesReady, publicFilesVersion, publishPublicFiles, readPublishedFile } from "@service/features/cms/page/published-files.ts";
import { testDouble } from "./test-double.ts";
import type { Translation } from "@service/common/translation/contracts.ts";
import { notifyTranslationRecordsChanged } from "@service/common/translation/follow-up.ts";
import { installEntityFixture, installSiteFieldsFixture, installResetFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { clearPageWarmCache, clearWarmCache, warmTargets as planWarm } from "@service/features/cms/seo-audit/warm.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { adaptPublicPayload } from "@platform/theme/adapt.ts";
import { referenceId } from "@platform/theme/refs.ts";
import { seoHead } from "@platform/theme/seo.ts";
import { configTables } from "@service/common/config/tables.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { json, parseRequestPart, throwContextFailure, type RequestContext } from "@service/common/route/controller.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { createDomain, reorderDomains } from "@service/features/cms/domain/controller.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { saveFixedValues } from "@service/features/cms/field/controller.ts";
import { createCmsManifestService } from "@service/features/cms/manifest/service.ts";
import { purgePublishedCmsDocuments } from "@service/features/cms/page/edge-cache.ts";
import { applyStaticOverrideWork, retireObsoleteStaticPageRoutes } from "@service/features/cms/page/publication.ts";
import { reconcileStaticOverrideWork } from "@service/features/cms/page/static-override-work.ts";
import { readStaticOriginRoutes, reconcileStaticOriginRoutes } from "@service/features/cms/page/static-origin-routes.ts";
import { readConfigPrefixPage } from "@service/common/config/service.ts";
import { recoverPendingPageInvalidations } from "@service/features/cms/page/snapshot-recovery.ts";
import { deleteEntry, publicEntryQuery, updateEntry } from "@service/features/cms/entry/controller.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsInjectionService } from "@service/features/cms/injection/service.ts";
import { createInjection, deleteInjection, updateInjection } from "@service/features/cms/injection/controller.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsAssetService } from "@service/features/cms/asset/service.ts";
import { updateAssetExtension } from "@service/features/cms/asset/controller.ts";
import { siteStorageMountKey } from "@service/features/cms/asset/providers.ts";
import "@service/features/cms/asset/publication.ts";
import { notifyStoragePublicationChanged } from "@service/common/storage/publication.ts";
import { updateAdminStorageEntry } from "@service/common/storage/admin.ts";
import { createPublicPageService, rebuildPublicDocuments, filePathCatalogKey, forgetPublishedPageDocuments, forgetSitePageDocuments, publicPageWarmTargets, readPublicPageIdentity, redirectCatalogKey, refreshPublicHostCache, refreshPublicPathCatalogs, refreshThemeDocumentCache, sitemapScanCacheKey, themeLayoutCacheKey, themeTemplateCacheKey, warmPageSnapshotTargets, warmPublishedPageSnapshots } from "@service/features/cms/page/service.ts";
import { readEntryRecord, pageCacheKey, pageLocaleFillCacheKey, readPageLocaleRecord, refreshEntryRecord, refreshPageLocale } from "@service/features/cms/page/record-cache.ts";
import { assetCacheKey, assetPublicationGenerationKey } from "@service/features/cms/page/ref-type.ts";
import { createCmsRedirectService } from "@service/features/cms/redirect/service.ts";
import { createRedirect, deleteRedirect, updateRedirect } from "@service/features/cms/redirect/controller.ts";
import { createCmsSeoService, defaultSiteSeoContent } from "@service/features/cms/seo/service.ts";
import { saveSeoLocale, saveSeoModule } from "@service/features/cms/seo/controller.ts";
import { CmsConflictError, CmsValidationError } from "@service/features/cms/shared.ts";
import { createCmsSiteFileService } from "@service/features/cms/file/service.ts";
import { createSiteFile, deleteSiteFile } from "@service/features/cms/file/controller.ts";
import { createCmsSiteService, discardCmsSite, patchCmsSiteRecord } from "@service/features/cms/site/service.ts";
import { cmsConfigFrom } from "@service/features/cms/site/document.ts";
import { cmsSiteFieldsConfigKey, saveSiteFields } from "@service/features/cms/site/fields.ts";
import { layoutDetailBase, pageDetailBase, templateDetailBase } from "@service/features/cms/theme/details.ts";
import { deletePageLocale, publishTheme, savePageLocale, updatePageDocument, updateTemplate } from "@service/features/cms/theme/controller.ts";
import { createCmsThemeService, issueEditorTicket, issuePreviewTicket, readPageContentLocale } from "@service/features/cms/theme/service.ts";
import { registerMissingThemeSources } from "@service/features/cms/theme/missing-sources.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import { applyCmsTranslationRecord, handlers as cmsBackgroundHandlers } from "@service/features/cms/background.ts";
import { flushPageHtmlPublicationJob, flushSiteHtmlPublicationJob, warmPageHtmlJob } from "@service/features/cms/page/html-warm.ts";
import { publishTranslationReleaseJob, warmTranslatedHomepagesJob } from "@service/features/cms/translation-job.ts";
import { saveFixedModuleValues } from "@service/features/cms/module/fixed-fields.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { EnqueueJobInput, EnqueueReceipt, Queue } from "@service/common/queue/model/contracts.ts";

async function setHostLocale(database: ReturnType<typeof createSqliteDatabase>, host: string, defaultLocale: string | null) {
  const domains = createCmsDomainService(database);
  const listed = await domains.list("site", { offset: 0, limit: 100 });
  const domain = listed.items.find((item) => item.host === host);
  if (!domain) throw new Error(`Missing domain ${host}`);
  await domains.update(domain.id, { expectedRevision: domain.revision, defaultLocale });
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-public-page-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, translationPublicationLocaleTable, ...configTables, ...analyticsTables, ...chatTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

describe("public page payload", () => {
  it("scans pending publication work in key order and checks applied markers by batch", async () => {
    const { database, close } = await openDatabase();
    try {
      const config = cmsConfigFrom(database);
      const plans = await Promise.all(Array.from({ length: 102 }, (_, index) => {
        const pageId = String(index).padStart(3, "0");
        return config.prepareSet(`cms.site.page-snapshot-work.${pageId}`, { value: { pageId, token: pageId } });
      }));
      await database.batch(plans.flatMap(plan => plan.statements));
      const batches: number[] = [];
      const cache = testDouble<Cache>({ async getMany(keys) {
        batches.push(keys.length);
        return keys.map(key => key.endsWith(":099") || key.endsWith(":100") ? null : "1");
      } });
      const pending: string[] = [];
      for await (const work of unappliedPageSnapshotWork(database, cache)) pending.push(work.pageId);
      assert.deepEqual(batches, [100, 2]);
      assert.deepEqual(pending, ["099", "100"]);
    } finally { await close(); }
  });

  it("shares an uncapped ancestor chain with the page breadcrumbs and structured data", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en", supportedLocales: ["en", "ja"], defaultCurrency: "usd",
        domains: [{ host: "lineage.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString(), themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, {
        key: "page", parentKey: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home",
      });
      const leafModule = await createCmsModuleService(database).create(site.id, {
        key: "detail", parentKey: "page", name: "Detail", type: "page", routePrefix: "details", defaultTemplateKey: "home",
      });
      const properties = [
        { key: "title", type: "text", summary: "title", locale: true },
        { key: "body", type: "text", locale: true },
      ];
      await installEntityFixture(database, module.id, { key: module.key, entryProperties: properties });
      await installEntityFixture(database, leafModule.id, { key: leafModule.key, entryProperties: properties });
      const entries = createCmsEntryService(database);
      const chain: { id: string; path: string; title: string }[] = [];
      for (let level = 1; level <= 11; level++) {
        const title = "Level " + level;
        const entry = await entries.create(level === 11 ? leafModule.id : module.id, {
          parentEntryId: chain.at(-1)?.id,
          page: { routeKey: "/level-" + level, templateKey: "home" },
        });
        assert.ok(entry.page);
        await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { title, ...(level === 1 ? { body: "Untranslated ancestor body" } : {}) } });
        chain.push({ id: entry.id, path: entry.page.fullPath, title });
        if (level === 11) {
          await createCmsSeoService(database).savePage(entry.page.id, {
            content: { title: "Lineage", description: "The current entry", jsonLd: [{ "@type": "BreadcrumbList" }] },
          });
        }
      }
      const url = new URL(chain.at(-1)!.path, "https://lineage.example");
      const raw = await createPublicPageService(database).get({ host: url.host, path: url.pathname });
      assert.equal(raw.kind, "page");
      if (raw.kind !== "page") return;
      const aborted = new AbortController();
      const observed = countMatchingQueries(database, sql => {
        if (/\bcms_pages\b/i.test(sql) && /\bpage_status\b/i.test(sql) && /\broute_path\b/i.test(sql)) aborted.abort();
        return true;
      });
      const complete = countMatchingQueries(database, () => true);
      const input = { host: url.host, path: url.pathname };
      await assert.rejects(createPublicPageService(observed.database).get(input, undefined, aborted.signal), { name: "AbortError" });
      assert.equal((await createPublicPageService(complete.database).get(input)).kind, "page");
      assert.ok(observed.count() < complete.count());
      assert.deepEqual(raw.ancestors, chain.slice(0, -1));
      const lineageCache = new Map<string, string>();
      const lineageBatches: (readonly string[])[] = [];
      const settingsReads = countMatchingQueries(database, sql =>
        /from "?config_records"? where .*\bkey"?\s+in\s*\(\s*\?\s*,\s*\?\s*\)/i.test(sql));
      const cachedPages = createPublicPageService(settingsReads.database, {
        async get(key) { return lineageCache.get(key) ?? null; },
        async getMany(keys) {
          lineageBatches.push(keys);
          return keys.map(key => lineageCache.get(key) ?? null);
        },
        async put(key, value) { lineageCache.set(key, value); },
        async delete(key) { lineageCache.delete(key); },
        async list() { return [...lineageCache.keys()]; },
      });
      for (let visit = 0; visit < 2; visit++) {
        lineageBatches.length = 0;
        const beforeSettings = settingsReads.count();
        const cached = await cachedPages.get({ host: url.host, path: url.pathname });
        assert.equal(cached.kind, "page");
        if (cached.kind === "page") assert.deepEqual(cached.ancestors, raw.ancestors);
        assert.ok(lineageBatches.some(keys => keys.length === 9 && keys.every(key => key.startsWith("page:"))));
        if (visit === 1) assert.equal(settingsReads.count() - beforeSettings, 0);
      }
      const payload = adaptPublicPayload(raw, url);
      assert.equal(payload.kind, "page");
      if (payload.kind !== "page") return;
      const { pageBreadcrumbs } = await import("@platform/theme/breadcrumbs.ts");
      assert.deepEqual(pageBreadcrumbs(payload).map(crumb => crumb.label), chain.map(item => item.title));
      const entities = seoHead(payload).jsonLd.map(item => JSON.parse(item));
      assert.deepEqual(entities.find(item => item["@type"] === "BreadcrumbList")?.itemListElement,
        chain.map(({ title, path }, index) => ({
          "@type": "ListItem", position: index + 1, name: title, item: new URL(path, url).href,
        })));
      await database.prepare("update cms_entry_page set translation_applied=translation_generation").run();
      await database.prepare("update cms_entry_detail set translation_applied=translation_generation").run();
      const localized = createPublicPageService(database, undefined, {
        async getManyWithSource(keys: readonly string[], _locale: string, options?: { repairCache?: boolean }) {
          assert.equal(options?.repairCache, false);
          return keys.map(key => {
            const index = chain.findIndex(item => key === "cms.field.owner.siteModuleEntry." + item.id);
            const source = index < 0 ? {} : { title: chain[index]!.title, ...(index === 0 ? { body: "Untranslated ancestor body" } : {}) };
            const value = index < 0 ? {} : { title: "Translated " + (index + 1) };
            return { source: { version: 1, source }, record: { sourceVersion: 1, value } };
          });
        },
      } as never);
      const localUrl = new URL("/ja" + url.pathname, url);
      const result = await localized.get({ host: url.host, path: localUrl.pathname });
      assert.equal(result.kind, "page");
      if (result.kind !== "page") return;
      assert.equal(result.translationComplete, true);
      assert.equal(result.ancestors[0]?.title, "Translated 1");
      const localPayload = adaptPublicPayload(result, localUrl);
      assert.equal(localPayload.kind, "page");
      if (localPayload.kind === "page") assert.equal(pageBreadcrumbs(localPayload)[0]?.href, "/ja" + chain[0]!.path);
    } finally {
      await close();
    }
  });

  it("renders current fixed module and entry fields", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd", domains: [{ host: "fixed.example", canonicalPolicy: "independent" }] });
      const now = new Date().toISOString(), themeId = crypto.randomUUID(), templateId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(templateId, themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page", moduleProperties: [{ key: "caption", type: "text" }, { key: "secret", type: "text", visibility: "private" }], entryProperties: [{ key: "title", type: "text" }, { key: "secret", type: "text", visibility: "private" }] });
      await saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: module.revision, values: { caption: "Public section", secret: "Private module value" } });
      const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { title: "Current title", secret: "hidden" } });
      const page = await createPublicPageService(database).get({ host: "fixed.example", path: "/" });
      assert.equal(page.kind, "page");
      if (page.kind === "page") {
        assert.equal(page.fields.module?.caption, "Public section");
        assert.equal(page.fields.entry?.title, "Current title");
        assert.equal(page.fields.entry?.secret, undefined);
      }
      const cache = { get: async () => null, getMany: async (keys: readonly string[]) => keys.map(() => null), put: async () => {}, delete: async () => {}, list: async () => [] };
      const base = saveContext(database, cache);
      const context = { ...base, app: { ...base.app, async translation() { return testDouble<Translation>({}); } } };
      const query = { moduleId: module.id, fieldKeys: [], filters: [{ field: "id", operator: "eq", value: entry.id }], pageSize: 1, includeTotal: false };
      const before = await publicEntryQuery({ ...context, body: query });
      assert.equal(Object.hasOwn(before.data, "moduleFields"), false);
      const after = await publicEntryQuery({ ...context, body: { ...query, includeModuleFields: true } });
      assert.deepEqual(after.data.moduleFields, { caption: "Public section" });
      assert.equal(after.data.items[0]?.id, entry.id);
      assert.deepEqual(after.data.items[0]?.fields, {});
      const second = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/new", templateKey: "home" } });
      const migrated = await createPublicPageService(database).get({ host: "fixed.example", path: "/" });
      assert.equal(migrated.kind, "page");
      if (migrated.kind === "page") assert.equal(migrated.fields.entry?.title, "Current title");
      const added = await createPublicPageService(database).get({ host: "fixed.example", path: "/new" });
      assert.equal(added.kind, "page");
      const sitemap = await createPublicPageService(database).get({ host: "fixed.example", path: "/sitemap-page.xml" });
      assert.equal(sitemap.kind, "sitemap");
      if (sitemap.kind === "sitemap" && sitemap.document.type === "urlset") {
        assert.deepEqual(sitemap.document.urls.map((url) => new URL(url.loc).pathname).sort(), ["/", "/new"]);
      }
      await createCmsEntryService(database).update(second.id, { expectedRevision: second.revision, status: "inactive" });
      const afterUnpublish = await createPublicPageService(database).get({ host: "fixed.example", path: "/sitemap-page.xml" });
      assert.equal(afterUnpublish.kind, "sitemap");
      if (afterUnpublish.kind === "sitemap" && afterUnpublish.document.type === "urlset") assert.deepEqual(afterUnpublish.document.urls.map((url) => new URL(url.loc).pathname), ["/"]);
      const themes = createCmsThemeService(database);
      const document = await themes.readPageDocument(entry.page!.id);
      assert.equal(document.entryId, entry.id);
      const saved = await themes.updatePageDocument({ pageId: entry.page!.id, entryId: entry.id, expectedRevision: document.entryRevision, contentJson: '{"slots":{"content":[]}}' });
      assert.equal(saved.entryRevision, document.entryRevision + 1);
      assert.equal((await createCmsEntryService(database).get(entry.id))?.revision, saved.entryRevision);
      await database.prepare("create table if not exists translation_sources (key text primary key)").run();
      const loadCatalog = async () => { throw new Error("Theme catalog requested"); };
      await assert.rejects(registerMissingThemeSources(database, {} as never, loadCatalog), /Theme catalog requested/);
      for (const key of [layoutDetailBase(site.id, themeId), templateDetailBase(site.id, themeId, templateId), pageDetailBase(site.id, module.id, entry.id), pageDetailBase(site.id, module.id, second.id)]) {
        await database.prepare("insert into translation_sources (key) values (?)").bind(key).run();
      }
      await registerMissingThemeSources(database, {} as never, loadCatalog);
      const config = await installSiteFieldsFixture(database, [{ key: "title", type: "text" }]);
      await saveSiteFields(database, { expectedRevision: config.version, values: { title: "Widget site" } });
      const withSiteFields = await createPublicPageService(database).get({ host: "fixed.example", path: "/" });
      assert.equal(withSiteFields.kind, "page");
      if (withSiteFields.kind === "page") {
        assert.equal(withSiteFields.fields.entry?.title, "Current title");
        assert.equal(withSiteFields.fields.site?.title, "Widget site");
      }
      await installResetFixture(database);
      await discardCmsSite(database, undefined, { async clear() {} } as never);
      assert.equal(await database.prepare("select 1 from sqlite_master where type='table' and name='cms_entry_page'").first(), null);
      assert.equal((await database.prepare("select count(*) as count from cms_index_search").first<{ count: number }>())?.count, 0);
      assert.equal(await cmsConfigFrom(database).get(cmsSiteFieldsConfigKey), undefined);
    } finally { await close(); }
  });
  it("returns service payloads for host, locale, files, and pages", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const site = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
        domains: [{ host: "blog.example", canonicalPolicy: "independent" }],
      });
      const pages = createPublicPageService(database);
      const missing = await pages.get({ host: "missing.example", path: "/" });
      assert.equal(missing.kind, "error");
      if (missing.kind === "error") {
        assert.equal(missing.status, 404);
        assert.equal(missing.reason, "no-domain");
        assert.equal(missing.cache, "skip");
        assert.equal(missing.siteId, site.id);
        assert.equal(missing.locale, "en");
        assert.equal(missing.templateKey, "error");
        assert.deepEqual(missing.layout, { slots: {} });
        assert.deepEqual(missing.template, { slots: {} });
        assert.deepEqual(missing.injections, []);
        assert.deepEqual(missing.fields, {});
        assert.deepEqual(missing.refs, {});
        assert.equal(missing.consent, false);
        assert.equal(missing.translationComplete, true);
      }

      const noTheme = await pages.get({ host: "blog.example", path: "/" });
      assert.equal(noTheme.kind, "error");
      if (noTheme.kind === "error") {
        assert.equal(noTheme.reason, "theme-missing");
        assert.equal(noTheme.cache, "skip");
      }

      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      const templateId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Blog", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(templateId, themeId, "home", "Home", "{}", now, now).run();
      const unknownHost = await pages.get({ host: "missing.example", path: "/" });
      assert.equal(unknownHost.kind, "error");
      if (unknownHost.kind === "error") {
        assert.equal(unknownHost.reason, "no-domain");
        assert.equal(unknownHost.themeId, themeId);
        assert.deepEqual(unknownHost.layout, {});
        assert.equal(unknownHost.templateKey, "error");
        assert.deepEqual(unknownHost.template, { slots: {} });
        assert.equal(unknownHost.consent, false);
      }
      const errorTemplateId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(errorTemplateId, themeId, "error", "Error", "{\"slots\":{\"main\":[]}}", now, now).run();
      const templatedError = await pages.get({ host: "missing.example", path: "/missing" });
      assert.equal(templatedError.kind, "error");
      if (templatedError.kind === "error") {
        assert.equal(templatedError.reason, "no-domain");
        assert.equal(templatedError.templateKey, "error");
        assert.deepEqual(templatedError.template, { slots: { main: [] } });
      }

      const locale = await pages.get({ host: "blog.example", path: "/zh-hk/about" });
      assert.equal(locale.kind, "error");
      if (locale.kind === "error") {
        assert.equal(locale.reason, "no-page");
        assert.equal(locale.locale, "en");
      }

      const robots = await pages.get({ host: "blog.example", path: "/robots.txt" });
      assert.equal(robots.kind, "robots");
      if (robots.kind === "robots") assert.match(robots.body, /https:\/\/blog\.example\/sitemap\.xml/);
      const ard = await pages.get({ host: "blog.example", path: "/.well-known/ard.json" });
      const ardView = adaptPublicPayload(ard);
      assert.equal(ardView.kind, "file");
      if (ardView.kind === "file") {
        assert.equal(ardView.status, 200);
        assert.equal(ardView.contentType, "application/json; charset=utf-8");
        const [entry] = JSON.parse(ardView.body ?? "").entries;
        assert.equal(entry.identifier, "urn:air:blog.example:site:sitemap");
        assert.equal(entry.url, "https://blog.example/sitemap.xml");
      }
      const httpRobots = await pages.get({ host: "blog.example", path: "/robots.txt", origin: "http://blog.example/base/" });
      assert.equal(httpRobots.kind, "robots");
      if (httpRobots.kind === "robots") assert.match(httpRobots.body, /http:\/\/blog\.example\/sitemap\.xml/);

      const llms = await pages.get({ host: "blog.example", path: "/llms.txt" });
      assert.equal(llms.kind, "error");
      if (llms.kind === "error") assert.equal(llms.reason, "llms");

      const manifestMissing = await pages.get({ host: "blog.example", path: "/manifest.webmanifest" });
      assert.equal(manifestMissing.kind, "error");
      if (manifestMissing.kind === "error") assert.equal(manifestMissing.reason, "no-manifest");
      const manifests = createCmsManifestService(database);
      const manifest = await manifests.create(site.id, { manifestJson: { name: "Blog" }, status: "active" });
      const webmanifest = await pages.get({ host: "blog.example", path: "/manifest.webmanifest" });
      assert.equal(webmanifest.kind, "manifest");
      if (webmanifest.kind === "manifest") {
        assert.equal(webmanifest.path, "/manifest.webmanifest");
        assert.equal(webmanifest.contentType, "application/manifest+json; charset=utf-8");
        assert.deepEqual(webmanifest.document, { name: "Blog" });
      }
      const browserconfig = await pages.get({ host: "blog.example", path: "/browserconfig.xml" });
      assert.equal(browserconfig.kind, "manifest");
      if (browserconfig.kind === "manifest") {
        assert.equal(browserconfig.path, "/browserconfig.xml");
        assert.equal(browserconfig.contentType, "application/xml; charset=utf-8");
      }
      const memory = new Map<string, string>();
      const cachedPages = createPublicPageService(database, {
        async get(key: string) {
          return memory.get(key) ?? null;
        },
        async getMany(keys: readonly string[]) {
          return keys.map((key) => memory.get(key) ?? null);
        },
        async put(key: string, value: string) {
          memory.set(key, value);
        },
      } as never);
      await manifests.update(manifest.id, { expectedRevision: manifest.revision, status: "inactive" });
      const brokenManifest = await cachedPages.get({ host: "blog.example", path: "/manifest.webmanifest" });
      assert.equal(brokenManifest.kind, "error");
      if (brokenManifest.kind === "error") assert.equal(brokenManifest.reason, "no-manifest");
      await manifests.update(manifest.id, { expectedRevision: manifest.revision + 1, manifestJson: { name: "Fixed" }, status: "active" });
      memory.clear();
      const fixedManifest = await cachedPages.get({ host: "blog.example", path: "/manifest.webmanifest" });
      assert.equal(fixedManifest.kind, "manifest");
      if (fixedManifest.kind === "manifest") {
        assert.deepEqual(fixedManifest.document, { name: "Fixed" });
        assert.equal(fixedManifest.locale, "en");
      }
      const localeManifest = await pages.get({ host: "blog.example", path: "/zh-cn/manifest.webmanifest" });
      assert.equal(localeManifest.kind, "error");
      if (localeManifest.kind === "error") {
        assert.equal(localeManifest.reason, "no-page");
        assert.equal(localeManifest.locale, "zh-cn");
      }
      const blogDomain = site.domains.find((item) => item.host === "blog.example");
      assert.ok(blogDomain);
      const domainManifest = await pages.get({ host: "blog.example", path: "/manifest.webmanifest" });
      assert.equal(domainManifest.kind, "manifest");
      if (domainManifest.kind === "manifest") assert.deepEqual(domainManifest.document, { name: "Fixed" });
      assert.ok(memory.has("manifest"));

      await createCmsSiteFileService(database).create(site.id, {
        path: "/about.txt",
        content: { type: "text", text: "About" },
        contentType: "text/plain; charset=utf-8",
      });
      const file = await pages.get({ host: "blog.example", path: "/about.txt" });
      assert.equal(file.kind, "file");
      if (file.kind === "file") {
        assert.equal(file.body, "About");
        assert.equal(file.contentType, "text/plain; charset=utf-8");
        assert.equal(file.localePrefixed, undefined);
      }
      await createCmsSiteFileService(database).create(site.id, {
        path: "/robots.txt",
        content: { type: "text", text: "file-robots" },
        contentType: "text/plain",
      });
      const reservedRobots = await pages.get({ host: "blog.example", path: "/robots.txt" });
      assert.equal(reservedRobots.kind, "file");
      if (reservedRobots.kind === "file") assert.equal(reservedRobots.body, "file-robots");
      const fileMemory = new Map<string, string>();
      const fileCache = {
        async get(key: string) { return fileMemory.get(key) ?? null; },
        async getMany(keys: readonly string[]) { return keys.map((key) => fileMemory.get(key) ?? null); },
        async put(key: string, value: string) { fileMemory.set(key, value); },
        async delete(key: string) { fileMemory.delete(key); },
        async list() { return [...fileMemory.keys()]; },
      };
      const cachedFiles = createPublicPageService(database, fileCache);
      const cachedFile = await cachedFiles.get({ host: "blog.example", path: "/about.txt" });
      assert.equal(cachedFile.kind, "file");
      const fileCatalog = fileMemory.get(filePathCatalogKey()) ?? "";
      assert.match(fileCatalog, /\/about\.txt/);
      assert.equal(fileCatalog.includes("About"), false);
      fileMemory.clear();
      let redirectReads = 0;
      const failingRedirectDatabase = {
        ...database,
        prepare(sql: string) {
          if (/from "?cms_route_redirects"?/i.test(sql)) {
            redirectReads++;
            throw new Error("Redirect catalog unavailable");
          }
          return database.prepare(sql);
        },
      };
      const coldFiles = createPublicPageService(failingRedirectDatabase, fileCache, undefined, { snapshots: true });
      assert.equal((await coldFiles.get({ host: "blog.example", path: "/about.txt" })).kind, "file");
      assert.equal(redirectReads, 1);
      await assert.rejects(() => coldFiles.get({ host: "blog.example", path: "/absent" }), /Redirect catalog unavailable/);

      const fileSave = countMatchingQueries(database, sql => /from "?cms_route_redirects"?/i.test(sql));
      const catalogContext = saveContext(database, fileCache);
      await createSiteFile({
        ...catalogContext,
        app: { ...catalogContext.app, async database() { return fileSave.database; } },
        body: { path: "/catalog-file.txt", content: { type: "text", text: "Catalog file" }, contentType: "text/plain" },
      });
      assert.equal(fileSave.count(), 0);
      assert.match(fileMemory.get(filePathCatalogKey()) ?? "", /catalog-file\.txt/);

      const redirectSave = countMatchingQueries(database, sql => /from "?cms_files"?/i.test(sql));
      await createRedirect({
        ...catalogContext,
        app: { ...catalogContext.app, async database() { return redirectSave.database; } },
        body: { fromPath: "/catalog-redirect", toPath: "/about.txt" },
      });
      assert.equal(redirectSave.count(), 0);
      const catalogRedirect = await cachedFiles.get({ host: "blog.example", path: "/catalog-redirect" });
      assert.equal(catalogRedirect.kind, "redirect");
      if (catalogRedirect.kind === "redirect") assert.equal(catalogRedirect.location, "/about.txt");
      const sharedErrorKeys = () => [...fileMemory.keys()].filter(key => key.startsWith("public-error-template:v1:"));
      const missingOne = await cachedFiles.get({ host: "blog.example", path: "/missing-one" });
      const missingTwo = await cachedFiles.get({ host: "blog.example", path: "/missing-two" });
      assert.ok(missingOne.kind === "error" && missingTwo.kind === "error");
      assert.equal(missingOne.status, 404);
      assert.deepEqual(missingTwo.template, missingOne.template);
      assert.equal(sharedErrorKeys().length, 1);
      await createRedirect({ ...catalogContext, body: { fromPath: "/missing-two", toPath: "/about.txt" } });
      const repurposed = await cachedFiles.get({ host: "blog.example", path: "/missing-two" });
      assert.equal(repurposed.kind, "redirect");
      await fileCache.put(documentGenerationKey, "new-error-theme-generation");
      assert.equal((await cachedFiles.get({ host: "blog.example", path: "/missing-three" })).kind, "error");
      assert.equal(sharedErrorKeys().length, 2);
      await fileCache.put(documentGenerationKey, "unavailable-error-template");
      const errorKey = themeTemplateCacheKey(site.id, themeId, "error");
      await fileCache.delete(errorKey);
      await fileCache.delete(errorKey + ":read-fill");
      const degradedPages = createPublicPageService({ ...database, prepare(sql: string) {
        if (/\bcms_theme_templates\b/.test(sql)) throw new Error("Error template unavailable");
        return database.prepare(sql);
      } }, fileCache);
      assert.equal((await degradedPages.get({ host: "blog.example", path: "/degraded-error" })).status, 404);
      assert.equal(sharedErrorKeys().length, 2);
      const missingBlob = await pages.get({ host: "blog.example", path: "/about.txt", reason: "file" });
      assert.equal(missingBlob.kind, "error");
      if (missingBlob.kind === "error") {
        assert.equal(missingBlob.reason, "file");
        assert.ok(missingBlob.themeId);
        assert.ok(missingBlob.layout);
        assert.equal(missingBlob.templateKey, "error");
        assert.equal(missingBlob.consent, false);
        assert.ok(Array.isArray(missingBlob.injections));
      }
      const forcedError = await pages.get({ host: "blog.example", path: "/robots.txt", reason: "no-page" });
      assert.equal(forcedError.kind, "error");
      if (forcedError.kind === "error") {
        assert.equal(forcedError.status, 404);
        assert.equal(forcedError.reason, "no-page");
        assert.equal(forcedError.templateKey, "error");
        assert.deepEqual(forcedError.layout, {});
        assert.deepEqual(forcedError.template, { slots: { main: [] } });
      }
      const forcedFile = await pages.get({ host: "blog.example", path: "/about.txt", reason: "no-page" });
      assert.equal(forcedFile.kind, "error");
      if (forcedFile.kind === "error") assert.equal(forcedFile.reason, "no-page");
      const settingPath = await pages.get({ host: "blog.example", path: "/_setting_", reason: "no-page" });
      assert.equal(settingPath.kind, "error");
      if (settingPath.kind === "error") {
        assert.equal(settingPath.status, 404);
        assert.equal(settingPath.reason, "no-page");
        assert.equal("path" in settingPath, false);
        assert.equal(settingPath.locale, "en");
        assert.deepEqual(settingPath.template, { slots: { main: [] } });
      }
      const missingListPage = await pages.get({ host: "blog.example", path: "/zh-cn/about", reason: "pagination" });
      assert.equal(missingListPage.kind, "error");
      if (missingListPage.kind === "error") {
        assert.equal(missingListPage.status, 404);
        assert.equal(missingListPage.locale, "zh-cn");
        assert.equal(missingListPage.localePrefixed, true);
      }
      const ignoredPath = await pages.get({ host: "blog.example", path: "/zh-cn/zh-cn/about", reason: "no-page" });
      assert.equal(ignoredPath.kind, "error");
      if (ignoredPath.kind === "error") {
        assert.equal(ignoredPath.status, 404);
        assert.equal(ignoredPath.reason, "no-page");
        assert.equal(ignoredPath.locale, "en");
        assert.equal(ignoredPath.localePrefixed, undefined);
        assert.equal("path" in ignoredPath, false);
        assert.equal(ignoredPath.templateKey, "error");
      }
      const previewPath = await pages.get({ host: "blog.example", path: "/_preview_", reason: "no-page" });
      assert.equal(previewPath.kind, "error");
      if (previewPath.kind === "error") assert.equal(previewPath.reason, "no-page");
      const prefixedFile = await pages.get({ host: "blog.example", path: "/zh-cn/about.txt" });
      assert.equal(prefixedFile.kind, "error");
      if (prefixedFile.kind === "error") assert.equal(prefixedFile.reason, "no-page");
      await createCmsSiteFileService(database).create(site.id, {
        path: "xxx/dadfsd/sf.txt",
        content: { type: "text", text: "nested" },
        contentType: "text/plain; charset=utf-8",
      });
      const nestedFile = await pages.get({ host: "blog.example", path: "/xxx/dadfsd/sf.txt" });
      assert.equal(nestedFile.kind, "file");
      if (nestedFile.kind === "file") {
        assert.equal(nestedFile.body, "nested");
        assert.equal(nestedFile.localePrefixed, undefined);
      }
      await createCmsSiteFileService(database).create(site.id, {
        path: "/en/dadfsd/sf.txt",
        content: { type: "text", text: "direct" },
        contentType: "text/plain",
      });
      const directLocaleFile = await pages.get({ host: "blog.example", path: "/en/dadfsd/sf.txt" });
      assert.equal(directLocaleFile.kind, "redirect");
      if (directLocaleFile.kind === "redirect") {
        assert.equal(directLocaleFile.status, 301);
        assert.equal(directLocaleFile.location, "/dadfsd/sf.txt");
      }
      await createCmsSiteFileService(database).create(site.id, {
        path: "/xx/dadfsd/sf.txt",
        content: { type: "text", text: "letters" },
        contentType: "text/plain",
      });
      const unknownPrefixFile = await pages.get({ host: "blog.example", path: "/xx/dadfsd/sf.txt" });
      assert.equal(unknownPrefixFile.kind, "file");
      if (unknownPrefixFile.kind === "file") assert.equal(unknownPrefixFile.body, "letters");
      await createCmsSiteFileService(database).create(site.id, {
        path: "/fasfs",
        content: { type: "text", text: "exact" },
        contentType: "text/plain",
      });
      const exactFile = await pages.get({ host: "blog.example", path: "/fasfs" });
      assert.equal(exactFile.kind, "file");
      if (exactFile.kind === "file") {
        assert.equal(exactFile.body, "exact");
        assert.equal(exactFile.localePrefixed, undefined);
      }
      const prefixedExact = await pages.get({ host: "blog.example", path: "/zh-cn/fasfs" });
      assert.equal(prefixedExact.kind, "error");
      if (prefixedExact.kind === "error") assert.equal(prefixedExact.reason, "no-page");
      const shortPrefixedExact = await pages.get({ host: "blog.example", path: "/ss/fasfs" });
      assert.notEqual(shortPrefixedExact.kind, "file");
      const longPrefixedExact = await pages.get({ host: "blog.example", path: "/ss-ss/fasfs" });
      assert.notEqual(longPrefixedExact.kind, "file");
      await createCmsSiteFileService(database).create(site.id, {
        path: "/aa-aa/dsfsd/fdsf",
        content: { type: "text", text: "hyphen" },
        contentType: "text/plain",
      });
      const hyphenFile = await pages.get({ host: "blog.example", path: "/aa-aa/dsfsd/fdsf" });
      assert.equal(hyphenFile.kind, "file");
      if (hyphenFile.kind === "file") assert.equal(hyphenFile.body, "hyphen");
      await createCmsSiteFileService(database).create(site.id, {
        path: "/shared.txt",
        content: { type: "text", text: "all" },
        contentType: "text/plain",
      });
      const sharedFile = await pages.get({ host: "blog.example", path: "/shared.txt" });
      assert.equal(sharedFile.kind, "file");
      if (sharedFile.kind === "file") assert.equal(sharedFile.body, "all");
      await setHostLocale(database, "blog.example", "zh-cn");
      const sharedChinese = await pages.get({ host: "blog.example", path: "/shared.txt" });
      assert.equal(sharedChinese.kind, "file");
      if (sharedChinese.kind === "file") {
        assert.equal(sharedChinese.body, "all");
        assert.equal(sharedChinese.locale, "zh-cn");
        assert.equal(sharedChinese.localePrefixed, undefined);
      }
      await setHostLocale(database, "blog.example", null);
      await createCmsSiteFileService(database).create(site.id, {
        domainId: blogDomain.id,
        path: "/shared.txt",
        content: { type: "text", text: "domain" },
        contentType: "text/plain",
      });
      await setHostLocale(database, "blog.example", "zh-cn");
      const domainFile = await pages.get({ host: "blog.example", path: "/shared.txt" });
      assert.equal(domainFile.kind, "file");
      if (domainFile.kind === "file") {
        assert.equal(domainFile.body, "domain");
        assert.equal(domainFile.locale, "zh-cn");
        assert.equal(domainFile.localePrefixed, undefined);
      }
      await setHostLocale(database, "blog.example", null);
      await createCmsSiteFileService(database).create(site.id, {
        path: "/page.html",
        content: { type: "text", text: "<p>Page</p>" },
        contentType: "text/plain; charset=utf-8",
      });
      const html = await pages.get({ host: "blog.example", path: "/page.html" });
      assert.equal(html.kind, "file");
      if (html.kind === "file") assert.equal(html.contentType, "text/plain; charset=utf-8");
      await assert.rejects(() => pages.get({ host: "blog.example", path: "/\\evil.com/" }), CmsValidationError);
      await assert.rejects(() => pages.get({ host: "blog.example", path: "//about.txt" }), CmsValidationError);
      await database.prepare(
        "insert into cms_files (id, path, content_json, content_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'active', 1, ?, ?)",
      ).bind(crypto.randomUUID(), "/broken.txt", "{", "text/plain", now, now).run();
      await database.prepare(
        "insert into cms_files (id, path, content_json, content_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'active', 1, ?, ?)",
      ).bind(crypto.randomUUID(), "/typed.txt", JSON.stringify({ type: "text", text: "hi" }), "text/plain\r\nSet-Cookie: a=1", now, now).run();
      const typed = await pages.get({ host: "blog.example", path: "/typed.txt" });
      assert.equal(typed.kind, "error");
      if (typed.kind === "error") assert.equal(typed.reason, "file");
      const broken = await pages.get({ host: "blog.example", path: "/broken.txt" });
      assert.equal(broken.kind, "error");
      if (broken.kind === "error") assert.equal(broken.reason, "file");

      await createCmsRedirectService(database).create(site.id, { fromPath: "/old", toPath: "/new", statusCode: 301 });
      const redirect = await pages.get({ host: "blog.example", path: "/old", search: "utm=1" });
      assert.equal(redirect.kind, "redirect");
      if (redirect.kind === "redirect") {
        assert.equal(redirect.status, 301);
        assert.equal(redirect.location, "/new?utm=1");
        assert.equal(redirect.cache, "no-store");
      }
      const prefixedRedirect = await pages.get({ host: "blog.example", path: "/zh-cn/old", search: "utm=1" });
      assert.equal(prefixedRedirect.kind, "error");
      if (prefixedRedirect.kind === "error") assert.equal(prefixedRedirect.reason, "no-page");
      await patchCmsSiteRecord(database, { supportedLocales: ["en", "zh-cn", "ja", "ss", "ss-ss"] });
      await createCmsRedirectService(database).create(site.id, { fromPath: "/ja/stay", toPath: "/kept" });
      const directRedirect = await pages.get({ host: "blog.example", path: "/ja/stay" });
      assert.equal(directRedirect.kind, "redirect");
      if (directRedirect.kind === "redirect") {
        assert.equal(directRedirect.location, "/kept");
        assert.equal(directRedirect.locale, "en");
      }
      const prefixedStay = await pages.get({ host: "blog.example", path: "/ss/ja/stay" });
      assert.notEqual(prefixedStay.kind, "redirect");
      const longPrefixedStay = await pages.get({ host: "blog.example", path: "/ss-ss/ja/stay" });
      assert.notEqual(longPrefixedStay.kind, "redirect");
      const shapedRedirects = createCmsRedirectService(database);
      const rootRedirect = await shapedRedirects.create(site.id, { fromPath: "/", toPath: "/home-target" });
      const shortRedirect = await shapedRedirects.create(site.id, { fromPath: "/ss", toPath: "/short-target" });
      const longRedirect = await shapedRedirects.create(site.id, { fromPath: "/ss-ss", toPath: "/long-target" });
      const rootGo = await pages.get({ host: "blog.example", path: "/" });
      assert.equal(rootGo.kind, "redirect");
      if (rootGo.kind === "redirect") assert.equal(rootGo.location, "/home-target");
      const shortGo = await pages.get({ host: "blog.example", path: "/ss" });
      assert.equal(shortGo.kind, "redirect");
      if (shortGo.kind === "redirect") assert.equal(shortGo.location, "/short-target");
      const longGo = await pages.get({ host: "blog.example", path: "/ss-ss" });
      assert.equal(longGo.kind, "redirect");
      if (longGo.kind === "redirect") assert.equal(longGo.location, "/long-target");
      await shapedRedirects.delete(rootRedirect.id, rootRedirect.revision);
      await shapedRedirects.delete(shortRedirect.id, shortRedirect.revision);
      await shapedRedirects.delete(longRedirect.id, longRedirect.revision);
      const shapedFiles = createCmsSiteFileService(database);
      const rootFile = await shapedFiles.create(site.id, { path: "/", content: { type: "text", text: "root-file" }, contentType: "text/plain" });
      const shortFile = await shapedFiles.create(site.id, { path: "/ss", content: { type: "text", text: "short-file" }, contentType: "text/plain" });
      const longFile = await shapedFiles.create(site.id, { path: "/ss-ss", content: { type: "text", text: "long-file" }, contentType: "text/plain" });
      const rootFileHit = await pages.get({ host: "blog.example", path: "/" });
      assert.equal(rootFileHit.kind, "file");
      if (rootFileHit.kind === "file") assert.equal(rootFileHit.body, "root-file");
      const shortFileHit = await pages.get({ host: "blog.example", path: "/ss" });
      assert.equal(shortFileHit.kind, "file");
      if (shortFileHit.kind === "file") {
        assert.equal(shortFileHit.body, "short-file");
        assert.equal(shortFileHit.localePrefixed, undefined);
      }
      const longFileHit = await pages.get({ host: "blog.example", path: "/ss-ss" });
      assert.equal(longFileHit.kind, "file");
      if (longFileHit.kind === "file") assert.equal(longFileHit.body, "long-file");
      const foldedWhileSupported = await pages.get({ host: "blog.example", path: "/ss/fasfs" });
      assert.notEqual(foldedWhileSupported.kind, "file");
      const longFoldedWhileSupported = await pages.get({ host: "blog.example", path: "/ss-ss/fasfs" });
      assert.notEqual(longFoldedWhileSupported.kind, "file");
      const shortPrefixedManifest = await pages.get({ host: "blog.example", path: "/ss/manifest.webmanifest" });
      assert.equal(shortPrefixedManifest.kind, "error");
      if (shortPrefixedManifest.kind === "error") {
        assert.equal(shortPrefixedManifest.reason, "no-page");
        assert.equal(shortPrefixedManifest.locale, "ss");
      }
      await shapedFiles.delete(rootFile.id, rootFile.revision);
      await shapedFiles.delete(shortFile.id, shortFile.revision);
      await shapedFiles.delete(longFile.id, longFile.revision);
      await createCmsSiteFileService(database).create(site.id, {
        path: "/ja/notes.txt",
        content: { type: "text", text: "notes" },
        contentType: "text/plain",
      });
      const localeShapedFile = await pages.get({ host: "blog.example", path: "/ja/notes.txt" });
      assert.equal(localeShapedFile.kind, "file");
      if (localeShapedFile.kind === "file") {
        assert.equal(localeShapedFile.body, "notes");
        assert.equal(localeShapedFile.locale, "en");
        assert.equal(localeShapedFile.localePrefixed, undefined);
      }
      await patchCmsSiteRecord(database, { supportedLocales: ["en", "zh-cn"] });
      await assert.rejects(
        () => createCmsRedirectService(database).create(site.id, { fromPath: "/old?x=1", toPath: "/new" }),
        CmsValidationError,
      );
      await database.prepare("update cms_route_redirects set to_path=? where from_path=?").bind("/new?keep=1", "/old").run();
      const merged = await pages.get({ host: "blog.example", path: "/old", search: "utm=1" });
      assert.equal(merged.kind, "redirect");
      if (merged.kind === "redirect") assert.equal(merged.location, "/new?keep=1&utm=1");
      await database.prepare("update cms_route_redirects set to_path=? where from_path=?").bind("/\\evil.com", "/old").run();
      const escaped = await pages.get({ host: "blog.example", path: "/old" });
      assert.notEqual(escaped.kind, "redirect");
      await database.prepare("update cms_route_redirects set to_path=? where from_path=?").bind("/new\r\nSet-Cookie: a=1", "/old").run();
      const headerBreak = await pages.get({ host: "blog.example", path: "/old" });
      assert.notEqual(headerBreak.kind, "redirect");
      await assert.rejects(() => pages.get({ host: "blog.example", path: "//about.txt", search: "utm=1\r\nSet-Cookie: a=1" }), CmsValidationError);

      const sitemap = await pages.get({ host: "blog.example", path: "/zh-cn/sitemap.xml" });
      assert.equal(sitemap.kind, "error");
      if (sitemap.kind === "error") {
        assert.equal(sitemap.reason, "no-page");
        assert.equal(sitemap.locale, "zh-cn");
      }

      const modules = createCmsModuleService(database);
      await assert.rejects(() => modules.create(site.id, { key: "en", name: "En", type: "page", routePrefix: "en" }), CmsValidationError);
      await assert.rejects(() => modules.create(site.id, { key: "zhcn", name: "Zh", type: "page", routePrefix: "Zh-CN" }), CmsValidationError);
      await assert.rejects(() => modules.create(site.id, { key: "enus", name: "En", type: "page", routePrefix: "/EN-US" }), CmsValidationError);
      const home = await modules.create(site.id, { key: "home", parentKey: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, home.id, { key: home.key, entryProperties: [{ key: "headline", type: "text", locale: true }] });
      const entries = createCmsEntryService(database);
      await assert.rejects(
        () => entries.create(home.id, { page: { routeKey: "/go", templateKey: "home", includeInSitemap: true } }),
        CmsValidationError,
      );
      await assert.rejects(
        () => entries.create(home.id, { page: { routeKey: "/zh-cn", templateKey: "home", includeInSitemap: true } }),
        CmsValidationError,
      );
      const homeEntry = await entries.create(home.id, { page: { routeKey: "/", templateKey: "home", includeInSitemap: true } });
      await assert.rejects(
        () => entries.create(home.id, { page: { routeKey: "/error-page", templateKey: "error", includeInSitemap: false } }),
        /The error template cannot be used by a page/,
      );
      await assert.rejects(
        () => modules.create(site.id, { key: "errormodule", name: "Error", type: "page", routePrefix: "errormodule", defaultTemplateKey: "error" }),
        /The error template cannot be used by a page/,
      );
      const blockedEntry = await entries.create(home.id, { page: { routeKey: "/blocked-template", templateKey: "home" } });
      assert.ok(blockedEntry.page);
      await createCmsSeoService(database).savePage(blockedEntry.page.id, { includeInSitemap: false, noindex: false, content: null });
      await database.prepare("update cms_pages set template_key=? where id=?").bind("error", blockedEntry.page.id).run();
      const blockedPage = await pages.get({ host: "blog.example", path: "/blocked-template" });
      assert.equal(blockedPage.kind, "error");
      if (blockedPage.kind === "error") assert.equal(blockedPage.reason, "no-template");
      await database.prepare("update cms_entry_home set field_headline=? where id=?").bind("Source", homeEntry.id).run();
      const translatedPages = createPublicPageService(database, undefined, {
        async getManyWithSource(keys: readonly string[]) {
          return keys.map((key) => ({ source: { version: 2, source: { headline: "Source" } }, record: { sourceVersion: 1, value: { value: "Translated" } } }));
        },
        async submit() {
          return undefined;
        },
        async readSource() {
          return undefined;
        },
      } as never);
      const staleHeadline = await translatedPages.get({ host: "blog.example", path: "/zh-cn" });
      assert.equal(staleHeadline.kind, "page");
      if (staleHeadline.kind === "page") {
        assert.equal(staleHeadline.fields.entry?.headline, "Source");
      }
      const domainId = site.domains[0]?.id;
      assert.ok(domainId);
      const seos = createCmsSeoService(database);
      await seos.ensureSite({ title: "Domain" });
      await database.prepare("update cms_theme_templates set content_json=? where id=?").bind(JSON.stringify({
          lists: [
            { moduleKey: "home", filters: [{ field: "missing", operator: "eq", value: "x" }] },
            { moduleKey: "home", filters: Array.from({ length: 10 }, () => ({ field: "id", operator: "eq", value: crypto.randomUUID() })) },
          ],
        }), templateId).run();
      const hostMemory = new Map<string, string>();
      const hostCache = {
        async get(key: string) { return hostMemory.get(key) ?? null; },
        async put(key: string, value: string) { hostMemory.set(key, value); },
        async delete(key: string) { hostMemory.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { return [...hostMemory.keys()]; },
      };
      const watched = createPublicPageService(database, hostCache as never);
      const published = await watched.get({ host: "blog.example", path: "/" });
      assert.equal(published.kind, "page");
      if (published.kind === "page") assert.equal(published.themeId, themeId);
      assert.equal(hostMemory.has("config:record:cms.site"), true);
      assert.equal(hostMemory.has("config:record:cms.site.domains"), true);
      const legacyHost = JSON.parse(hostMemory.get("host:blog.example")!);
      delete legacyHost.defaultCurrency;
      hostMemory.set("host:blog.example", JSON.stringify(legacyHost));
      const refreshedHost = await watched.get({ host: "blog.example", path: "/" });
      assert.equal(refreshedHost.kind === "page" && refreshedHost.defaultCurrency, "USD");
      const replacementId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(replacementId, "Next", "{}", now, now).run();
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), replacementId, "home", "Home", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: replacementId });
      const stale = await watched.get({ host: "blog.example", path: "/" });
      assert.equal(stale.kind, "page");
      if (stale.kind === "page") assert.equal(stale.themeId, themeId);
      hostMemory.set("host:old.example", "{}");
      await refreshPublicHostCache(database, hostCache as never, site.id, ["old.example"]);
      assert.equal(hostMemory.has("host:old.example"), false);
      assert.equal(hostMemory.has("config:record:cms.site"), true);
      assert.equal(hostMemory.has("config:record:cms.site.domains"), true);
      assert.equal(JSON.parse(hostMemory.get("host:blog.example")!).themeId, replacementId);
      const fresh = await watched.get({ host: "blog.example", path: "/" });
      assert.equal(fresh.kind, "page");
      if (fresh.kind === "page") assert.equal(fresh.themeId, replacementId);
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });

      const secret = await modules.create(site.id, { key: "secret", name: "Secret", type: "model", parentKey: "home", visibility: "private" });
      const notes = await modules.create(site.id, { key: "notes", name: "Notes", type: "model", visibility: "public", parentKey: "home" });
      const paused = await modules.create(site.id, { key: "paused", name: "Paused", type: "model", parentKey: "home", status: "inactive" });
      const rules = [
        { key: "home-topics", type: "modules", reference: home.key },
        { key: "internal-topics", type: "modules", reference: secret.key },
        { key: "paused-topics", type: "modules", reference: paused.key },
        { key: "hidden-source", type: "modules", reference: home.key, visibility: "private" as const },
      ];
      await installEntityFixture(database, paused.id, { key: paused.key });
      for (const module of [notes, secret]) {
        await installEntityFixture(database, module.id, { key: module.key, entryProperties: rules });
        const declared = rules.map(({ key }) => ({ key, field: key }));
        await database.prepare("update cms_modules set fixed_schema_json=json_set(fixed_schema_json,'$.categoryLists',json(?)) where id=?")
          .bind(JSON.stringify(declared), module.id).run();
        assert.deepEqual((await modules.get(module.id))?.categoryLists, declared);
      }
      const directNote = await entries.create(notes.id, { parentEntryId: homeEntry.id });
      const privateTopic = await entries.create(secret.id, {});
      await saveFixedEntryValues(database, {
        entryId: directNote.id, expectedRevision: directNote.revision,
        values: {
          "home-topics": [{ reference: "module.home", id: homeEntry.id }],
          "internal-topics": [{ reference: "module.secret", id: privateTopic.id }],
        },
      });
      const publicScope = { listKey: "home-topics", categoryEntryId: homeEntry.id };
      const privateScope = { listKey: "internal-topics", categoryEntryId: privateTopic.id };
      assert.deepEqual((await entries.query(notes.id, { categoryList: publicScope }, { publicAccess: true })).items.map(({ id }) => id), [directNote.id]);
      assert.deepEqual((await entries.query(notes.id, { categoryList: privateScope })).items.map(({ id }) => id), [directNote.id]);
      assert.equal((await entries.query(notes.id, { categoryList: privateScope }, { publicAccess: true })).total, 0);
      const page = await pages.get({ host: "blog.example", path: "/" });
      assert.equal(page.kind, "page");
      if (page.kind === "page") {
        assert.equal(page.defaultCurrency, "USD");
        const adapted = adaptPublicPayload(page, new URL("https://blog.example/"));
        assert.equal(adapted.kind === "page" && adapted.site.defaultCurrency, "USD");
        assert.deepEqual(page.childList, { moduleId: notes.id, moduleKey: notes.key, ids: [directNote.id] });
        assert.deepEqual(adapted.kind === "page" && adapted.childList, page.childList);
        assert.equal(adapted.kind === "page" && adapted.parentModule?.id, home.id);
        assert.equal(adapted.kind === "page" && adapted.parentEntry, null);
        assert.equal(page.moduleId, home.id);
        assert.equal(page.moduleKey, "home");
        assert.equal(page.moduleName, "Home");
        assert.equal(page.moduleRoutePrefix, "");
        const indexed = page.modules.find((item) => item.key === "home");
        assert.equal(indexed?.id, home.id);
        assert.equal(indexed?.name, "Home");
        assert.equal(indexed?.routePrefix, "");
        assert.equal(indexed?.parentKey, "home");
        const child = page.modules.find((item) => item.key === "notes");
        assert.equal(child?.id, notes.id);
        assert.equal(child?.parentKey, "home");
        const publicLists = [{ key: "home-topics", field: "home-topics" }];
        assert.deepEqual(adapted.kind === "page" && adapted.modules.find((item) => item.key === notes.key)?.categoryLists, publicLists);
        const hidden = page.modules.find((item) => item.key === "secret");
        assert.equal(hidden?.id, secret.id);
        assert.equal(hidden?.name, "Secret");
        assert.equal(adapted.kind === "page" && adapted.modules.find((item) => item.key === secret.key)?.categoryLists, undefined);
        assert.equal(page.modules.some((item) => item.key === "paused"), false);
        assert.equal(page.templateKey, "home");
        assert.equal("lists" in page, false);
        assert.equal(page.cache, "public");
        assert.deepEqual(page.analytics, { enabled: true, consent: "exempt" });
        assert.equal(page.seo && typeof page.seo === "object" && !Array.isArray(page.seo) ? (page.seo as { title?: string }).title : undefined, "Domain");
        assert.equal(page.localePrefixed, undefined);
      }
      const prefixedHome = await pages.get({ host: "blog.example", path: "/zh-cn" });
      assert.equal(prefixedHome.kind, "page");
      if (prefixedHome.kind === "page") {
        assert.equal(prefixedHome.seo && typeof prefixedHome.seo === "object" && !Array.isArray(prefixedHome.seo) ? (prefixedHome.seo as { title?: string }).title : undefined, "Domain");
        assert.equal(prefixedHome.localePrefixed, true);
      }
      const missingPrefixed = await pages.get({ host: "blog.example", path: "/zh-cn/missing-page" });
      assert.equal(missingPrefixed.kind, "error");
      if (missingPrefixed.kind === "error") assert.equal(missingPrefixed.localePrefixed, true);

      const parent = await entries.create(home.id, { page: { routeKey: "guide", templateKey: "home" } });
      assert.ok(parent.page);
      const pageId = parent.page.id;
      await createCmsSeoService(database).savePage(pageId, { includeInSitemap: false, noindex: false, content: null });
      const warmTargets = await publicPageWarmTargets(database, "blog.example", { pageId });
      assert.deepEqual(warmTargets, [
        { url: "https://blog.example/guide", locale: "en" },
        { url: "https://blog.example/zh-cn/guide", locale: "zh-cn" },
      ]);
      const warmContext = {
        ...saveContext(database, { get: async () => null, put: async () => {}, delete: async () => {}, list: async () => [] }),
        app: { database: async () => database, platform: { mode: "development" }, configuration: {} },
        query: { pageId: [pageId], locale: ["zh-cn"] },
      } as unknown as RequestContext;
      assert.deepEqual((await planWarm(warmContext)).data, [
        { url: "http://localhost:3000/zh-cn/guide", locale: "zh-cn" },
      ]);
      const targetDomains = createCmsDomainService(database);
      const localeDomain = await targetDomains.create(site.id, {
        host: "guide.example", canonicalPolicy: "independent", defaultLocale: "zh-cn",
      });
      let separateScans = 0;
      const separateQueries = countMatchingQueries(database, sql => {
        if (sql.includes("seo_locale.locale as noindex_locale")) separateScans++;
        return /^select\b/i.test(sql);
      });
      const separate = (await Promise.all(["blog.example", localeDomain.host].map(host =>
        publicPageWarmTargets(separateQueries.database, host, { pageId }),
      ))).flat();
      let batchedScans = 0;
      const batchedQueries = countMatchingQueries(database, sql => {
        if (sql.includes("seo_locale.locale as noindex_locale")) batchedScans++;
        return /^select\b/i.test(sql);
      });
      const batched = await publicPageWarmTargets(batchedQueries.database, ["blog.example", "missing.example", localeDomain.host], { pageId });
      assert.deepEqual(batched, [
        ...warmTargets,
        { url: "https://guide.example/en/guide", locale: "en" },
        { url: "https://guide.example/guide", locale: "zh-cn" },
      ]);
      assert.deepEqual(batched, separate);
      assert.deepEqual(await publicPageWarmTargets(database, ["blog.example", localeDomain.host], { pageId, locale: "ZH-CN" }), [
        { url: "https://blog.example/zh-cn/guide", locale: "zh-cn" },
        { url: "https://guide.example/guide", locale: "zh-cn" },
      ]);
      assert.equal(separateScans, 2);
      assert.equal(batchedScans, 1);
      assert.equal(batchedQueries.count() * 2, separateQueries.count());
      await targetDomains.delete(localeDomain.id, localeDomain.revision);

      await entries.update(homeEntry.id, { expectedRevision: homeEntry.revision, parentEntryId: parent.id });
      const withParent = await pages.get({ host: "blog.example", path: "/" });
      assert.equal(withParent.kind, "page");
      if (withParent.kind === "page") {
        const parentRecord = withParent.parent && typeof withParent.parent === "object" && !Array.isArray(withParent.parent) ? withParent.parent as { entryId?: string; moduleKey?: string; moduleName?: string; moduleRoutePrefix?: string } : undefined;
        assert.equal(parentRecord?.entryId, parent.id);
        assert.equal(parentRecord?.moduleKey, "home");
        assert.equal(parentRecord?.moduleName, "Home");
        assert.equal(parentRecord?.moduleRoutePrefix, "");
      }
      await database.prepare("update cms_themes set content_json=? where id=?").bind(JSON.stringify({ slots: { header: [{ key: "post-list", settings: { moduleKey: "home", limit: 1, sort: "createdAt" } }] } }), themeId).run();
      const fromSection = await pages.get({ host: "blog.example", path: "/" });
      assert.equal(fromSection.kind, "page");
      if (fromSection.kind === "page") assert.equal("lists" in fromSection, false);

      const otherThemeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(otherThemeId, "Draft", "{}", now, now).run();
      const previewCache = new Map<string, string>();
      const previewTtls = new Map<string, number | undefined>();
      const cache = {
        get: async (key: string) => previewCache.get(key) ?? null,
        put: async (key: string, value: string, options?: { expirationTtl?: number }) => {
          previewCache.set(key, value);
          previewTtls.set(key, options?.expirationTtl);
        },
        delete: async (key: string) => { previewCache.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        list: async () => [...previewCache.keys()],
      };
      const ticket = await issuePreviewTicket(database, cache, { siteId: site.id, themeId: otherThemeId, path: "/" });
      assert.match(ticket.ticket, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.equal(ticket.url, `https://blog.example/?ticket=${ticket.ticket}`);
      assert.equal(ticket.ticket.includes("preview-ticket:"), false);
      const ticketKey = `preview-ticket:${ticket.ticket}`;
      assert.equal(previewTtls.get(ticketKey), 24 * 60 * 60);
      const lifetime = Date.parse(ticket.expiresAt) - Date.now();
      assert.ok(lifetime > 23 * 60 * 60 * 1000 && lifetime <= 24 * 60 * 60 * 1000);
      const issued = JSON.parse(previewCache.get(ticketKey) ?? "") as { themeId: string; durationSeconds: number; maxExpiresAt: string };
      assert.equal(issued.themeId, otherThemeId);
      assert.equal(issued.durationSeconds, 24 * 60 * 60);
      const maxLifetime = Date.parse(issued.maxExpiresAt) - Date.now();
      assert.ok(maxLifetime > 6 * 24 * 60 * 60 * 1000 && maxLifetime <= 7 * 24 * 60 * 60 * 1000);
      const local = await issuePreviewTicket(database, cache, {
        siteId: site.id,
        themeId: otherThemeId,
        path: "/",
        locale: "zh-cn",
        mode: "development",
        serviceOrigin: "http://127.0.0.1:3000",
      });
      assert.equal(local.url, `http://127.0.0.1:3000/zh-cn?ticket=${local.ticket}`);
      const previewPages = createPublicPageService(database, cache);
      const ignoredPreview = await previewPages.get({ host: "blog.example", path: "/", ticket: crypto.randomUUID() });
      assert.equal(ignoredPreview.kind, "page");
      if (ignoredPreview.kind === "page") {
        assert.equal(ignoredPreview.cache, "public");
        assert.equal(ignoredPreview.preview, undefined);
        assert.equal(ignoredPreview.previewTicket, undefined);
      }
      const robotsWithTicket = await previewPages.get({ host: "blog.example", path: "/robots.txt", ticket: ticket.ticket });
      assert.equal(robotsWithTicket.kind, "file");
      if (robotsWithTicket.kind === "file") {
        assert.equal(robotsWithTicket.body, "file-robots");
        assert.equal("preview" in robotsWithTicket, false);
      }
      const preview = await previewPages.get({ host: "blog.example", path: "/", ticket: ticket.ticket });
      assert.equal(preview.kind, "error");
      if (preview.kind === "error") {
        assert.equal(preview.reason, "no-template");
        assert.equal(preview.cache, "no-store");
        assert.equal(preview.preview, true);
        assert.equal(preview.previewTicket, ticket.ticket);
        assert.equal(preview.templateKey, "error");
        assert.equal(preview.consent, false);
        assert.equal(preview.analytics, undefined);
      }
      const comfortable = JSON.parse(previewCache.get(ticketKey) ?? "") as { expiresAt: string; maxExpiresAt: string; durationSeconds: number; themeId: string; siteId: string };
      comfortable.expiresAt = new Date(Date.now() + 0.9 * 24 * 60 * 60 * 1000).toISOString();
      previewCache.set(ticketKey, JSON.stringify(comfortable));
      await previewPages.get({ host: "blog.example", path: "/", ticket: ticket.ticket });
      assert.equal(JSON.parse(previewCache.get(ticketKey) ?? "").expiresAt, comfortable.expiresAt);
      const renewing = JSON.parse(previewCache.get(ticketKey) ?? "") as typeof comfortable;
      renewing.expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      previewCache.set(ticketKey, JSON.stringify(renewing));
      const renewed = await previewPages.get({ host: "blog.example", path: "/", ticket: ticket.ticket });
      assert.equal(renewed.kind, "error");
      const renewedRecord = JSON.parse(previewCache.get(ticketKey) ?? "") as { expiresAt: string; maxExpiresAt: string };
      const renewedLifetime = Date.parse(renewedRecord.expiresAt) - Date.now();
      assert.ok(renewedLifetime > 23 * 60 * 60 * 1000 && renewedLifetime <= 24 * 60 * 60 * 1000);
      assert.equal(renewedRecord.maxExpiresAt, renewing.maxExpiresAt);
      assert.equal(previewTtls.get(ticketKey)! > 23 * 60 * 60 && previewTtls.get(ticketKey)! <= 24 * 60 * 60, true);
      const capped = JSON.parse(previewCache.get(ticketKey) ?? "") as typeof comfortable;
      capped.maxExpiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      capped.expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      previewCache.set(ticketKey, JSON.stringify(capped));
      await previewPages.get({ host: "blog.example", path: "/", ticket: ticket.ticket });
      const cappedLifetime = Date.parse(JSON.parse(previewCache.get(ticketKey) ?? "").expiresAt) - Date.now();
      assert.ok(cappedLifetime > 20 * 60 * 1000 && cappedLifetime <= 30 * 60 * 1000);
      const expiredRecord = JSON.parse(previewCache.get(ticketKey) ?? "") as { expiresAt: string; maxExpiresAt: string };
      expiredRecord.maxExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      expiredRecord.expiresAt = new Date(Date.now() - 1000).toISOString();
      previewCache.set(ticketKey, JSON.stringify(expiredRecord));
      const expired = await previewPages.get({ host: "blog.example", path: "/", ticket: ticket.ticket });
      assert.equal(expired.kind, "page");
      if (expired.kind === "page") {
        assert.equal(expired.cache, "public");
        assert.equal(expired.preview, undefined);
      }
      assert.equal(previewCache.has(ticketKey), false);
      const removedTicket = await issuePreviewTicket(database, cache, { siteId: site.id, themeId: otherThemeId, path: "/" });
      const pastMaxKey = `preview-ticket:${removedTicket.ticket}`;
      const pastMax = JSON.parse(previewCache.get(pastMaxKey) ?? "") as { expiresAt: string; maxExpiresAt: string };
      pastMax.expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      pastMax.maxExpiresAt = new Date(Date.now() - 1000).toISOString();
      previewCache.set(pastMaxKey, JSON.stringify(pastMax));
      const pastMaxPage = await previewPages.get({ host: "blog.example", path: "/", ticket: removedTicket.ticket });
      assert.equal(pastMaxPage.kind, "page");
      assert.equal(previewCache.has(pastMaxKey), false);
      const removedAgain = await issuePreviewTicket(database, cache, { siteId: site.id, themeId: otherThemeId, path: "/" });
      await database.prepare("delete from cms_themes where id=?").bind(otherThemeId).run();
      await refreshThemeDocumentCache(database, cache, site.id, otherThemeId);
      const removedTheme = await previewPages.get({ host: "blog.example", path: "/", ticket: removedAgain.ticket });
      assert.equal(removedTheme.kind, "page");
      if (removedTheme.kind === "page") {
        assert.equal(removedTheme.cache, "public");
        assert.equal(removedTheme.preview, undefined);
      }

      const index = await pages.get({ host: "blog.example", path: "/sitemap.xml", origin: "https://evil.example/base/" });
      assert.equal(index.kind, "sitemap");
      if (index.kind === "sitemap" && index.document.type === "index") {
        assert.deepEqual(index.document.urls, ["https://blog.example/sitemap-home.xml"]);
      }
      const child = await pages.get({ host: "blog.example", path: "/sitemap-home.xml", origin: "https://blog.example" });
      assert.equal(child.kind, "sitemap");
      if (child.kind === "sitemap" && child.document.type === "urlset") {
        assert.deepEqual(child.document.urls.map((url) => url.loc), ["https://blog.example/", "https://blog.example/zh-cn"]);
        for (const url of child.document.urls) {
          assert.deepEqual(url.alternates.map((item) => item.hreflang), ["en", "zh-CN", "x-default"]);
        assert.equal(url.alternates.find((item) => item.hreflang === "x-default")?.href, "https://blog.example/");
      }
      const overflow = await pages.get({ host: "blog.example", path: "/sitemap-home-2.xml", origin: "https://blog.example" });
      assert.equal(overflow.kind, "error");
      if (overflow.kind === "error") assert.equal(overflow.reason, "sitemap-module");
      await modules.create(site.id, { key: "home-2", name: "Home 2", type: "page", routePrefix: "notes" });
      const namedPart = await pages.get({ host: "blog.example", path: "/sitemap-home-2.xml", origin: "https://blog.example" });
      assert.equal(namedPart.kind, "sitemap");
      if (namedPart.kind === "sitemap" && namedPart.document.type === "urlset") assert.deepEqual(namedPart.document.urls, []);
      }

      const posts = await modules.create(site.id, { key: "posts", name: "Posts", type: "page", routePrefix: "notes/" });
      await installEntityFixture(database, posts.id, { key: posts.key });
      const note = await entries.create(posts.id, { page: { routeKey: "hello", templateKey: "home", includeInSitemap: false } });
      const noted = await pages.get({ host: "blog.example", path: "/notes/hello" });
      assert.equal(noted.kind, "page");
      if (noted.kind === "page") assert.equal(noted.path, "/notes/hello");
      await modules.update(posts.id, { expectedRevision: posts.revision, routePrefix: "archive" });
      const movedNote = await pages.get({ host: "blog.example", path: "/archive/hello" });
      assert.equal(movedNote.kind, "page");
      assert.ok(homeEntry.page);
      await database.prepare("update cms_pages set content_json=? where id=?").bind(JSON.stringify({ related: { reference: "module.posts", id: note.id } }), homeEntry.page.id).run();
      const linked = await pages.get({ host: "blog.example", path: "/" });
      assert.equal(linked.kind, "page");
      if (linked.kind === "page") {
        const found = linked.refs.module?.posts?.find((item) => item && typeof item === "object" && !Array.isArray(item) && (item as { id?: string }).id === note.id);
        assert.equal(found && typeof found === "object" ? (found as { path?: string }).path : undefined, "/archive/hello");
      }
      const staleNote = await pages.get({ host: "blog.example", path: "/notes/hello" });
      assert.equal(staleNote.kind, "error");
      const guides = await modules.create(site.id, { key: "guides", name: "Guides", type: "page", routePrefix: "guides/" });
      await installEntityFixture(database, guides.id, { key: guides.key });
      const guideHome = await entries.create(guides.id, { page: { routeKey: "/", templateKey: "home", includeInSitemap: false } });
      assert.equal(guideHome.page?.fullPath, "/guides");
      const guidePage = await pages.get({ host: "blog.example", path: "/guides" });
      assert.equal(guidePage.kind, "page");

      await patchCmsSiteRecord(database, { status: "inactive" });
      const closed = await pages.get({ host: "blog.example", path: "/" });
      assert.equal(closed.kind, "error");
      if (closed.kind === "error") {
        assert.equal(closed.status, 503);
        assert.equal(closed.cache, "skip");
      }
      const closedPage = await pages.get({ host: "blog.example", path: "/robots.txt", reason: "no-page" });
      assert.equal(closedPage.kind, "error");
      if (closedPage.kind === "error") {
        assert.equal(closedPage.status, 404);
        assert.equal(closedPage.reason, "no-page");
        assert.equal(closedPage.templateKey, "error");
        assert.deepEqual(closedPage.layout, { slots: { header: [{ key: "post-list", settings: { moduleKey: "home", limit: 1, sort: "createdAt" } }] } });
        assert.deepEqual(closedPage.template, { slots: { main: [] } });
        assert.equal("path" in closedPage, false);
        assert.equal(closedPage.locale, "en");
      }
    } finally {
      await close();
    }
  });

  it("rewrites the cached theme document after its content is saved", async () => {
    const { database, close } = await openDatabase();
    try {
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      const templateId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Blog", "{\"slots\":{\"old\":true}}", now, now).run();
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(templateId, themeId, "page.default", "Page", "{\"slots\":{\"old\":true}}", now, now).run();
      const stored = new Map<string, string>();
      const cache = {
        get: async (key: string) => stored.get(key) ?? null,
        put: async (key: string, value: string) => { stored.set(key, value); },
        delete: async (key: string) => { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        list: async () => [...stored.keys()],
      };
      await refreshThemeDocumentCache(database, cache, "site", themeId);
      assert.deepEqual(JSON.parse(stored.get(themeLayoutCacheKey("site", themeId))!).content, { slots: { old: true } });
      assert.equal(stored.has(themeTemplateCacheKey("site", themeId, "page.default")), false);
      await database.prepare("update cms_themes set content_json=? where id=?").bind("{\"slots\":{\"next\":true}}", themeId).run();
      await refreshThemeDocumentCache(database, cache, "site", themeId);
      assert.deepEqual(JSON.parse(stored.get(themeLayoutCacheKey("site", themeId))!).content, { slots: { next: true } });
      await refreshThemeDocumentCache(database, cache, "site", themeId, "page.default");
      assert.deepEqual(JSON.parse(stored.get(themeTemplateCacheKey("site", themeId, "page.default"))!).content, { slots: { old: true } });
      await database.prepare("delete from cms_theme_templates where id=?").bind(templateId).run();
      await database.prepare("delete from cms_themes where id=?").bind(themeId).run();
      await refreshThemeDocumentCache(database, cache, "site", themeId);
      assert.equal(stored.has(themeLayoutCacheKey("site", themeId)), false);
      assert.equal(stored.has(themeTemplateCacheKey("site", themeId, "page.default")), true);
      await database.prepare("delete from cms_theme_templates where id=?").bind(templateId).run();
      await refreshThemeDocumentCache(database, cache, "site", themeId, "page.default");
      assert.equal(stored.has(themeTemplateCacheKey("site", themeId, "page.default")), false);
    } finally {
      await close();
    }
  });

  it("drops rendered pages for the published theme and page saves", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "blog.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      const draftId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Blog", "{}", now, now).run();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(draftId, "Draft", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      const stored = new Map<string, string>();
      let lists = 0;
      const cache = {
        get: async (key: string) => stored.get(key) ?? null,
        put: async (key: string, value: string) => { stored.set(key, value); },
        delete: async (key: string) => { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        list: async () => { lists += 1; return [...stored.keys()]; },
      };
      stored.set("page-document:blog.example/", "published");
      stored.set("page-document:blog.example/en\ncn||", "locale");
      stored.set("page-document:other.example/", "other");
      await forgetPublishedPageDocuments(database, cache, site.id, draftId);
      assert.equal(stored.size, 3);
      await forgetPublishedPageDocuments(database, cache, site.id, themeId);
      assert.equal(stored.has("page-document:blog.example/"), false);
      assert.equal(stored.has("page-document:blog.example/en\ncn||"), false);
      assert.equal(stored.has("page-document:other.example/"), true);
      stored.set("page-document:blog.example/", "page");
      stored.set("route:blog.example/", "route");
      stored.set("sitemap-scan:site", "scan");
      stored.set("merchant-feed:site:en:product:https://shop.example", "feed");
      lists = 0;
      await forgetSitePageDocuments(database, cache, site.id);
      assert.equal(lists, 1);
      assert.equal(stored.has("page-document:blog.example/"), false);
      assert.equal(stored.has("route:blog.example/"), false);
      assert.equal(stored.has("sitemap-scan:site"), false);
      assert.equal(stored.has("merchant-feed:site:en:product:https://shop.example"), false);
      assert.equal(stored.has("page-document:other.example/"), true);
      stored.set("host:old.example", "{}");
      stored.set("page-document:old.example/", "removed");
      stored.set("page-document:old.example/en\ncn||", "removed");
      stored.set("page-document:blog.example/", "current");
      stored.set("sitemap-scan:site", "scan");
      lists = 0;
      await refreshPublicHostCache(database, cache, site.id, ["Old.Example."]);
      assert.equal(lists, 1);
      assert.equal(stored.has("sitemap-scan:site"), false);
      assert.equal(stored.has("host:old.example"), false);
      assert.equal(stored.has("page-document:old.example/"), false);
      assert.equal(stored.has("page-document:old.example/en\ncn||"), false);
      assert.equal(stored.has("page-document:blog.example/"), false);
      assert.equal(stored.has("page-document:other.example/"), true);
    } finally {
      await close();
    }
  });

  it("uses the active site's first independent domain in development", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const empty = createPublicPageService(database, undefined, undefined, { mode: "development" });
      const none = await empty.get({ host: "localhost", path: "/" });
      assert.deepEqual(none, { kind: "error", status: 404, reason: "no-domain", cache: "skip", translationComplete: true, consent: false });

      const first = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "first.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      await createCmsDomainService(database).create(first.id, {
        host: "aaa.example",
        canonicalPolicy: "alias",
        redirectTo: "https://first.example",
        redirectStatusCode: 301,
      });
      const firstThemeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(firstThemeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: firstThemeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), firstThemeId, "home", "Home", "{}", now, now).run();
      const home = await createCmsModuleService(database).create(first.id, { key: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, home.id, { key: home.key });
      const entries = createCmsEntryService(database);
      const homeEntry = await entries.create(home.id, { page: { routeKey: "/", templateKey: "home", includeInSitemap: true } });

      const strict = createPublicPageService(database);
      const missing = await strict.get({ host: "localhost", path: "/robots.txt" });
      assert.equal(missing.kind, "error");
      if (missing.kind === "error") assert.equal(missing.reason, "no-domain");

      const memory = new Map<string, string>();
      const developmentCache = {
        async get(key: string) {
          return memory.get(key) ?? null;
        },
        async getMany(keys: readonly string[]) {
          return Promise.all(keys.map((key) => this.get(key)));
        },
        async put(key: string, value: string) {
          memory.set(key, value);
        },
        async delete(key: string) {
          memory.delete(key);
        },
      };
      const production = createPublicPageService(database, developmentCache as never);
      const unsigned = await production.get({ host: "localhost", path: "/" });
      assert.equal(unsigned.kind, "error");
      if (unsigned.kind === "error") assert.equal(unsigned.reason, "no-domain");
      const visitorTicket = await issuePreviewTicket(database, developmentCache as never, {
        siteId: first.id,
        themeId: firstThemeId,
        path: "/",
      });
      const localPreview = await production.get({
        host: "localhost",
        path: "/",
        origin: "http://localhost:3000",
        ticket: visitorTicket.ticket,
      });
      assert.equal(localPreview.kind, "page");
      if (localPreview.kind === "page") {
        assert.equal(localPreview.siteId, first.id);
        assert.equal(localPreview.path, "/");
        assert.equal(localPreview.cache, "no-store");
        assert.equal(localPreview.preview, true);
      }
      const unknownTicket = await production.get({ host: "localhost", path: "/", ticket: crypto.randomUUID() });
      assert.equal(unknownTicket.kind, "error");
      if (unknownTicket.kind === "error") assert.equal(unknownTicket.reason, "no-domain");
      const themeKey = "theme-key-0123456789abcdef0123456789";
      const issuedEditor = await issueEditorTicket(developmentCache as never, themeKey, {
        webOrigin: "http://localhost:3000",
        expiresInSeconds: 60,
      });
      const editorPages = createPublicPageService(database, developmentCache as never, undefined, { themeKey });
      const created = await createCmsInjectionService(database, cmsConfigFrom(database, developmentCache as never)).create(first.id, {
        snippets: [{ placement: "head-end", code: "<script>window.previewInjection=1</script>" }],
        subscriptions: [],
        requiredConsent: [],
      });
      assert.match(JSON.stringify(created.snippets), /previewInjection/);
      const injectionConfigCacheKey = `config:record:cms.site.injection.${created.id}`;
      await developmentCache.delete(injectionConfigCacheKey);
      await developmentCache.delete("injections");
      await developmentCache.delete("config:record:cms.site");
      await developmentCache.delete("config:public:cms.site");
      const published = await production.get({ host: "first.example", path: "/" });
      assert.equal(published.kind, "page");
      if (published.kind === "page") assert.match(JSON.stringify(published.injections), /previewInjection/);
      assert.match(await developmentCache.get("injections") ?? "", /previewInjection/);
      assert.equal(await developmentCache.get(injectionConfigCacheKey), null);
      const editorPreview = await editorPages.get({
        host: "localhost",
        path: "/",
        origin: "http://localhost:3000",
        ticket: issuedEditor.ticket,
      });
      assert.equal(editorPreview.kind, "page");
      if (editorPreview.kind === "page") {
        assert.equal(editorPreview.siteId, first.id);
        assert.equal(editorPreview.path, "/");
        assert.equal(editorPreview.cache, "no-store");
        assert.equal(editorPreview.preview, undefined);
        assert.deepEqual(editorPreview.injections, []);
      }
      const editorMissing = await editorPages.get({
        host: "localhost",
        path: "/missing-preview-page",
        origin: "http://localhost:3000",
        ticket: issuedEditor.ticket,
      });
      assert.equal(editorMissing.kind, "error");
      if (editorMissing.kind === "error") assert.deepEqual(editorMissing.injections, []);
      const visitorMissing = await production.get({
        host: "localhost",
        path: "/missing-preview-page",
        origin: "http://localhost:3000",
        ticket: visitorTicket.ticket,
      });
      assert.equal(visitorMissing.kind, "error");
      if (visitorMissing.kind === "error") {
        assert.equal(visitorMissing.preview, true);
        assert.deepEqual(visitorMissing.injections, []);
      }
      const wrongOrigin = await editorPages.get({
        host: "localhost",
        path: "/",
        origin: "http://evil.example",
        ticket: issuedEditor.ticket,
      });
      assert.equal(wrongOrigin.kind, "error");
      if (wrongOrigin.kind === "error") assert.equal(wrongOrigin.reason, "no-domain");
      const development = createPublicPageService(database, developmentCache as never, undefined, { mode: "development" });
      const fallback = await development.get({ host: "localhost", path: "/robots.txt", origin: "http://localhost:3000" });
      assert.equal(fallback.kind, "robots");
      if (fallback.kind === "robots") {
        assert.equal(fallback.siteId, first.id);
        assert.equal(fallback.cache, "no-store");
        assert.match(fallback.body, /https:\/\/first\.example\/sitemap\.xml/);
      }
      assert.equal(memory.has("host:localhost"), false);
      const homePage = await development.get({ host: "localhost", path: "/", origin: "http://localhost:3000" });
      assert.equal(homePage.kind, "page");
      if (homePage.kind === "page") {
        assert.equal(homePage.siteId, first.id);
        assert.equal(homePage.path, "/");
        assert.equal(homePage.cache, "no-store");
      }

      const otherHost = await development.get({ host: "second.example", path: "/robots.txt", origin: "http://second.example" });
      assert.equal(otherHost.kind, "robots");
      if (otherHost.kind === "robots") {
        assert.equal(otherHost.siteId, first.id);
        assert.equal(otherHost.cache, "no-store");
        assert.match(otherHost.body, /https:\/\/first\.example\/sitemap\.xml/);
      }
      assert.equal(memory.has("host:second.example"), false);
      assert.equal(memory.has("host:localhost"), false);
      assert.equal(memory.has("host:first.example"), true);

      await createCmsRedirectService(database).create(first.id, { fromPath: "/fromdomain", toPath: "/landed", host: "first.example" });
      await refreshPublicPathCatalogs(database, developmentCache as never);
      const redirected = await development.get({ host: "localhost", path: "/fromdomain" });
      assert.equal(redirected.kind, "redirect");
      if (redirected.kind === "redirect") {
        assert.equal(redirected.siteId, first.id);
        assert.equal(redirected.location, "/landed");
      }
      const sameHost = await development.get({ host: "first.example", path: "/robots.txt" });
      assert.equal(sameHost.kind, "robots");
      if (sameHost.kind === "robots") {
        assert.equal(sameHost.siteId, first.id);
        assert.equal(sameHost.cache, "no-store");
      }

      const independent = (await createCmsDomainService(database).list(first.id, { offset: 0, limit: 20 })).items.find((item) => item.host === "first.example");
      assert.ok(independent);
      await assert.rejects(
        () => createCmsDomainService(database).update(independent.id, {
          expectedRevision: independent.revision,
          canonicalPolicy: "alias",
          redirectTo: "https://other.example",
          redirectStatusCode: 301,
        }),
        /last independent/,
      );

      await entries.update(homeEntry.id, { expectedRevision: homeEntry.revision, status: "inactive" });
      const pageRequest = { host: "first.example", path: "/", origin: "https://first.example" };
      const sameOriginEditor = await issueEditorTicket(developmentCache as never, themeKey, {
        webOrigin: pageRequest.origin,
        expiresInSeconds: 60,
      });
      for (const ticket of [undefined, crypto.randomUUID(), issuedEditor.ticket]) {
        const denied = await editorPages.get({ ...pageRequest, ticket });
        assert.equal(denied.kind, "error");
        if (denied.kind === "error") {
          assert.equal(denied.status, 404);
          assert.equal(denied.reason, "page-disabled");
        }
      }
      const disabledEditor = await editorPages.get({ ...pageRequest, ticket: sameOriginEditor.ticket });
      assert.equal(disabledEditor.kind, "page");
      assert.equal(disabledEditor.cache, "no-store");
      const disabledVisitor = await production.get({ ...pageRequest, ticket: visitorTicket.ticket });
      assert.equal(disabledVisitor.kind, "page");
      assert.equal(disabledVisitor.cache, "no-store");
      if (disabledVisitor.kind === "page") assert.equal(disabledVisitor.previewTicket, visitorTicket.ticket);
    } finally {
      await close();
    }
  });

  it("prefixes a development preview with the independent domain the public page selects", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
        domains: [
          { host: "z.example", canonicalPolicy: "independent", defaultLocale: "en" },
          { host: "a.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
        ],
      });
      const themeId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Preview", "{}", now, now).run();
      const cache = { get: async () => null, getMany: async (keys: readonly string[]) => keys.map(() => null), put: async () => {}, delete: async () => {}, list: async () => [] };
      const development = await issuePreviewTicket(database, cache, {
        siteId: site.id,
        themeId,
        path: "/",
        locale: "en",
        mode: "development",
        serviceOrigin: "http://127.0.0.1:3000",
      });
      const developed = new URL(development.url);
      assert.equal(developed.origin, "http://127.0.0.1:3000");
      assert.equal(developed.pathname, "/");
      const matched = await issuePreviewTicket(database, cache, {
        siteId: site.id,
        themeId,
        path: "/",
        locale: "zh-cn",
        mode: "production",
        serviceOrigin: "https://admin.example",
      });
      const matchedUrl = new URL(matched.url);
      assert.equal(matchedUrl.origin, "https://a.example");
      assert.equal(matchedUrl.pathname, "/");
      const stored = await issuePreviewTicket(database, cache, {
        siteId: site.id,
        themeId,
        path: "/",
        mode: "production",
        serviceOrigin: "https://admin.example",
      });
      assert.equal(new URL(stored.url).origin, "https://z.example");
    } finally {
      await close();
    }
  });

  it("keeps a preview ticket on the domain language for a host route", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "zh-cn",
        supportedLocales: ["zh-cn", "en-us"],
        defaultCurrency: "usd",
        localeRouting: "host",
        domains: [{ host: "en.example", canonicalPolicy: "independent", defaultLocale: "en-us" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Host preview", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, { key: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, home.id, { key: home.key });
      await createCmsEntryService(database).create(home.id, { page: { routeKey: "/", templateKey: "home", includeInSitemap: true } });
      const storedTickets = new Map<string, string>();
      const cache = {
        get: async (key: string) => storedTickets.get(key) ?? null,
        put: async (key: string, value: string) => { storedTickets.set(key, value); },
        delete: async (key: string) => { storedTickets.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        list: async () => [...storedTickets.keys()],
      };
      const source = await issuePreviewTicket(database, cache, {
        siteId: site.id,
        themeId,
        path: "/about",
        locale: "zh-cn",
        mode: "production",
        serviceOrigin: "https://admin.example",
      });
      const sourceUrl = new URL(source.url);
      assert.equal(sourceUrl.origin, "https://en.example");
      assert.equal(sourceUrl.pathname, "/zh-cn/about");
      const english = await issuePreviewTicket(database, cache, {
        siteId: site.id,
        themeId,
        path: "/about",
        locale: "en-us",
        mode: "production",
        serviceOrigin: "https://admin.example",
      });
      assert.equal(new URL(english.url).pathname, "/about");
      const pages = createPublicPageService(database, cache);
      const preview = await pages.get({ host: "en.example", path: sourceUrl.pathname, ticket: source.ticket });
      assert.equal(preview.kind, "error");
      if (preview.kind === "error") {
        assert.equal(preview.reason, "no-page");
        assert.equal(preview.locale, "en-us");
        assert.equal(preview.cache, "no-store");
      }
      const visitor = await pages.get({ host: "en.example", path: "/zh-cn/about" });
      assert.equal(visitor.kind, "error");
      if (visitor.kind === "error") {
        assert.equal(visitor.reason, "no-page");
        assert.equal(visitor.locale, "en-us");
      }
      const hostAlias = await pages.get({ host: "en.example", path: "/zh/about" });
      assert.equal(hostAlias.kind, "error");
      if (hostAlias.kind === "error") {
        assert.equal(hostAlias.reason, "no-page");
        assert.equal(hostAlias.locale, "en-us");
      }
      const englishHome = await pages.get({ host: "en.example", path: "/" });
      assert.equal(englishHome.kind, "page");
      if (englishHome.kind === "page") {
        const adapted = adaptPublicPayload(englishHome, new URL("https://en.example/"));
        assert.equal(adapted.kind, "page");
        if (adapted.kind === "page") {
          const alternates = seoHead(adapted).meta.filter((item) => item.property === "og:locale:alternate").map((item) => item.content);
          assert.deepEqual(alternates, []);
        }
      }
    } finally {
      await close();
    }
  });

  it("points a language-only hreflang at one existing regional URL", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const site = await sites.create({
        defaultLocale: "zh-cn",
        supportedLocales: ["en-gb", "en-us", "zh-cn"],
        defaultCurrency: "usd",
        domains: [{ host: "regional.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      const templateId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Regional", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(templateId, themeId, "home", "Home", "{}", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, { key: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, home.id, { key: home.key });
      await createCmsEntryService(database).create(home.id, { page: { routeKey: "/", templateKey: "home", includeInSitemap: true } });
      const pages = createPublicPageService(database);
      const generic = await pages.get({ host: "regional.example", path: "/en" });
      assert.equal(generic.kind, "error");
      if (generic.kind === "error") {
        assert.equal(generic.reason, "no-page");
        assert.equal(generic.locale, "zh-cn");
      }
      const chineseAlias = await pages.get({ host: "regional.example", path: "/zh-tw/about" });
      assert.equal(chineseAlias.kind, "error");
      if (chineseAlias.kind === "error") {
        assert.equal(chineseAlias.reason, "no-page");
        assert.equal(chineseAlias.locale, "zh-cn");
      }
      const bareChinese = await pages.get({ host: "regional.example", path: "/zh-cn", search: "q=1" });
      assert.equal(bareChinese.kind, "redirect");
      if (bareChinese.kind === "redirect") {
        assert.equal(bareChinese.status, 301);
        assert.equal(bareChinese.location, "/?q=1");
        assert.equal(bareChinese.cache, "no-store");
      }
      const british = await pages.get({ host: "regional.example", path: "/en-gb" });
      assert.equal(british.kind, "page");
      const cased = await pages.get({ host: "regional.example", path: "/EN-US/about", search: "q=1" });
      assert.equal(cased.kind, "error");
      if (cased.kind === "error") {
        assert.equal(cased.reason, "no-page");
        assert.equal(cased.locale, "en-us");
      }
      const casedSitemap = await pages.get({ host: "regional.example", path: "/EN-US/sitemap.xml" });
      assert.equal(casedSitemap.kind, "error");
      if (casedSitemap.kind === "error") {
        assert.equal(casedSitemap.reason, "no-page");
        assert.equal(casedSitemap.locale, "en-us");
      }
      const casedHome = await pages.get({ host: "regional.example", path: "/EN-US/" });
      assert.equal(casedHome.kind, "error");
      if (casedHome.kind === "error") assert.equal(casedHome.reason, "no-page");
      const casedMissing = await pages.get({ host: "regional.example", path: "/EN" });
      assert.equal(casedMissing.kind, "error");
      if (casedMissing.kind === "error") {
        assert.equal(casedMissing.reason, "no-page");
        assert.equal(casedMissing.locale, "zh-cn");
      }
      const otherRegion = await pages.get({ host: "regional.example", path: "/en-au/about" });
      assert.equal(otherRegion.kind, "error");
      if (otherRegion.kind === "error") {
        assert.equal(otherRegion.reason, "no-page");
        assert.equal(otherRegion.locale, "zh-cn");
      }
      const child = await pages.get({ host: "regional.example", path: "/sitemap-home.xml" });
      assert.equal(child.kind, "sitemap");
      if (child.kind === "sitemap" && child.document.type === "urlset") {
        assert.deepEqual(child.document.urls.map((url) => url.loc), [
          "https://regional.example/en-gb",
          "https://regional.example/en-us",
          "https://regional.example/",
        ]);
        for (const url of child.document.urls) {
          assert.deepEqual(url.alternates.map((item) => item.hreflang), ["en-GB", "en-US", "zh-CN", "x-default"]);
          assert.equal(url.alternates.find((item) => item.hreflang === "en-US")?.href, "https://regional.example/en-us");
          assert.equal(url.alternates.find((item) => item.hreflang === "x-default")?.href, "https://regional.example/");
        }
      }
      await patchCmsSiteRecord(database, { defaultLocale: "en-us" });
      const preferred = await pages.get({ host: "regional.example", path: "/sitemap-home.xml" });
      assert.equal(preferred.kind, "sitemap");
      if (preferred.kind === "sitemap" && preferred.document.type === "urlset") {
        const home = preferred.document.urls[0];
        assert.ok(home);
        assert.equal(home.alternates.find((item) => item.hreflang === "en-US")?.href, "https://regional.example/");
        assert.equal(home.alternates.find((item) => item.hreflang === "zh-CN")?.href, "https://regional.example/zh-cn");
        assert.equal(home.alternates.find((item) => item.hreflang === "x-default")?.href, "https://regional.example/");
      }
      const preferredEnglish = await pages.get({ host: "regional.example", path: "/en-ab/about" });
      assert.equal(preferredEnglish.kind, "error");
      if (preferredEnglish.kind === "error") {
        assert.equal(preferredEnglish.reason, "no-page");
        assert.equal(preferredEnglish.locale, "en-us");
      }
      const preferredChinese = await pages.get({ host: "regional.example", path: "/zh/guide" });
      assert.equal(preferredChinese.kind, "error");
      if (preferredChinese.kind === "error") {
        assert.equal(preferredChinese.reason, "no-page");
        assert.equal(preferredChinese.locale, "en-us");
      }
      const bareEnglish = await pages.get({ host: "regional.example", path: "/en-us/about" });
      assert.equal(bareEnglish.kind, "redirect");
      if (bareEnglish.kind === "redirect") assert.equal(bareEnglish.location, "/about");
      await installResetFixture(database);
      await discardCmsSite(database, undefined, { async clear() {} } as never);
      const domainSite = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
        domains: [{ host: "cn.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" }],
      });
      const domainThemeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(domainThemeId, "China", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: domainThemeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), domainThemeId, "home", "Home", "{}", now, now).run();
      const domainHome = await createCmsModuleService(database).create(domainSite.id, { key: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, domainHome.id, { key: domainHome.key });
      await createCmsEntryService(database).create(domainHome.id, { page: { routeKey: "/", templateKey: "home", includeInSitemap: true } });
      const domainChild = await pages.get({ host: "cn.example", path: "/sitemap-home.xml" });
      assert.equal(domainChild.kind, "sitemap");
      if (domainChild.kind === "sitemap" && domainChild.document.type === "urlset") {
        assert.deepEqual(domainChild.document.urls.map((url) => url.loc), ["https://cn.example/en", "https://cn.example/"]);
        const url = domainChild.document.urls[0];
        assert.ok(url);
        assert.equal(url.alternates.find((item) => item.hreflang === "en")?.href, "https://cn.example/en");
        assert.equal(url.alternates.find((item) => item.hreflang === "zh-CN")?.href, "https://cn.example/");
        assert.equal(url.alternates.find((item) => item.hreflang === "x-default")?.href, "https://cn.example/en");
      }
      const prefixedChinese = await pages.get({ host: "cn.example", path: "/zh-cn/about", search: "utm=1" });
      assert.equal(prefixedChinese.kind, "redirect");
      if (prefixedChinese.kind === "redirect") assert.equal(prefixedChinese.location, "/about?utm=1");
      const english = await pages.get({ host: "cn.example", path: "/en" });
      assert.equal(english.kind, "page");
      const chineseHome = await pages.get({ host: "cn.example", path: "/" });
      assert.equal(chineseHome.kind, "page");
      if (chineseHome.kind === "page") {
        assert.equal(chineseHome.locale, "zh-cn");
        assert.equal(chineseHome.defaultLocale, "en");
        assert.equal(chineseHome.domainLocale, "zh-cn");
        assert.deepEqual(chineseHome.supportedLocales, ["en", "zh-cn"]);
      }
      const unknown = await pages.get({ host: "cn.example", path: "/fr" });
      assert.equal(unknown.kind, "error");
      if (unknown.kind === "error") {
        assert.equal(unknown.reason, "no-page");
        assert.equal(unknown.locale, "zh-cn");
      }
    } finally {
      await close();
    }
  });

  it("refuses a longer locale that already matches a public path", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const site = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "occupied.example", canonicalPolicy: "independent" }],
      });
      await createCmsModuleService(database).create(site.id, { key: "traditional", name: "Traditional", type: "page", routePrefix: "/zh-hant" });
      await assert.rejects(
        () => sites.update(site.id, { expectedRevision: site.revision, supportedLocales: ["en", "zh-hant"] }),
        /Locale zh-hant is already a public path/,
      );
      const byHost = await sites.update(site.id, {
        expectedRevision: site.revision, supportedLocales: ["en", "zh-hant"], localeRouting: "host",
      });
      assert.ok(byHost);
      await assert.rejects(
        () => sites.update(site.id, { expectedRevision: byHost.revision, localeRouting: "path" }),
        /Locale zh-hant is already a public path/,
      );
    } finally {
      await close();
    }
  });

  it("serves a longer supported locale on its own language", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const site = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-hant"],
        defaultCurrency: "usd",
        domains: [{ host: "hant.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Hant", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, { key: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, home.id, { key: home.key });
      await createCmsEntryService(database).create(home.id, { page: { routeKey: "/", templateKey: "home", includeInSitemap: true } });
      await assert.rejects(
        () => createCmsModuleService(database).create(site.id, { key: "traditional", name: "Traditional", type: "page", routePrefix: "/zh-hant" }),
        /Invalid routePrefix/,
      );
      const pages = createPublicPageService(database);
      const traditional = await pages.get({ host: "hant.example", path: "/zh-hant" });
      assert.equal(traditional.kind, "page");
      if (traditional.kind === "page") assert.equal(traditional.locale, "zh-hant");
      const cased = await pages.get({ host: "hant.example", path: "/ZH-HANT/about" });
      assert.equal(cased.kind, "error");
      if (cased.kind === "error") {
        assert.equal(cased.reason, "no-page");
        assert.equal(cased.locale, "zh-hant");
      }
      const article = await pages.get({ host: "hant.example", path: "/faq" });
      assert.equal(article.kind, "error");
      if (article.kind === "error") {
        assert.equal(article.reason, "no-page");
        assert.equal(article.locale, "en");
      }
      const shortChinese = await pages.get({ host: "hant.example", path: "/zh" });
      assert.equal(shortChinese.kind, "error");
      if (shortChinese.kind === "error") {
        assert.equal(shortChinese.reason, "no-page");
        assert.equal(shortChinese.locale, "en");
      }
      const otherChinese = await pages.get({ host: "hant.example", path: "/zh-tw/about" });
      assert.equal(otherChinese.kind, "error");
      if (otherChinese.kind === "error") {
        assert.equal(otherChinese.reason, "no-page");
        assert.equal(otherChinese.locale, "en");
      }
      const englishRegional = await pages.get({ host: "hant.example", path: "/en-us/about" });
      assert.equal(englishRegional.kind, "error");
      if (englishRegional.kind === "error") {
        assert.equal(englishRegional.reason, "no-page");
        assert.equal(englishRegional.locale, "en");
      }
    } finally {
      await close();
    }
  });

  it("keeps unmatched language codes as ordinary paths", async () => {
    const { database, close } = await openDatabase();
    try {
      await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn", "de-de", "ja-jp"],
        defaultCurrency: "usd",
        domains: [{ host: "many.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Many", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      const pages = createPublicPageService(database);
      const german = await pages.get({ host: "many.example", path: "/de-at/news" });
      assert.equal(german.kind, "error");
      if (german.kind === "error") {
        assert.equal(german.reason, "no-page");
        assert.equal(german.locale, "en");
      }
      const japanese = await pages.get({ host: "many.example", path: "/JA" });
      assert.equal(japanese.kind, "error");
      if (japanese.kind === "error") {
        assert.equal(japanese.reason, "no-page");
        assert.equal(japanese.locale, "en");
      }
      const chinese = await pages.get({ host: "many.example", path: "/zh-tw/about" });
      assert.equal(chinese.kind, "error");
      if (chinese.kind === "error") {
        assert.equal(chinese.reason, "no-page");
        assert.equal(chinese.locale, "en");
      }
      const english = await pages.get({ host: "many.example", path: "/en-ab/about" });
      assert.equal(english.kind, "error");
      if (english.kind === "error") {
        assert.equal(english.reason, "no-page");
        assert.equal(english.locale, "en");
      }
      const exact = await pages.get({ host: "many.example", path: "/de-de/de" });
      assert.equal(exact.kind, "error");
      if (exact.kind === "error") {
        assert.equal(exact.reason, "no-page");
        assert.equal(exact.locale, "de-de");
      }
    } finally {
      await close();
    }
  });

  it("loads localized SEO, its fallback, and noindex languages in one cold query", async () => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const site = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en", "ja-jp", "fr"],
        defaultCurrency: "usd",
        domains: [{ host: "images.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      const sourceId = crypto.randomUUID();
      const imageId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Images", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
      ).bind(sourceId, "remote", "Remote", "remote-url", "remote-file", "asset-virtual", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', 'active', 1, ?, ?)",
      ).bind(imageId, sourceId, "https://cdn.example/share.png", "Share", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, { key: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, home.id, { key: home.key });
      const entry = await createCmsEntryService(database).create(home.id, { page: { routeKey: "/", templateKey: "home" } });
      assert.ok(entry.page);
      const seo = createCmsSeoService(database);
      await seo.ensureSite(defaultSiteSeoContent());
      const englishSeo = await seo.saveLocale(entry.page.id, { locale: "en", title: "English title", description: "English description", keywords: "\u80f6\u5e26\uff0c \u80f6\u5e26; widget", image: { id: imageId }, noindex: false });
      assert.equal(englishSeo.publicationLocale, undefined);
      const page = await createPublicPageService(database).get({ host: "images.example", path: "/" });
      assert.equal(page.kind, "page");
      if (page.kind !== "page") return;
      assert.deepEqual(page.seoFields?.image, { id: imageId, reference: "asset.image" });
      assert.equal(page.seoFields?.keywords, "\u80f6\u5e26\uff0c \u80f6\u5e26; widget");
      assert.equal(page.seo && typeof page.seo === "object" && !Array.isArray(page.seo) ? (page.seo as { keywords?: string }).keywords : undefined, "{{ seo.fields.keywords | keywords }}");
      const watched = countMatchingQueries(database, sql => /\bcms_seo_locales\b/i.test(sql));
      const japanese = () => {
        const stored = new Map<string, string>();
        const cache = {
          async get(key: string) { return stored.get(key) ?? null; },
          async getMany(keys: readonly string[]) { return keys.map(key => stored.get(key) ?? null); },
          async put(key: string, value: string) { stored.set(key, value); },
          async delete(key: string) { stored.delete(key); },
          async list() { return [...stored.keys()]; },
        };
        return createPublicPageService(watched.database, cache).get({ host: "images.example", path: "/ja-jp" });
      };
      const missing = await japanese();
      assert.ok(missing.kind === "page");
      assert.deepEqual(missing.seoFields, page.seoFields);
      assert.equal(watched.count(), 1);
      await Promise.all([
        seo.saveLocale(entry.page.id, { locale: "ja-jp", title: "\u65e5\u672c\u8a9e\u30bf\u30a4\u30c8\u30eb", noindex: true }),
        seo.saveLocale(entry.page.id, { locale: "fr", noindex: true }),
      ]);
      const partial = await japanese();
      assert.ok(partial.kind === "page");
      assert.deepEqual(partial.seoFields, { ...page.seoFields, title: "\u65e5\u672c\u8a9e\u30bf\u30a4\u30c8\u30eb" });
      assert.deepEqual(partial.seoNoindexLocales?.slice().sort(), ["fr", "ja-jp"]);
      assert.equal(watched.count(), 2);
      const versions = new Map<string, string>();
      const cache = {
        async get(key: string) { return versions.get(key) ?? null; },
        async getMany(keys: readonly string[]) { return keys.map(key => versions.get(key) ?? null); },
        async put(key: string, value: string) { versions.set(key, value); },
        async delete(key: string) { versions.delete(key); },
        async list() { return [...versions.keys()]; },
      };
      const pathKey = (path: string) => pageDocumentPathGenerationKey("images.example", path)!;
      await cache.put(documentGenerationKey, "site-version");
      await cache.put(pathKey("/unrelated"), "other-version");
      await recoverPendingPageInvalidations(database, cache);
      const previous = await cache.get(pathKey("/"));
      const previousFiles = await publicFilesVersion(database);
      assert.ok(previous);
      assert.equal(await cache.get(pathKey("/ja-jp")), previous);
      const jobs: EnqueueJobInput<unknown>[] = [];
      const base = saveContext(database, cache);
      const published = await saveSeoLocale({ ...base,
        body: { pageId: entry.page.id, locale: "fr", title: "Visible again" },
        app: { ...base.app,
          platform: { deployment: "workers", mode: "production", environment: {}, appName: "test" },
          configuration: { ...base.app.configuration, allowedOrigins: ["https://images.example"] },
          async jobPublisher() { return testDouble<Queue>({ enqueueBatch: undefined, async enqueue(job) { jobs.push(job); return {} as EnqueueReceipt; } }); },
        },
      });
      assert.equal(Object.hasOwn(published.data as object, "snapshotWorkMarker"), false);
      assert.notEqual(await cache.get(pathKey("/")), previous);
      assert.equal(await cache.get(pathKey("/unrelated")), "other-version");
      assert.equal(await cache.get(documentGenerationKey), "site-version");
      assert.notEqual(await publicFilesVersion(database), previousFiles);
      assert.deepEqual(jobs.map(job => (job.payload as { url: string }).url).sort(), [
        "https://images.example/", "https://images.example/fr", "https://images.example/ja-jp",
      ]);
      const sourceVersion = await cache.get(pathKey("/"));
      const japaneseVersion = await cache.get(pathKey("/ja-jp"));
      const frenchVersion = await cache.get(pathKey("/fr"));
      const filesVersion = await publicFilesVersion(database);
      jobs.length = 0;
      const edited = await saveSeoLocale({ ...base,
        body: { pageId: entry.page.id, locale: "fr", title: "French title only" },
        app: { ...base.app,
          platform: { deployment: "workers", mode: "production", environment: {}, appName: "test" },
          configuration: { ...base.app.configuration, allowedOrigins: ["https://images.example"], staticDocumentUrls: ["https://images.example/fr"] },
          async jobPublisher() { return testDouble<Queue>({ enqueueBatch: undefined, async enqueue(job) { jobs.push(job); return {} as EnqueueReceipt; } }); },
        },
      });
      assert.equal(Object.hasOwn(edited.data as object, "publicationLocale"), false);
      const savedFrenchVersion = await cache.get(pathKey("/fr"));
      assert.deepEqual(jobs.map(job => ({ kind: job.job.key, payload: job.payload })), [
        { kind: "cms.page-html.flush", payload: { url: "https://images.example/fr", locale: "fr", generation: savedFrenchVersion } },
      ]);
      assert.notEqual(savedFrenchVersion, frenchVersion);
      assert.equal(await cache.get(pathKey("/")), sourceVersion);
      assert.equal(await cache.get(pathKey("/ja-jp")), japaneseVersion);
      assert.equal(await publicFilesVersion(database), filesVersion);
      const interrupted = await seo.saveLocale(entry.page.id, { locale: "fr", title: "Recovered French title" });
      assert.equal(interrupted.publicationLocale, "fr");
      const appliedVersion = await cache.get(pathKey("/fr"));
      await recoverPendingPageInvalidations(database, cache);
      assert.notEqual(await cache.get(pathKey("/fr")), appliedVersion);
      assert.equal(await cache.get(pathKey("/")), sourceVersion);
      assert.equal(await cache.get(pathKey("/ja-jp")), japaneseVersion);
      const source = await createPublicPageService(database, cache).get({ host: "images.example", path: "/" });
      assert.ok(source.kind === "page");
      assert.deepEqual(source.seoNoindexLocales, ["ja-jp"]);
      let indexingChanged = false;
      const concurrentSave = createCmsSeoService({ ...database, async batch(statements) {
        if (!indexingChanged) {
          indexingChanged = true;
          await database.prepare("update cms_seo_locales set noindex=1 where page_id=? and locale=?")
            .bind(entry.page!.id, "fr").run();
        }
        return database.batch(statements);
      } });
      const raced = await concurrentSave.saveLocale(entry.page.id, { locale: "fr", title: "French title after indexing changed" });
      assert.equal(raced.publicationLocale, undefined);
      await recoverPendingPageInvalidations(database, cache);
      assert.notEqual(await cache.get(pathKey("/")), sourceVersion);
      assert.notEqual(await cache.get(pathKey("/ja-jp")), japaneseVersion);
      const adapted = adaptPublicPayload(page, new URL("https://images.example/"));
      assert.equal(adapted.kind, "page");
      if (adapted.kind === "page") assert.equal(seoHead(adapted).keywords, "\u80f6\u5e26, widget");
      const loaded = page.refs.asset?.image?.find((item) => item && typeof item === "object" && !Array.isArray(item) && (item as { id?: string }).id === imageId);
      assert.equal(loaded, undefined);
    } finally {
      await close();
    }
  });

  it("reloads an asset reference after its storage entry is published again", { timeout: 10_000 }, async () => {
    const { database, close } = await openDatabase();
    database.execute(renderSqlSchema(storageTables));
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "asset-cache.example", canonicalPolicy: "independent" }],
      });
      assert.ok(site);
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      const sourceId = crypto.randomUUID();
      const entryId = crypto.randomUUID();
      const imageId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Assets", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
      ).bind(sourceId, "remote", "Remote", "remote-url", "remote-file", "asset-virtual", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', 'active', 1, ?, ?)",
      ).bind(imageId, sourceId, entryId, "Share", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, { key: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, home.id, { key: home.key });
      const entry = await createCmsEntryService(database).create(home.id, { page: { routeKey: "/", templateKey: "home" } });
      assert.ok(entry.page);
      await database.prepare("update cms_pages set content_json=? where id=?").bind(JSON.stringify({ image: { reference: "asset.image", id: imageId } }), entry.page.id).run();
      const stored = new Map<string, string>();
      const cache = {
        get: async (key: string) => stored.get(key) ?? null,
        put: async (key: string, value: string) => { stored.set(key, value); },
        delete: async (key: string) => { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        list: async () => [...stored.keys()],
      };
      const pages = createPublicPageService(database, cache as never);
      const first = await pages.get({ host: "asset-cache.example", path: "/" });
      assert.equal(first.kind, "page");
      if (first.kind !== "page") return;
      const key = assetCacheKey(imageId);
      const cached = JSON.parse(stored.get(key) ?? "") as { title: string; address: string };
      cached.title = "Stale";
      cached.address = "https://old.example/gone.png";
      stored.set(key, JSON.stringify(cached));
      stored.set("page-document:asset-cache.example/", "old");
      const stale = await pages.get({ host: "asset-cache.example", path: "/" });
      assert.equal(stale.kind, "page");
      if (stale.kind !== "page") return;
      const staleAsset = stale.refs.asset?.image?.find((item) => item && typeof item === "object" && !Array.isArray(item) && (item as { id?: string }).id === imageId) as { title?: string; url?: string } | undefined;
      assert.equal(staleAsset?.title, "Stale");
      assert.equal(staleAsset?.url, "https://old.example/gone.png");
      await notifyStoragePublicationChanged(database, cache as never, [entryId]);
      assert.equal(stored.has(key), false);
      assert.equal(stored.has("page-document:asset-cache.example/"), false);
      const fresh = await pages.get({ host: "asset-cache.example", path: "/" });
      assert.equal(fresh.kind, "page");
      if (fresh.kind !== "page") return;
      const freshAsset = fresh.refs.asset?.image?.find((item) => item && typeof item === "object" && !Array.isArray(item) && (item as { id?: string }).id === imageId) as { title?: string; url?: string } | undefined;
      assert.equal(freshAsset?.title, "Share");
      assert.notEqual(freshAsset?.url, "https://old.example/gone.png");

      const deferred = Promise.withResolvers<void>();
      const tasks: Promise<unknown>[] = [];
      const workerCache = {
        ...cache,
        async put(name: string, value: string) {
          if (name === key) await deferred.promise;
          await cache.put(name, value);
        },
      };
      const workerPages = createPublicPageService(database, workerCache);
      const memo = createQueryMemo();
      memo.deferPageAssetRefill = true;
      const generationKey = assetPublicationGenerationKey(imageId);
      const oldGeneration = await cache.get(generationKey);
      await cache.delete(key);
      try {
        const served = await runWithWorkersEnvironment({}, () => withQueryMemo(memo,
          () => workerPages.get({ host: "asset-cache.example", path: "/" })), task => { tasks.push(task); });
        assert.deepEqual(served, fresh);
        assert.equal(tasks.length, 1);
        assert.equal(stored.has(key), false);

        await database.prepare("update cms_asset_resource_extensions set title=? where id=?").bind("Republished", imageId).run();
        await notifyStoragePublicationChanged(database, cache, [entryId]);
        assert.notEqual(await cache.get(generationKey), oldGeneration);
      } finally {
        deferred.resolve();
        await Promise.all(tasks);
      }
      assert.equal(JSON.parse(stored.get(key)!).generation, oldGeneration);
      const republished = await pages.get({ host: "asset-cache.example", path: "/" });
      assert.ok(republished.kind === "page");
      assert.equal(republished.refs.asset?.image?.some(item => item && typeof item === "object" && !Array.isArray(item) && item.title === "Republished"), true);

      const currentGeneration = await cache.get(generationKey);
      assert.ok(currentGeneration);
      stored.clear();
      stored.set(generationKey, currentGeneration);
      stored.set(key, JSON.stringify({ ...cached, generation: currentGeneration }));
      const cacheReads: string[] = [];
      const coldCache = {
        ...cache,
        async getMany(keys: readonly string[]) {
          cacheReads.push(...keys);
          return cache.getMany(keys);
        },
      };
      const counted = countMatchingQueries(database, sql => sql.includes("cms_asset_resource_extensions"));
      const coldDatabase: typeof counted.database = { ...counted.database, batchConcurrentReads: () => coldDatabase };
      const coldPages = createPublicPageService(coldDatabase, coldCache, undefined, { snapshots: true });
      const fetch = async () => {
        const pending: Promise<unknown>[] = [];
        const query = createQueryMemo();
        query.deferPageAssetRefill = true;
        const page = await runWithWorkersEnvironment({}, () => withQueryMemo(query,
          () => coldPages.get({ host: "asset-cache.example", path: "/" })), task => { pending.push(task); });
        await Promise.all(pending);
        return page;
      };
      const cold = await fetch();
      assert.ok(cold.kind === "page");
      assert.deepEqual(cold.refs, republished.refs);
      assert.ok(cacheReads.includes(generationKey));
      assert.equal(cacheReads.includes(key), false);
      assert.equal(JSON.parse(stored.get(key)!).generation, currentGeneration);
      assert.equal(counted.count(), 1);

      for (const name of stored.keys()) if (name.startsWith("public-page-snapshot:")) stored.delete(name);
      cacheReads.length = 0;
      const warm = await fetch();
      assert.ok(warm.kind === "page");
      assert.deepEqual(warm.refs, cold.refs);
      assert.ok(cacheReads.includes(key));
      assert.equal(counted.count(), 1);

      const moreImages = Array.from({ length: 19 }, () => crypto.randomUUID());
      await database.batch(moreImages.map(id => database.prepare(
        "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', 'active', 1, ?, ?)",
      ).bind(id, sourceId, "https://assets.example/" + id, "Image", now, now)));
      const payload = [imageId, ...moreImages].map(id => ({ reference: "asset.image", id }));
      await database.prepare("update cms_pages set content_json=? where id=?").bind(JSON.stringify({ images: payload }), entry.page.id).run();
      await notifyStoragePublicationChanged(database, cache, [entryId]);

      const bundled = await fetch();
      assert.ok(bundled.kind === "page");
      assert.equal(bundled.refs.asset?.image?.length, 20);
      assert.equal(counted.count(), 2);
      assert.equal([...stored.keys()].filter(name => name.startsWith("asset-bundle:v1:")).length, 1);

      const pathGeneration = pageDocumentPathGenerationKey("asset-cache.example", "/")!;
      await cache.put(pathGeneration, "new-page-content");
      const rebuilt = await fetch();
      assert.ok(rebuilt.kind === "page");
      assert.deepEqual(rebuilt.refs, bundled.refs);
      assert.equal(counted.count(), 2);

      await database.prepare("update cms_asset_resource_extensions set title=? where id=?").bind("Bundle refreshed", imageId).run();
      await notifyStoragePublicationChanged(database, cache, [entryId]);
      const assetChanged = await fetch();
      assert.ok(assetChanged.kind === "page");
      assert.equal(assetChanged.refs.asset?.image?.some(item => item && typeof item === "object" && !Array.isArray(item) && item.title === "Bundle refreshed"), true);
      assert.equal(counted.count(), 3);
    } finally {
      await close();
    }
  });

  it("drops shared asset caches and schedules static HTML after asset and storage admin edits", async t => {
    const { database, close } = await openDatabase();
    database.execute(renderSqlSchema(storageTables));
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "asset-cache.example", canonicalPolicy: "independent" }],
      });
      assert.ok(site);
      const now = new Date().toISOString();
      const sourceId = crypto.randomUUID();
      const entryId = crypto.randomUUID();
      const objectKey = crypto.randomUUID();
      const firstId = crypto.randomUUID();
      const secondId = crypto.randomUUID();
      const unrelatedId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
      ).bind(sourceId, "storage", "Storage", "storage", "storage-entry", "storage-directory", "{}", now, now).run();
      await database.prepare(
        "insert into storage_objects (id, storage_key, object_key, content_type, size, etag, created_at, updated_at, deleted_at) values (?, ?, ?, ?, ?, ?, ?, ?, null)",
      ).bind(crypto.randomUUID(), "default", objectKey, "image/jpeg", 4, "etag", now, now).run();
      await database.prepare(
        "insert into storage_entries (id, storage_key, entry_kind, object_key, mount_key, logical_path, delivery_path, visibility, asset_type, asset_state, created_at, updated_at, deleted_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null)",
      ).bind(entryId, "default", "file", objectKey, siteStorageMountKey(), "album/source.jpg", "album/source.jpg", "public", "image", "ready", now, now).run();
      for (const id of [firstId, secondId]) {
        await database.prepare(
          "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', 'active', 1, ?, ?)",
        ).bind(id, sourceId, entryId, "Share", now, now).run();
      }
      const stored = new Map<string, string>([
        [assetCacheKey(firstId), "{\"id\":\"stale\"}"],
        [assetCacheKey(secondId), "{\"id\":\"stale\"}"],
        [assetCacheKey(unrelatedId), "keep"],
        ["page-document:asset-cache.example/", "old"],
        ["page-document:other.example/", "keep"],
      ]);
      const cache = {
        get: async (key: string) => stored.get(key) ?? null,
        put: async (key: string, value: string) => { stored.set(key, value); },
        delete: async (key: string) => { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        list: async () => [...stored.keys()],
      };
      const assets = createCmsAssetService(database, {} as never, cache as never);
      const current = await assets.readExtension(firstId);
      await assets.updateStorage({
        assetId: firstId,
        expectedRevision: current.revision,
        expectedStorageUpdatedAt: now,
        deliveryPath: "album/renamed.jpg",
      });
      assert.equal(stored.has(assetCacheKey(firstId)), false);
      assert.equal(stored.has(assetCacheKey(secondId)), false);
      assert.equal(stored.get(assetCacheKey(unrelatedId)), "keep");
      assert.equal(stored.has("page-document:asset-cache.example/"), false);
      assert.equal(stored.get("page-document:other.example/"), "keep");

      t.mock.method(Date, "now", () => Date.parse(now));
      const context = saveContext(database, cache);
      const queued: EnqueueJobInput<unknown>[] = [];
      let previousGeneration = stored.get(documentGenerationKey);
      const app = {
        ...context.app,
        configuration: { allowedOrigins: ["https://asset-cache.example"], staticDocumentUrls: ["https://asset-cache.example/"] },
        platform: { ...context.app.platform, mode: "production" as const },
        async storage() { return {} as never; },
        async jobPublisher() { return testDouble<Queue>({
          enqueueBatch: undefined,
          async enqueue(job) {
            assert.notEqual(stored.get(documentGenerationKey), previousGeneration);
            previousGeneration = stored.get(documentGenerationKey);
            queued.push(job);
            return {} as EnqueueReceipt;
          },
        }); },
      };
      const edited = await assets.readExtension(firstId);
      await updateAssetExtension({ ...context, app, body: { extensionId: firstId, expectedRevision: edited.revision, alt: "New alt" } });
      await updateAdminStorageEntry({ ...context, app, state: { auth: { audience: "admin" } } as RequestContext["state"],
        body: { storageKey: "default", mountKey: siteStorageMountKey(), objectKey, deliveryPath: "album/admin.jpg" } });
      await notifyStoragePublicationChanged(database, cache, [crypto.randomUUID()], app);
      assert.deepEqual(queued.map(job => job.job.key), [flushSiteHtmlPublicationJob.key, flushSiteHtmlPublicationJob.key]);
      assert.equal(queued[0]?.idempotencyKey, queued[1]?.idempotencyKey);
    } finally {
      await close();
    }
  });

  it("serves saved robots.txt despite stale cache and enforces the text limit", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "robots.example", canonicalPolicy: "independent" }],
      });
      assert.ok(site);
      const themeId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)")
        .bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      const memory = new Map<string, string>();
      const siteCache = {
        async get(key: string) { return memory.get(key) ?? null; },
        async getMany(keys: readonly string[]) { return keys.map((key) => memory.get(key) ?? null); },
        async put(key: string, value: string) { memory.set(key, value); },
        async delete(key: string) { memory.delete(key); },
      } as never;
      await refreshPublicHostCache(database, siteCache, site.id, [], { renderedDocuments: false });
      const cachedPages = createPublicPageService(database, siteCache);
      memory.set("seo", JSON.stringify({ robotsTxt: "User-agent: *\nAllow: /\n" }));
      const siteSeo = createCmsSeoService(database);
      const currentSeo = await siteSeo.ensureSite({ title: "Site" });
      await siteSeo.updateSite({
        expectedRevision: currentSeo.revision,
        robotsTxt: "User-agent: GPTBot\nDisallow: /\n",
      });
      const configuredRobots = await cachedPages.get({ host: "robots.example", path: "/robots.txt" });
      assert.equal(configuredRobots.kind, "robots");
      if (configuredRobots.kind === "robots") {
        assert.equal(configuredRobots.body, "User-agent: GPTBot\nDisallow: /\n\nSitemap: https://robots.example/sitemap.xml\n");
        assert.equal(configuredRobots.cache, "no-store");
      }

      const seo = createCmsSeoService(database);
      const created = await seo.ensureSite({ title: "Site" });
      const saved = await seo.updateSite({
        expectedRevision: created.revision,
        content: { title: "Site" },
        robotsTxt: `${"User-agent: *\n".padEnd(7999, "x")}`,
      });
      assert.equal(saved.robotsTxt.length, 8000);
      assert.equal(saved.robotsTxt.endsWith("\n"), true);
      const echoed = await seo.updateSite({
        expectedRevision: saved.revision,
        content: { title: "Site" },
        robotsTxt: saved.robotsTxt,
      });
      assert.equal(echoed.robotsTxt, saved.robotsTxt);
      await assert.rejects(
        () => seo.updateSite({
          expectedRevision: echoed.revision,
          content: { title: "Site" },
          robotsTxt: "x".repeat(8000),
        }),
        CmsValidationError,
      );
    } finally {
      await close();
    }
  });

  it("replaces page slots from a locale row and skips page translation", async (t) => {
    const { database, close } = await openDatabase();
    try {
      const now = new Date().toISOString();
      const sites = createCmsSiteService(database);
      const site = await sites.create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
        domains: [{ host: "slots.example", canonicalPolicy: "independent" }],
      });
      const themeId = crypto.randomUUID();
      const templateId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Blog", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(templateId, themeId, "home", "Home", "{}", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, {
        key: "home", parentKey: "home",
        name: "Home",
        type: "page",
        routePrefix: "",
        defaultTemplateKey: "home",
      });
      await installEntityFixture(database, home.id, { key: home.key });
      const entries = createCmsEntryService(database);
      const homeEntry = await entries.create(home.id, { page: { routeKey: "/", templateKey: "home" } });
      const parent = await entries.create(home.id, { page: { routeKey: "guide", templateKey: "home" } });
      assert.ok(homeEntry.page && parent.page);
      const related = await createCmsModuleService(database).create(site.id, { key: "related", name: "Related", type: "model" });
      await installEntityFixture(database, related.id, { key: related.key });
      const sourceRef = { reference: "module.related", id: (await entries.create(related.id, {})).id };
      const localRef = { reference: "module.related", id: (await entries.create(related.id, {})).id };
      const hello = JSON.stringify({ related: sourceRef, slots: { main: [{ id: "a", key: "heading", messages: { title: "Hello" } }] } });
      await database.prepare("update cms_pages set content_json=? where id=?").bind(hello, homeEntry.page.id).run();
      const themes = createCmsThemeService(database);
      await assert.rejects(() => themes.createPageLocale(homeEntry.page!.id, "en"), CmsValidationError);
      await assert.rejects(() => themes.createPageLocale(homeEntry.page!.id, "fr"), CmsValidationError);
      const machine = { slots: { main: { a: { messages: { title: "Machine" } }, p: { messages: { title: "Machine" } } } } };
      const machineTranslation = {
        async getManyWithSource(keys: readonly string[]) {
          return keys.map((key) => key.includes(".page.") ? { source: { version: 2, source: { headline: "Source" } }, record: { sourceVersion: 2, value: machine } } : null);
        },
        async submit() {
          return undefined;
        },
        async readSource() {
          return undefined;
        },
      } as unknown as Translation;
      const translatedPages = createPublicPageService(database, undefined, machineTranslation);
      const before = await translatedPages.get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(before.kind, "page");
      if (before.kind === "page") {
        assert.deepEqual(before.refs.module?.related?.map((item) => (item as { id: string }).id).sort(), [sourceRef.id]);
        assert.equal(slotTitle(before.page), "Machine");
      }
      const delayedPages = createPublicPageService(database, undefined, {
        ...machineTranslation,
        async getManyWithSource(keys, locale, options) {
          assert.equal(options?.repairCache, false);
          await new Promise(resolve => setTimeout(resolve, 300));
          return machineTranslation.getManyWithSource(keys, locale, options);
        },
      });
      const delayed = await delayedPages.get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(delayed.kind, "page");
      if (delayed.kind === "page") assert.equal(slotTitle(delayed.page), "Machine");
      const failingPages = createPublicPageService(database, undefined, testDouble<Translation>({
        async readCachedCurrent() { throw new Error("Translation cache unavailable"); },
        async getManyWithSource() { throw new Error("Translation store unavailable"); },
      }));
      const fallback = await failingPages.get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(fallback.kind, "page");
      if (fallback.kind === "page") {
        assert.equal(slotTitle(fallback.page), "Hello");
        assert.equal(fallback.translationComplete, false);
      }
      const slowPages = createPublicPageService(database, undefined, testDouble<Translation>({
        async readCachedCurrent(keys) { return keys.map(() => undefined); },
        getManyWithSource() { return new Promise(() => {}); },
      }));
      const timedFallback = await slowPages.get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(timedFallback.kind, "page");
      if (timedFallback.kind === "page") assert.equal(slotTitle(timedFallback.page), "Hello");

      const generationKey = translationLocaleGenerationKey("zh-cn");
      const storedGenerations = new Map([[generationKey, "before-render"]]);
      const cacheBatches: (readonly string[])[] = [];
      const generationCache = {
        async get(key: string) { return storedGenerations.get(key) ?? null; },
        async getMany(keys: readonly string[]) {
          cacheBatches.push(keys);
          return keys.map(key => storedGenerations.get(key) ?? null);
        },
        async put(key: string, value: string) { storedGenerations.set(key, value); },
        async delete(key: string) { storedGenerations.delete(key); },
        async list() { return [...storedGenerations.keys()]; },
      };
      const overlapping = await createPublicPageService(database, generationCache, {
        ...machineTranslation,
        async getManyWithSource(keys, locale, options) {
          assert.deepEqual(options, { requireRecord: true, repairCache: false });
          storedGenerations.set(generationKey, "while-rendering");
          return machineTranslation.getManyWithSource(keys, locale, options);
        },
      }).get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(overlapping.translationGeneration, "before-render");
      assert.equal(storedGenerations.get(generationKey), "while-rendering");
      assert.ok(cacheBatches.some(keys => keys.includes(generationKey) && keys.includes(filePathCatalogKey())));
      assert.ok(cacheBatches.some(keys => keys.includes(`seo-page:${homeEntry.page!.id}`) &&
        keys.includes(`seo-locale:${homeEntry.page!.id}:zh-cn`)));
      const created = await createCmsThemeService(database, {
        translation: {
          ...machineTranslation,
          async getManyWithSource(keys, locale, options) {
            assert.deepEqual(options, { requireRecord: true, repairCache: false });
            return machineTranslation.getManyWithSource(keys, locale, options);
          },
        },
      }).createPageLocale(homeEntry.page.id, "zh-cn");
      assert.equal(created.revision, 1);
      assert.equal(slotTitle(JSON.parse(created.contentJson)), "Machine");
      const withDraft = await translatedPages.get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(withDraft.kind, "page");
      if (withDraft.kind === "page") assert.equal(slotTitle(withDraft.page), "Machine");
      await assert.rejects(() => themes.createPageLocale(homeEntry.page!.id, "zh-cn"), CmsConflictError);
      const readStarted = Promise.withResolvers<void>();
      const allowCacheFill = Promise.withResolvers<void>();
      const localeValues = new Map<string, string>();
      const localeCache = {
        ...generationCache,
        async get(key: string) { return localeValues.get(key) ?? null; },
        async getMany(keys: readonly string[]) { return keys.map(key => localeValues.get(key) ?? null); },
        async put(key: string, value: string) {
          if (value === "null") {
            readStarted.resolve();
            await allowCacheFill.promise;
          }
          localeValues.set(key, value);
        },
      };
      const coldDraftRead = readPageLocaleRecord(database, localeCache, homeEntry.page.id, "zh-cn");
      await readStarted.promise;
      const saved = await themes.savePageLocale({
        pageId: homeEntry.page!.id,
        locale: "zh-cn",
        expectedRevision: created.revision,
        expectedTemplateKey: "home",
        contentJson: JSON.stringify({ related: localRef, slots: { main: [{ id: "a", key: "heading", messages: { title: "\u4f60\u597d" } }] } }),
      });
      const refresh = refreshPageLocale(database, localeCache, homeEntry.page.id, "zh-cn");
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(localeValues.has(`page-locale:${homeEntry.page.id}:zh-cn`), false);
      } finally {
        allowCacheFill.resolve();
        await Promise.all([coldDraftRead, refresh]);
      }
      assert.equal(slotTitle(await readPageLocaleRecord(database, localeCache, homeEntry.page.id, "zh-cn")), "\u4f60\u597d");
      await database.prepare("update cms_pages set template_key=? where id=?").bind("alternate", homeEntry.page.id).run();
      await assert.rejects(() => themes.savePageLocale({
        pageId: homeEntry.page!.id,
        locale: "zh-cn",
        expectedRevision: saved.revision,
        expectedTemplateKey: "home",
        contentJson: "{}",
      }), /The page template has changed/);
      assert.equal((await themes.readPageLocale(homeEntry.page.id, "zh-cn")).revision, saved.revision);
      await database.prepare("update cms_pages set template_key=? where id=?").bind("home", homeEntry.page.id).run();
      const prepare = database.prepare.bind(database);
      const changeBindingDuringWrite = t.mock.method(database, "prepare", (sql: string) => {
        if (/^update "?cms_page_locales"? set /.test(sql)) {
          database.execute(`update cms_pages set template_key='alternate' where id='${homeEntry.page!.id}'`);
        }
        return prepare(sql);
      });
      try {
        await assert.rejects(() => themes.savePageLocale({
          pageId: homeEntry.page!.id,
          locale: "zh-cn",
          expectedRevision: saved.revision,
          expectedTemplateKey: "home",
          contentJson: "{}",
        }), CmsConflictError);
        assert.equal((await themes.readPageLocale(homeEntry.page.id, "zh-cn")).revision, saved.revision);
      } finally {
        changeBindingDuringWrite.mock.restore();
        await database.prepare("update cms_pages set template_key=? where id=?").bind("home", homeEntry.page.id).run();
      }
      const localized = await translatedPages.get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(localized.kind, "page");
      if (localized.kind === "page") {
        assert.deepEqual(localized.refs.module?.related?.map((item) => (item as { id: string }).id).sort(), [localRef.id]);
        assert.equal(slotTitle(localized.page), "\u4f60\u597d");
      }
      const source = await translatedPages.get({ host: "slots.example", path: "/" });
      assert.equal(source.kind, "page");
      if (source.kind === "page") {
        assert.deepEqual(source.refs.module?.related?.map((item) => (item as { id: string }).id).sort(), [sourceRef.id]);
        assert.equal(slotTitle(source.page), "Hello");
      }
      await entries.update(homeEntry.id, { expectedRevision: homeEntry.revision, parentEntryId: parent.id });
      const withParent = await translatedPages.get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(withParent.kind, "page");
      if (withParent.kind === "page") {
        assert.deepEqual(withParent.refs.module?.related?.map((item) => (item as { id: string }).id).sort(), [localRef.id]);
        const parentRecord = withParent.parent && typeof withParent.parent === "object" && !Array.isArray(withParent.parent)
          ? withParent.parent as { entryId?: string }
          : undefined;
        assert.equal(parentRecord?.entryId, parent.id);
        assert.equal(parentRecord && "page" in parentRecord, false);
      }
      const copied = await entries.copy(homeEntry.id, {});
      assert.ok(copied.page);
      const copiedRow = await database.prepare(
        "select content_json from cms_page_locales where page_id=? and locale=?",
      ).bind(copied.page.id, "zh-cn").first<{ content_json: string }>();
      assert.equal(slotTitle(JSON.parse(copiedRow?.content_json ?? "{}")), "\u4f60\u597d");
      assert.equal(saved.revision, 2);
      await assert.rejects(() => themes.savePageLocale({
        pageId: homeEntry.page!.id,
        locale: "zh-cn",
        expectedRevision: created.revision,
        contentJson: JSON.stringify({ slots: { main: [{ id: "a", key: "heading", messages: { title: "\u51b2\u7a81" } }] } }),
      }), CmsConflictError);
      const unchanged = await themes.readPageLocale(homeEntry.page.id, "zh-cn");
      assert.equal(slotTitle(JSON.parse(unchanged.contentJson)), "\u4f60\u597d");
      const entryRevision = await database.prepare("select revision from cms_entry_home where id=?").bind(homeEntry.id).first<{ revision: number }>();
      await themes.updatePageDocument({
        pageId: homeEntry.page!.id,
        entryId: homeEntry.id,
        expectedRevision: Number(entryRevision?.revision),
        contentJson: JSON.stringify({ slots: { main: [{ id: "a", key: "heading", messages: { title: "Changed" } }] } }),
      });
      const localeAfterDefaultSave = await themes.readPageLocale(homeEntry.page.id, "zh-cn");
      assert.equal(slotTitle(JSON.parse(localeAfterDefaultSave.contentJson)), "\u4f60\u597d");
      const changedDefault = await translatedPages.get({ host: "slots.example", path: "/" });
      assert.equal(changedDefault.kind, "page");
      if (changedDefault.kind === "page") assert.equal(slotTitle(changedDefault.page), "Changed");
      await patchCmsSiteRecord(database, { supportedLocales: ["en"] });
      assert.equal(await readPageContentLocale(database, homeEntry.page.id, "zh-cn", { defaultLocale: "en", supportedLocales: ["en"] }), undefined);
      const removed = await translatedPages.get({ host: "slots.example", path: "/zh-cn" });
      assert.equal(removed.kind, "error");
      if (removed.kind === "error") assert.equal(removed.reason, "no-page");
      const kept = await translatedPages.get({ host: "slots.example", path: "/" });
      assert.equal(kept.kind, "page");
      if (kept.kind === "page") assert.equal(slotTitle(kept.page), "Changed");
    } finally {
      await close();
    }
  });

  it("serves one language per domain and keeps the source language separate", async (test) => {
    const { database, close } = await openDatabase();
    try {
      const sites = createCmsSiteService(database);
      const site = await sites.create({
        defaultLocale: "zh-cn",
        supportedLocales: ["zh-cn", "en-us"],
        defaultCurrency: "usd",
        localeRouting: "host",
        domains: [
          { host: "en.example", canonicalPolicy: "independent", defaultLocale: "en-us" },
          { host: "cn.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
        ],
      });
      const unpublished = await createPublicPageService(database).get({ host: "en.example", path: "/" });
      assert.equal(unpublished.kind, "error");
      if (unpublished.kind === "error") {
        assert.equal(unpublished.reason, "theme-missing");
        assert.equal(unpublished.locale, "en-us");
      }
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Host", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, { key: "home", name: "Home", type: "page", routePrefix: "" });
      await installEntityFixture(database, home.id, { key: home.key });
      const entry = await createCmsEntryService(database).create(home.id, { page: { routeKey: "/", templateKey: "home", includeInSitemap: true } });
      assert.ok(entry.page);
      const pages = createPublicPageService(database);
      const english = await pages.get({ host: "en.example", path: "/" });
      assert.equal(english.kind, "page");
      if (english.kind === "page") assert.equal(english.locale, "en-us");
      const chinese = await pages.get({ host: "cn.example", path: "/about" });
      assert.equal(chinese.kind, "error");
      if (chinese.kind === "error") {
        assert.equal(chinese.reason, "no-page");
        assert.equal(chinese.locale, "zh-cn");
      }
      const identity = await readPublicPageIdentity(database, "/zh-cn");
      assert.equal(identity, undefined);
      const prefixed = await pages.get({ host: "en.example", path: "/zh-cn" });
      assert.equal(prefixed.kind, "error");
      if (prefixed.kind === "error") {
        assert.equal(prefixed.reason, "no-page");
        assert.equal(prefixed.locale, "en-us");
      }
      const child = await pages.get({ host: "en.example", path: "/sitemap-home.xml" });
      assert.equal(child.kind, "sitemap");
      if (child.kind === "sitemap" && child.document.type === "urlset") {
        assert.deepEqual(child.document.urls.map((url) => url.loc), ["https://en.example/"]);
        const url = child.document.urls[0];
        assert.ok(url);
        assert.equal(url.alternates.find((item) => item.hreflang === "en-US")?.href, "https://en.example/");
        assert.equal(url.alternates.find((item) => item.hreflang === "zh-CN")?.href, "https://cn.example/");
        assert.equal(url.alternates.find((item) => item.hreflang === "x-default")?.href, "https://cn.example/");
      }
      assert.equal(english.kind, "page");
      if (english.kind === "page") {
        const adapted = adaptPublicPayload(english, new URL("https://en.example/"));
        assert.equal(adapted.kind, "page");
        if (adapted.kind === "page") {
          const alternates = seoHead(adapted).alternates;
          assert.equal(alternates.find((item) => item.hreflang === "en-US")?.href, "https://en.example/");
          assert.equal(alternates.find((item) => item.hreflang === "zh-CN")?.href, "https://cn.example/");
          const locales = seoHead(adapted).meta.filter((item) => item.property === "og:locale:alternate").map((item) => item.content);
          assert.deepEqual(locales, ["zh_CN"]);
        }
      }
      const localPages = createPublicPageService(database, undefined, undefined, { mode: "development" });
      const localPrefixed = await localPages.get({ host: "127.0.0.1", path: "/zh-cn" });
      assert.equal(localPrefixed.kind, "error");
      if (localPrefixed.kind === "error") {
        assert.equal(localPrefixed.reason, "no-page");
        assert.equal(localPrefixed.locale, "en-us");
      }
      const local = await localPages.get({ host: "127.0.0.1", path: "/" });
      assert.equal(local.kind, "page");
      if (local.kind === "page") {
        const adapted = adaptPublicPayload(local, new URL("http://127.0.0.1:3000/"));
        assert.equal(adapted.kind, "page");
        if (adapted.kind === "page") {
          const alternates = seoHead(adapted).alternates;
          assert.equal(alternates.find((item) => item.hreflang === "en-US")?.href, "http://127.0.0.1:3000/");
          assert.equal(alternates.find((item) => item.hreflang === "zh-CN")?.href, "http://127.0.0.1:3000/zh-cn");
        }
      }

      const stored = new Map<string, string>();
      const cache = {
        get: async (key: string) => stored.get(key) ?? null,
        put: async (key: string, value: string) => { stored.set(key, value); },
        delete: async (key: string) => { stored.delete(key); },
        getMany: async (keys: readonly string[]) => keys.map(key => stored.get(key) ?? null),
        list: async () => [...stored.keys()],
      };
      const cachedPages = createPublicPageService(database, cache);
      const cachedLocalPages = createPublicPageService(database, cache, undefined, { mode: "development" });
      for (const host of ["en.example", "cn.example"]) await cachedPages.get({ host, path: "/" });
      const oldHost = stored.get("host:en.example")!;
      const nextTheme = crypto.randomUUID();
      const nextTemplate = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(nextTheme, "Next", "{}", now, now).run();
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(nextTemplate, nextTheme, "home", "Home", "{}", now, now).run();
      const context = saveContext(database, cache);
      const zones = ["a".repeat(32), "b".repeat(32)];
      const queued: EnqueueJobInput<unknown>[] = [];
      const app = {
        ...context.app,
        configuration: { allowedOrigins: ["https://en.example", "https://cn.example"], staticDocumentUrls: ["https://en.example/"] },
        async jobPublisher() { return testDouble<Queue>({
          enqueueBatch: undefined,
          async enqueue(job) { queued.push(job); return {} as EnqueueReceipt; },
        }); },
        config: async () => cmsConfigFrom(database, cache),
        platform: { ...context.app.platform, mode: "production" as const, environment: {
          CLOUDFLARE_CACHE_ZONE_IDS: [...zones, zones[0]].join(","),
          CLOUDFLARE_CACHE_PURGE_TOKEN: "fixture-token",
        } },
      };
      const purged: { zone: string; tag: string }[] = [];
      let failZone = false;
      const edge = test.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
        const zone = new URL(String(input)).pathname.split("/")[4];
        assert.equal(init?.method, "POST");
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-token");
        assert.equal(JSON.parse(stored.get("host:en.example")!).themeId, nextTheme);
        assert.equal(JSON.parse(stored.get("host:cn.example")!).themeId, nextTheme);
        purged.push({ zone, tag: JSON.parse(String(init?.body)).tags[0] });
        return Response.json({ success: !failZone || zone !== zones[1] });
      });
      try {
        await publishTheme({ ...context, app, body: { themeId: nextTheme } });
        assert.deepEqual(purged, zones.map(zone => ({ zone, tag: "cms:site:site" })));
        assert.equal(queued.pop()?.job.key, flushSiteHtmlPublicationJob.key);
        purged.length = 0;
        await updateTemplate({ ...context, app, body: { templateId: nextTemplate, expectedRevision: 1, contentJson: '{"slots":{}}' } });
        assert.equal(queued.pop()?.job.key, flushSiteHtmlPublicationJob.key);
        assert.deepEqual(purged, zones.map(zone => ({ zone, tag: "cms:site:site" })));
        purged.length = 0;
        await purgePublishedCmsDocuments({ ...context, app }, "site", "zh-CN");
        assert.deepEqual(purged, zones.map(zone => ({ zone, tag: "cms:site:site:locale:zh-cn" })));
        purged.length = 0;
        const beforeManualClear = stored.get(localeRoutingCacheGenerationKey);
        const filesBeforeManualClear = await publicFilesVersion(database);
        const cleared = await clearWarmCache({ ...context, app });
        assert.deepEqual(cleared.data, { cloudflareCleared: true });
        assert.equal(stored.get(localeRoutingCacheGenerationKey), beforeManualClear);
        assert.equal(await publicFilesVersion(database), filesBeforeManualClear);
        assert.ok(stored.get(htmlDocumentGenerationKey));
        assert.deepEqual(purged, zones.map(zone => ({ zone, tag: "cms:site:site" })));
        purged.length = 0;
        const beforePageClear = stored.get(localeRoutingCacheGenerationKey);
        await assert.rejects(() => clearPageWarmCache({ ...context, app, body: {} }), { code: "invalid_input" });
        await assert.rejects(() => clearWarmCache({ ...context, app, body: { pageId: entry.page!.id } }), { code: "invalid_input" });
        assert.equal(stored.get(localeRoutingCacheGenerationKey), beforePageClear);
        assert.deepEqual(purged, []);
        const pageClear = await clearPageWarmCache({ ...context, app, body: { pageId: entry.page.id } });
        assert.deepEqual(pageClear.data, { cloudflareCleared: true });
        assert.equal(stored.get(localeRoutingCacheGenerationKey), beforePageClear);
        for (const host of ["en.example", "cn.example"]) {
          assert.ok(stored.get(htmlDocumentPathGenerationKey(host, "/")!));
          assert.equal(stored.get(htmlDocumentPathGenerationKey(host, "/other")!), undefined);
          assert.equal(stored.get(pageDocumentPathGenerationKey(host, "/")!), undefined);
        }
        assert.deepEqual(purged, zones.map(zone => ({ zone, tag: `cms:site:site:page:${entry.page!.id}` })));
        purged.length = 0;
        const document = await createCmsThemeService(database).readPageDocument(entry.page.id);
        const siteGeneration = stored.get(documentGenerationKey);
        const pageGenerations = ["en.example", "cn.example"].map(host => pageDocumentPathGenerationKey(host, "/")!);
        const beforeSave = pageGenerations.map(key => stored.get(key));
        await updatePageDocument({
          ...context, app,
          body: {
            pageId: entry.page.id, entryId: entry.id, expectedRevision: document.entryRevision,
            contentJson: '{"slots":{"content":[]}}',
          },
        });
        assert.equal(stored.get(documentGenerationKey), siteGeneration);
        assert.equal(stored.get(localeRoutingCacheGenerationKey), beforePageClear);
        for (const [index, key] of pageGenerations.entries()) assert.notEqual(stored.get(key), beforeSave[index]);
        for (const host of ["en.example", "cn.example"]) assert.equal(stored.get(pageDocumentPathGenerationKey(host, "/other")!), undefined);
        assert.deepEqual(purged, zones.map(zone => ({ zone, tag: `cms:site:site:page:${entry.page!.id}` })));
        purged.length = 0;
        const development = { ...app, platform: { ...app.platform, mode: "development" as const } };
        assert.deepEqual((await clearWarmCache({ ...context, app: development })).data, { cloudflareCleared: false });
        assert.deepEqual(purged, []);
        failZone = true;
        await assert.rejects(() => purgePublishedCmsDocuments({ ...context, app }, "site"), { code: "cms_edge_purge_failed" });
      } finally {
        edge.mock.restore();
      }
      const publishedGeneration = stored.get(localeRoutingCacheGenerationKey);
      assert.ok(publishedGeneration);
      // A request that started before publication can still write the previous host snapshot.
      stored.set("host:en.example", oldHost);
      for (const [host, locale] of [["en.example", "en-us"], ["cn.example", "zh-cn"]]) {
        const payload = await cachedPages.get({ host, path: "/" });
        assert.equal(payload.kind === "page" && payload.themeId, nextTheme);
        assert.equal(payload.locale, locale);
      }
      await refreshPublicHostCache(database, cache, site.id, [], { renderedDocuments: false });
      assert.equal(stored.get(localeRoutingCacheGenerationKey), publishedGeneration);

      const previousLocal = await cachedLocalPages.get({ host: "localhost", path: "/" });
      assert.equal(previousLocal.locale, "en-us");
      assert.equal(previousLocal.cache, "no-store");
      await reorderDomains({ ...context, app, body: { ids: [...site.domains].reverse().map(domain => domain.id) } });
      assert.notEqual(stored.get(localeRoutingCacheGenerationKey), publishedGeneration);
      const reorderedLocal = await cachedLocalPages.get({ host: "localhost", path: "/" });
      assert.equal(reorderedLocal.locale, "zh-cn");
      assert.equal(reorderedLocal.kind === "page" && reorderedLocal.themeId, nextTheme);

    } finally {
      await close();
    }
  });

  it("merges a saved translation tree without reading a theme catalog", async () => {
    const { database, close } = await openDatabase();
    try {
      const now = new Date().toISOString();
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
        domains: [{ host: "catalog.example", canonicalPolicy: "independent" }],
      });
      const themeId = crypto.randomUUID();
      const content = JSON.stringify({
        settings: { brandName: "Source" },
        slots: { main: [{ id: "a", key: "heading", messages: { title: "Hello" } }] },
      });
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Catalog", content, now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, {
        key: "home",
        name: "Home",
        type: "page",
        routePrefix: "",
        defaultTemplateKey: "home",
      });
      await installEntityFixture(database, home.id, { key: home.key });
      await createCmsEntryService(database).create(home.id, { page: { routeKey: "/", templateKey: "home" } });
      let submits = 0;
      const pages = createPublicPageService(database, undefined, {
        async getManyWithSource(keys: readonly string[]) {
          return keys.map((key) => key === layoutDetailBase(site.id, themeId) ? { source: { version: 2, source: { headline: "Source" } }, record: { sourceVersion: 2, value: { settings: { brandName: "\u8bd1\u6587" } } } } : null);
        },
        async submit() {
          submits += 1;
        },
        async readSource() {
          return undefined;
        },
      } as never);
      const source = await pages.get({ host: "catalog.example", path: "/" });
      assert.equal(source.kind, "page");
      if (source.kind === "page") assert.equal(layoutBrand(source.layout), "Source");
      const translated = await pages.get({ host: "catalog.example", path: "/zh-cn" });
      assert.equal(translated.kind, "page");
      if (translated.kind === "page") {
        assert.equal(layoutBrand(translated.layout), "\u8bd1\u6587");
        assert.equal(slotTitle(translated.layout), "Hello");
      }
      const missing = await pages.get({ host: "catalog.example", path: "/missing" });
      assert.equal(missing.kind, "error");
      const missingLocale = await pages.get({ host: "catalog.example", path: "/zh-cn/missing" });
      assert.equal(missingLocale.kind, "error");
      assert.equal(submits, 0);
    } finally {
      await close();
    }
  });

  it("resolves translated layout assets and 404 navigation without loading linked page bodies", async () => {
    const { database, close } = await openDatabase();
    database.execute(renderSqlSchema(storageTables));
    try {
      const now = new Date().toISOString();
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
        domains: [{ host: "translated-ref.example", canonicalPolicy: "independent" }],
      });
      const themeId = crypto.randomUUID();
      const sourceId = crypto.randomUUID();
      const imageId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Translated", JSON.stringify({ settings: { brandName: "Source" } }), now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare(
        "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
      ).bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
      ).bind(sourceId, "remote", "Remote", "remote-url", "remote-file", "asset-virtual", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', 'active', 1, ?, ?)",
      ).bind(imageId, sourceId, "https://cdn.example/translated.png", "Translated", now, now).run();
      const home = await createCmsModuleService(database).create(site.id, { key: "home", name: "Home", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, home.id, { key: home.key });
      const linked = await createCmsEntryService(database).create(home.id, { page: { routeKey: "/", templateKey: "home" } });
      const observed = countMatchingQueries(database, sql => /select id,content_json,route_path from [" ]*cms_pages\b/i.test(sql));
      const pages = createPublicPageService(observed.database, undefined, {
        async getManyWithSource(keys: readonly string[]) {
          return keys.map((key) => key === layoutDetailBase(site.id, themeId) ? {
            source: { version: 1, source: { settings: { brandName: "Source" } } },
            record: { sourceVersion: 1, value: {
              image: { reference: "asset.image", id: imageId },
              link: { reference: "module.home", id: linked.id },
            } },
          } : null);
        },
        async submit() { return undefined; },
        async readSource() { return undefined; },
      } as never);
      const source = await pages.get({ host: "translated-ref.example", path: "/" });
      assert.equal(source.kind, "page");
      if (source.kind === "page") assert.equal(source.refs.asset?.image?.some((item) => item && typeof item === "object" && !Array.isArray(item) && (item as { id?: string }).id === imageId) ?? false, false);
      const translated = await pages.get({ host: "translated-ref.example", path: "/zh-cn" });
      assert.equal(translated.kind, "page");
      if (translated.kind !== "page") return;
      const images = translated.refs.asset?.image ?? [];
      assert.equal(images.filter((item) => item && typeof item === "object" && !Array.isArray(item) && (item as { id?: string }).id === imageId).length, 1);
      const missing = await pages.get({ host: "translated-ref.example", path: "/zh-cn/missing" });
      assert.ok(missing.kind === "error" && missing.status === 404);
      assert.deepEqual(missing.refs?.asset?.image, images);
      assert.deepEqual(missing.refs?.module?.home, [{ id: linked.id, moduleKey: "home", path: "/", fields: {} }]);
      assert.equal(observed.count(), 0);
    } finally {
      await close();
    }
  });

  it("limits module SEO publication to that module and retains site-wide publication for site fields", async t => {
    const { database, close } = await openDatabase();
    t.after(close);
    const now = new Date().toISOString();
    const site = await createCmsSiteService(database).create({
      defaultLocale: "en", supportedLocales: ["en", "ja-jp"], defaultCurrency: "usd",
      domains: [{ host: "publication.example", canonicalPolicy: "independent" }],
    });
    const themeId = crypto.randomUUID();
    await database.prepare("insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?,?,?,1,?,?)")
      .bind(themeId, "Theme", "{}", now, now).run();
    await patchCmsSiteRecord(database, { publishedThemeId: themeId });
    await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
      .bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
    const module = await createCmsModuleService(database).create(site.id, { key: "article", name: "Article", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: "article" });
    await createCmsEntryService(database).create(module.id, { page: { routeKey: "/catalog", templateKey: "home" } });
    const unrelated = await createCmsModuleService(database).create(site.id, { key: "landing", name: "Landing", type: "page", routePrefix: "" });
    await installEntityFixture(database, unrelated.id, { key: "landing" });
    await createCmsEntryService(database).create(unrelated.id, { page: { routeKey: "/other", templateKey: "home" } });
    const fields = await installSiteFieldsFixture(database, [{ key: "brand", type: "text" }]);
    const stored = new Map<string, string>();
    let cacheScans = 0;
    const cache: Cache = {
      async get(key) { return stored.get(key) ?? null; },
      async getMany(keys) { return keys.map(key => stored.get(key) ?? null); },
      async put(key, value) { stored.set(key, value); },
      async delete(key) { stored.delete(key); },
      async list() { cacheScans++; return [...stored.keys()]; },
    };
    const queued = new Map<string, EnqueueJobInput<unknown>>();
    const queue = testDouble<Queue>({
      enqueueBatch: undefined,
      async enqueue(job) {
        queued.set(job.idempotencyKey!, job);
        return {} as EnqueueReceipt;
      },
    });
    const origin = "https://publication.example";
    const address = origin + "/ja-jp/catalog";
    const unrelatedAddress = origin + "/ja-jp/other";
    const ctx = saveContext(database, cache);
    const app: RequestContext["app"] = { ...ctx.app,
      platform: { mode: "production", deployment: "workers", appName: "test", environment: {} },
      configuration: { allowedOrigins: [origin], staticDocumentUrls: [address, unrelatedAddress, origin + "/missing", "https://other.example/catalog"] },
      async jobPublisher() { return queue; },
    };
    t.mock.method(Date, "now", () => 1_800_000_000_000);
    await saveSeoModule({ ...ctx, app, body: { moduleId: module.id, includeInSitemap: false } });
    assert.equal(queued.size, 0);
    assert.equal(await cache.get(documentGenerationKey), null);
    assert.notEqual(await publicFilesVersion(database), "initial");
    await saveSeoModule({ ...ctx, app, body: { moduleId: module.id, content: { title: "Latest" } } });
    assert.equal(await cache.get(documentGenerationKey), null);
    assert.ok(await cache.get(pageDocumentPathGenerationKey("publication.example", "/ja-jp/catalog")!));
    assert.equal(await cache.get(pageDocumentPathGenerationKey("publication.example", "/ja-jp/other")!), null);
    assert.equal(queued.size, 1);
    const [job] = [...queued.values()];
    assert.equal(job!.job.key, flushSiteHtmlPublicationJob.key);
    assert.deepEqual(job!.payload, { moduleId: module.id });
    const handler = cmsBackgroundHandlers.get("job:" + flushSiteHtmlPublicationJob.key);
    assert.ok(handler);
    const observed = countMatchingQueries(database, sql => /module\.id\s*=\s*\?/i.test(sql));
    const capabilities: Record<string, unknown> = { database: observed.database, cache, queue, serviceConfiguration: app.configuration };
    await (await handler.create({ get: key => capabilities[key] }))(job!.payload, undefined);
    assert.equal(observed.count(), 1);
    const targets = () => [...queued.values()].filter(item => item.job.key === warmPageHtmlJob.key).map(item => {
      const { url, locale } = item.payload as { url: string; locale: string };
      return { url, locale };
    });
    assert.deepEqual(targets(), [{ url: address, locale: "ja-jp" }]);
    queued.clear();
    const readCatalog = () => createPublicPageService(database, cache, undefined, { snapshots: true }).get({ host: "publication.example", path: "/catalog" });
    const previous = await readCatalog();
    assert.equal(previous.kind, "page");
    assert.equal(previous.fields.site?.brand, undefined);
    const previousHtmlKey = "page-document:publication.example/catalog";
    stored.set(previousHtmlKey, "previous-version");
    const fileVersion = await publicFilesVersion(database);
    await saveFixedValues({ ...ctx, app, body: { ownerType: "site", ownerId: site.id, expectedRevision: fields.version, values: { brand: "Latest" } } });
    assert.ok(await cache.get(documentGenerationKey));
    assert.equal(cacheScans, 0);
    assert.equal(stored.get(previousHtmlKey), "previous-version");
    assert.equal(await publicFilesVersion(database), fileVersion);
    const updated = await readCatalog();
    assert.equal(updated.kind, "page");
    assert.equal(updated.fields.site?.brand, "Latest");
    const [siteJob] = [...queued.values()];
    assert.deepEqual(siteJob!.payload, {});
    await (await handler.create({ get: key => capabilities[key] }))(siteJob!.payload, undefined);
    assert.deepEqual(targets(), [{ url: address, locale: "ja-jp" }, { url: unrelatedAddress, locale: "ja-jp" }]);

    queued.clear();
    const lastAddress = origin + "/other";
    capabilities.serviceConfiguration = { ...app.configuration, staticDocumentUrls: [lastAddress, unrelatedAddress, address,
      ...Array.from({ length: 72 }, (_, index) => `${origin}/ja-jp/missing-${String(index).padStart(2, "0")}`), address] };
    const dispatch = await handler.create({ get: key => capabilities[key] });
    const execution = { jobId: crypto.randomUUID() } as never;
    await dispatch({}, execution);
    await dispatch({}, execution);
    assert.deepEqual(targets(), [{ url: address, locale: "ja-jp" }]);
    const continuations = [...queued.values()].filter(item => item.job.key === flushSiteHtmlPublicationJob.key);
    assert.equal(continuations.length, 1);
    assert.deepEqual(continuations[0]?.payload, { afterUrl: origin + "/ja-jp/missing-70" });
    await createCmsRedirectService(database).create(site.id, { fromPath: "/ja-jp/other", toPath: "/catalog" });
    await dispatch(continuations[0]?.payload, { jobId: crypto.randomUUID() } as never);
    assert.deepEqual(targets(), [{ url: address, locale: "ja-jp" }, { url: lastAddress, locale: "en" }]);
  });

  it("resumes static submission for an active translation release without preparing it again", async t => {
    const { database, close } = await openDatabase();
    t.after(close);
    const origin = "https://publication.example";
    const site = await createCmsSiteService(database).create({
      defaultLocale: "en", supportedLocales: ["en", "ja-jp"], defaultCurrency: "usd",
      domains: [{ host: new URL(origin).hostname, canonicalPolicy: "independent" }],
    });
    const theme = await createCmsThemeService(database).createInitial(site.id, "Theme");
    await patchCmsSiteRecord(database, { publishedThemeId: theme.id });
    const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: "page" });
    await createCmsEntryService(database).create(module.id, { page: { routeKey: "/catalog", templateKey: "page" } });
    await createCmsEntryService(database).create(module.id, { page: { routeKey: "/other", templateKey: "page" } });
    const candidate = { generation: "release-" + crypto.randomUUID(), locale: "ja-jp" };
    const generationKey = translationLocaleGenerationKey(candidate.locale);
    const cache = testDouble<Cache>({
      async get(key) { return key === generationKey ? candidate.generation : null; },
      async getMany(keys) { return keys.map(key => key === generationKey ? candidate.generation : null); },
    });
    const submissions: EnqueueJobInput<unknown>[] = [];
    const queue = testDouble<Queue>({
      async enqueueBatch(inputs) { submissions.push(...inputs); return []; },
    });
    const target = origin + "/ja-jp/catalog";
    const serviceConfiguration = {
      allowedOrigins: [origin], staticDocumentUrls: [target, origin + "/catalog", origin + "/ja-jp/missing"],
      async publishTranslationRelease() { assert.fail("An active release must reuse its prepared archive"); },
    };
    const capabilities: Record<string, unknown> = { database, cache, queue, serviceConfiguration };
    const handler = cmsBackgroundHandlers.get(`job:${publishTranslationReleaseJob.key}`)!;
    await (await handler.create({ get: key => capabilities[key] }))(candidate, undefined);
    assert.equal(submissions.length, 1);
    const [job] = submissions;
    assert.equal(job.job.key, warmPageHtmlJob.key);
    assert.ok(job.idempotencyKey);
    const { version, ...address } = job.payload as { url: string; locale: string; version: string };
    assert.deepEqual(address, { url: target, locale: candidate.locale });
    assert.match(version, /^[0-9a-f]{64}$/);
  });

  it("queues one site publication window for injection creation, replacement, and removal", async t => {
    const { database, close } = await openDatabase();
    t.after(close);
    await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
      domains: [{ host: "injection-publication.example", canonicalPolicy: "independent" }] });
    const stored = new Map<string, string>();
    const cache: Cache = {
      async get(key) { return stored.get(key) ?? null; },
      async getMany(keys) { return keys.map(key => stored.get(key) ?? null); },
      async put(key, value) { stored.set(key, value); },
      async delete(key) { stored.delete(key); },
      async list() { return [...stored.keys()]; },
    };
    const queued: EnqueueJobInput<unknown>[] = [];
    const queue = testDouble<Queue>({
      async enqueue(job) { queued.push(job); return {} as EnqueueReceipt; },
    });
    const origin = "https://injection-publication.example";
    const ctx = saveContext(database, cache);
    const app: RequestContext["app"] = { ...ctx.app,
      platform: { mode: "production", deployment: "workers", appName: "test", environment: {} },
      configuration: { allowedOrigins: [origin], staticDocumentUrls: [origin + "/"] },
      async jobPublisher() { return queue; },
    };
    t.mock.method(Date, "now", () => 1_800_000_000_000);
    const markup = (value: string) => ({ placement: "head-end", code: `<meta name="injection-test" content="${value}">` });
    const { data: active } = await createInjection({ ...ctx, app, body: { snippets: [markup("before")], requiredConsent: [] } });
    assert.equal(queued.length, 1);
    assert.equal(queued[0]!.job.key, flushSiteHtmlPublicationJob.key);
    assert.match(await cache.get("injections") ?? "", /before/);
    const previous = await cache.get(documentGenerationKey);
    const { data: updated } = await updateInjection({ ...ctx, app, body: {
      injectionId: active.id, expectedRevision: active.revision, snippets: [markup("after")],
    } });
    assert.equal(queued.length, 2);
    assert.match(await cache.get("injections") ?? "", /after/);
    const latest = await cache.get(documentGenerationKey);
    assert.notEqual(latest, previous);
    await deleteInjection({ ...ctx, app, body: { injectionId: updated.id, expectedRevision: updated.revision } });
    assert.equal(await cache.get("injections"), "[]");
    assert.notEqual(await cache.get(documentGenerationKey), latest);
    assert.equal(queued.length, 3);
    assert.equal(new Set(queued.map(job => job.idempotencyKey)).size, 1);
  });

  it("refreshes cached host and module records after domain and module saves", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [{ host: "cached.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page", moduleProperties: [{ key: "caption", type: "text" }], entryProperties: [{ key: "title", type: "text" }] });
      await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      const stored = new Map<string, string>();
      let moduleReads = 0;
      const cache = {
        async get(key: string) {
          if (key === "modules") moduleReads++;
          return stored.get(key) ?? null;
        },
        async put(key: string, value: string) { stored.set(key, value); },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { return [...stored.keys()]; },
      };
      const pages = createPublicPageService(database, cache);
      const first = await pages.get({ host: "cached.example", path: "/" });
      assert.equal(moduleReads, 1);
      assert.equal(first.kind, "page");
      if (first.kind === "page") {
        assert.deepEqual(first.localeHosts.map((item) => item.host), ["cached.example"]);
        assert.equal(first.fields.module?.caption, undefined);
      }
      assert.equal(stored.has("host:cached.example"), true);
      assert.equal(stored.has("modules"), true);
      assert.ok([...stored.keys()].some((key) => key.startsWith("entry-page:")));
      assert.ok([...stored.keys()].some((key) => key.startsWith("seo-page:")));
      const ctx = saveContext(database, cache);
      await createDomain({ ...ctx, body: { host: "shop.example", canonicalPolicy: "independent" } });
      await saveFixedValues({ ...ctx, body: { ownerType: "siteModule", ownerId: module.id, expectedRevision: module.revision, values: { caption: "Updated" } } });
      moduleReads = 0;
      const second = await pages.get({ host: "cached.example", path: "/" });
      assert.equal(moduleReads, 1);
      assert.equal(second.kind, "page");
      if (second.kind === "page") {
        assert.deepEqual(second.localeHosts.map((item) => item.host), ["cached.example", "shop.example"]);
        assert.equal(second.fields.module?.caption, "Updated");
      }
    } finally {
      await close();
    }
  });

  it("rewrites permanent entry, slot, and page SEO caches from the database", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
        domains: [{ host: "records.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page", entryProperties: [{ key: "title", type: "text" }] });
      const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      assert.ok(entry.page);
      const stored = new Map<string, string>();
      const cache = {
        async get(key: string) { return stored.get(key) ?? null; },
        async put(key: string, value: string) { stored.set(key, value); },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { return [...stored.keys()]; },
      };
      const ctx = saveContext(database, cache);
      const firstSave = await saveFixedValues({ ...ctx, body: { ownerType: "siteModuleEntry", ownerId: entry.id, expectedRevision: entry.revision, values: { title: "First" } } });
      const pages = createPublicPageService(database, cache);
      const first = await pages.get({ host: "records.example", path: "/" });
      assert.equal(first.kind, "page");
      if (first.kind === "page") assert.equal(first.fields.entry?.title, "First");
      const pageKey = `entry-page:${entry.page.id}`;
      const entryDate = await database.prepare("select created_at from cms_entry_page where id=?").bind(entry.id).first<{ created_at: string }>();
      assert.ok(entryDate?.created_at);
      if (first.kind === "page") {
        assert.equal(first.entryCreatedAt, entryDate.created_at);
        const adapted = adaptPublicPayload(first, new URL("https://records.example/"));
        assert.equal(adapted.kind === "page" && adapted.entry.createdAt, entryDate.created_at);
      }
      const oldSnapshot = JSON.parse(stored.get(pageKey) ?? "{}");
      delete oldSnapshot.createdAt;
      stored.set(pageKey, JSON.stringify(oldSnapshot));
      const recovered = await pages.get({ host: "records.example", path: "/" });
      assert.equal(recovered.kind === "page" && recovered.entryCreatedAt, entryDate.created_at);
      assert.equal(JSON.parse(stored.get(pageKey) ?? "{}").createdAt, entryDate.created_at);
      const seoKey = `seo-page:${entry.page.id}`;
      const noindexKey = `seo-noindex:${entry.page.id}`;
      assert.match(stored.get(pageKey) ?? "", /First/);
      assert.equal(stored.get(seoKey), "null");
      assert.equal(stored.get(noindexKey), "[]");
      const translated = await pages.get({ host: "records.example", path: "/zh-cn" });
      assert.equal(translated.kind, "page");
      assert.equal(stored.get(pageLocaleFillCacheKey(entry.page.id, "zh-cn")), "null");
      await database.prepare("update cms_entry_page set field_title=? where id=?").bind(JSON.stringify("Stale"), entry.id).run();
      const stale = await pages.get({ host: "records.example", path: "/" });
      assert.equal(stale.kind, "page");
      if (stale.kind === "page") assert.equal(stale.fields.entry?.title, "First");
      const revision = firstSave.type === "json" ? (firstSave.data as { revision: number }).revision : entry.revision;
      await saveFixedValues({ ...ctx, body: { ownerType: "siteModuleEntry", ownerId: entry.id, expectedRevision: revision, values: { title: "Second" } } });
      const second = await pages.get({ host: "records.example", path: "/" });
      assert.equal(second.kind, "page");
      if (second.kind === "page") assert.equal(second.fields.entry?.title, "Second");
      assert.match(stored.get(pageKey) ?? "", /Second/);
      const storedTitle = await database.prepare("select field_title from cms_entry_page where id=?").bind(entry.id).first<{ field_title: string }>();
      assert.match(storedTitle?.field_title ?? "", /Second/);
      await database.prepare("update cms_entry_page set field_title=? where id=?").bind(storedTitle!.field_title.replace("Second", "Third"), entry.id).run();
      const cachedTitle = await pages.get({ host: "records.example", path: "/" });
      assert.equal(cachedTitle.kind, "page");
      if (cachedTitle.kind === "page") assert.equal(cachedTitle.fields.entry?.title, "Second");
      const ownerKey = `cms.field.owner.siteModuleEntry.${entry.id}`;
      await applyCmsTranslationRecord(database, {
        async clear(input: unknown) { assert.deepEqual(input, { key: ownerKey }); },
      } as never, { key: ownerKey, locale: "en", revision: 1 }, cache);
      const refreshed = await pages.get({ host: "records.example", path: "/" });
      assert.equal(refreshed.kind, "page");
      if (refreshed.kind === "page") assert.equal(refreshed.fields.entry?.title, "Third");
      const cachedBefore = JSON.parse(stored.get(pageKey) ?? "{}") as { revision?: number };
      const entryRevision = await database.prepare("select revision from cms_entry_page where id=?").bind(entry.id).first<{ revision: number }>();
      await updatePageDocument({
        ...ctx,
        app: { ...ctx.app, async cache() { return { ...cache, async list() { throw new Error("Page save must not scan cache keys"); } }; }, async translation() { return { async readSource() { return undefined; } } as never; } },
        body: {
          pageId: entry.page.id,
          entryId: entry.id,
          expectedRevision: Number(entryRevision?.revision),
          contentJson: '{"slots":{"content":[]}}',
        },
      });
      const cachedAfter = JSON.parse(stored.get(pageKey) ?? "{}") as { revision?: number };
      assert.equal(cachedAfter.revision, Number(entryRevision?.revision) + 1);
      assert.notEqual(cachedAfter.revision, cachedBefore.revision);
    } finally {
      await close();
    }
  });

  it("retries clearing the previous page key when that write fails", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page" });
      const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      assert.ok(entry.page);
      const stored = new Map<string, string>();
      const cache = {
        async get(key: string) { return stored.get(key) ?? null; },
        async put(key: string, value: string) { stored.set(key, value); },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { return [...stored.keys()]; },
      };
      await refreshEntryRecord(database, cache, entry.id);
      const entryKey = `entry:${entry.id}`;
      const current = JSON.parse(stored.get(entryKey) ?? "{}") as { pageId?: string };
      stored.set(entryKey, JSON.stringify({ ...current, pageId: "old-page" }));
      stored.set("entry-page:old-page", "stale");
      let failed = false;
      const flaky = {
        ...cache,
        async put(key: string, value: string) {
          if (!failed && key === "entry-page:old-page") {
            failed = true;
            throw new Error("cache put failed");
          }
          stored.set(key, value);
        },
      };
      await assert.rejects(() => refreshEntryRecord(database, flaky, entry.id), /cache put failed/);
      assert.equal(JSON.parse(stored.get(entryKey) ?? "{}").pageId, "old-page");
      await refreshEntryRecord(database, flaky, entry.id);
      assert.equal(stored.get("entry-page:old-page"), "null");
      assert.equal(JSON.parse(stored.get(entryKey) ?? "{}").pageId, entry.page.id);
      stored.delete(entryKey);
      stored.set(`entry-page:${entry.page.id}`, "stale");
      failed = false;
      const readCache = {
        ...cache,
        async put(key: string, value: string) {
          if (!failed && key === `entry-page:${entry.page?.id}`) {
            failed = true;
            throw new Error("cache put failed");
          }
          stored.set(key, value);
        },
      };
      await assert.rejects(() => readEntryRecord(database, readCache, entry.id), /cache put failed/);
      assert.equal(stored.has(entryKey), false);
      const loaded = await readEntryRecord(database, readCache, entry.id);
      assert.equal(loaded?.pageId, entry.page.id);
      assert.equal((stored.get(`entry-page:${entry.page.id}`) ?? "").includes(entry.page.id), true);
    } finally {
      await close();
    }
  });

  it("rewrites the permanent cache when a committed save is retried with the old revision", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh-cn"],
        defaultCurrency: "usd",
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page", entryProperties: [{ key: "title", type: "text" }] });
      const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      assert.ok(entry.page);
      const stored = new Map<string, string>();
      const cache = {
        async get(key: string) { return stored.get(key) ?? null; },
        async put(key: string, value: string) { stored.set(key, value); },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { return [...stored.keys()]; },
      };
      const ctx = saveContext(database, cache);
      await saveFixedValues({ ...ctx, body: { ownerType: "siteModuleEntry", ownerId: entry.id, expectedRevision: entry.revision, values: { title: "Kept" } } });
      stored.set(`entry:${entry.id}`, "stale-entry");
      await assert.rejects(
        () => saveFixedValues({ ...ctx, body: { ownerType: "siteModuleEntry", ownerId: entry.id, expectedRevision: entry.revision, values: { title: "Ignored" } } }),
        /CMS entry revision conflict/,
      );
      assert.equal(stored.get(`entry:${entry.id}`)?.includes("Kept"), true);
      assert.equal(stored.get(`entry:${entry.id}`)?.includes("stale-entry"), false);
      const slotKey = `page-locale:${entry.page.id}:zh-cn`;
      stored.set(slotKey, "stale-slot");
      await assert.rejects(
        () => deletePageLocale({ ...ctx, body: { pageId: entry.page?.id, locale: "zh-cn", expectedRevision: 1 } }),
        /Page locale not found/,
      );
      assert.equal(stored.get(slotKey), "null");
    } finally {
      await close();
    }
  });

  it("keeps parent page content on the permanent page key until that content is saved", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd", domains: [{ host: "parent.example", canonicalPolicy: "independent" }] });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", parentKey: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page" });
      const entries = createCmsEntryService(database);
      const parent = await entries.create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      const child = await entries.create(module.id, { page: { routeKey: "/guide", templateKey: "home" } });
      assert.ok(parent.page && child.page);
      const source = JSON.stringify({ slots: { main: [{ id: "p", key: "heading", messages: { title: "Parent" } }] } });
      await database.prepare("update cms_pages set content_json=? where id=?").bind(source, parent.page.id).run();
      const linked = await entries.update(child.id, { expectedRevision: child.revision, parentEntryId: parent.id });
      const watched = countMatchingQueries(database, (sql) => sql.includes("content_json from cms_pages where id=?"));
      const stored = new Map<string, string>();
      const cache = {
        async get(key: string) { return stored.get(key) ?? null; },
        async put(key: string, value: string) { stored.set(key, value); },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { return [...stored.keys()]; },
      };
      const pages = createPublicPageService(watched.database, cache);
      const parentPage = await pages.get({ host: "parent.example", path: "/" });
      assert.equal(parentPage.kind, "page");
      const key = pageCacheKey(parent.page.id);
      assert.equal(stored.get(key)?.includes("Parent"), true);
      assert.equal(watched.count(), 0);
      const first = await pages.get({ host: "parent.example", path: "/guide" });
      const second = await pages.get({ host: "parent.example", path: "/guide" });
      assert.equal(watched.count(), 0);
      assert.equal(first.kind, "page");
      assert.equal(second.kind, "page");
      if (first.kind === "page") {
        assert.equal(first.parent && typeof first.parent === "object" && "entryId" in first.parent && first.parent.entryId, parent.id);
        assert.equal(first.parent && typeof first.parent === "object" && "routePath" in first.parent && first.parent.routePath, "/");
        assert.equal(first.parent && typeof first.parent === "object" && !Array.isArray(first.parent) && "page" in first.parent, false);
      }
      if (second.kind === "page") {
        assert.equal(second.parent && typeof second.parent === "object" && !Array.isArray(second.parent) && "page" in second.parent, false);
      }
      await database.prepare("update cms_pages set content_json=? where id=?").bind(JSON.stringify({ slots: { main: [{ id: "p", key: "heading", messages: { title: "Direct" } }] } }), parent.page.id).run();
      const entryContext = saveContext(database, cache);
      await updateEntry({
        ...entryContext,
        app: { ...entryContext.app, async translation() { return testDouble<Translation>({}); } },
        body: { entryId: linked.id, expectedRevision: linked.revision, sortOrder: 2 },
      });
      assert.equal(stored.get(key)?.includes("Parent"), true);
      const stale = await pages.get({ host: "parent.example", path: "/guide" });
      assert.equal(watched.count(), 0);
      if (stale.kind === "page") assert.equal(stale.parent && typeof stale.parent === "object" && !Array.isArray(stale.parent) && "page" in stale.parent, false);
      const revision = await database.prepare("select revision from cms_entry_page where id=?").bind(parent.id).first<{ revision: number }>();
      await updatePageDocument({
        ...entryContext,
        app: { ...entryContext.app, async translation() { return testDouble<Translation>({}); } },
        body: {
          pageId: parent.page.id,
          entryId: parent.id,
          expectedRevision: Number(revision?.revision),
          contentJson: JSON.stringify({ slots: { main: [{ id: "p", key: "heading", messages: { title: "Fresh" } }] } }),
        },
      });
      assert.equal(stored.get(key)?.includes("Fresh"), true);
      const saved = await pages.get({ host: "parent.example", path: "/guide" });
      assert.equal(watched.count(), 0);
      if (saved.kind === "page") assert.equal(saved.parent && typeof saved.parent === "object" && !Array.isArray(saved.parent) && "page" in saved.parent, false);
      const parentGenerationKey = pageDocumentPathGenerationKey("parent.example", "/")!;
      const previouslyPublishedGeneration = stored.get(parentGenerationKey);
      stored.set(key, "stale-page");
      await assert.rejects(
        () => updatePageDocument({
          ...entryContext,
          app: { ...entryContext.app, async translation() { return testDouble<Translation>({}); } },
          body: { pageId: parent.page?.id, entryId: parent.id, expectedRevision: 1, contentJson: "{\"slots\":{}}" },
        }),
        /CMS page revision conflict/,
      );
      assert.equal(stored.get(key)?.includes("Fresh"), true);
      assert.equal(stored.get(key)?.includes("stale-page"), false);
      assert.notEqual(stored.get(parentGenerationKey), previouslyPublishedGeneration);
    } finally {
      await close();
    }
  });

  it("withdraws overridden static pages and republishes only the addresses exposed again", async t => {
    const { database, close } = await openDatabase();
    try {
      const host = "static-overrides.example";
      const otherHost = "static-overrides-secondary.example";
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"],
        defaultCurrency: "usd", domains: [host, otherHost].map(host => ({ host, canonicalPolicy: "independent" })) });
      const now = new Date().toISOString(), themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)")
        .bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
        .bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page" });
      for (const routeKey of ["/first", "/second"]) {
        await createCmsEntryService(database).create(module.id, { page: { routeKey, templateKey: "home" } });
      }
      const origin = `https://${host}`;
      const otherOrigin = `https://${otherHost}`;
      const staticDocumentUrls = [origin + "/first", origin + "/second", otherOrigin + "/first"];
      const stored = new Map<string, string>();
      const cache: Cache = { get: async key => stored.get(key) ?? null,
        getMany: async keys => keys.map(key => stored.get(key) ?? null), put: async (key, value) => { stored.set(key, value); },
        delete: async key => { stored.delete(key); }, list: async () => [...stored.keys()] };
      const context = saveContext(database, cache);
      const retired: string[] = [];
      const queued: EnqueueJobInput<unknown>[] = [];
      let retirementUnavailable = false;
      const app = { ...context.app, platform: { ...context.app.platform, mode: "production" as const }, configuration: {
        staticDocumentUrls, allowedOrigins: [origin, otherOrigin],
        async retireObsoleteStaticDocument(url: URL, obsolete: () => Promise<boolean>) {
          if (!await obsolete()) return;
          if (retirementUnavailable) throw new Error("Static store unavailable");
          retired.push(url.href);
        },
      }, async jobPublisher() { return testDouble<Queue>({ enqueueBatch: undefined, async enqueue(job) { queued.push(job); return {} as EnqueueReceipt; } }); } };
      const pages = createPublicPageService(database, cache);
      const redirect = (await createRedirect({ ...context, app, body: { host, fromPath: "/first", toPath: "/destination" } })).data as { id: string; revision: number };
      assert.deepEqual(retired, [origin + "/first"]);
      assert.equal((await pages.get({ host, path: "/first" })).kind, "redirect");
      assert.equal((await pages.get({ host: otherHost, path: "/first" })).kind, "page");
      assert.deepEqual(queued, []);
      assert.ok(await cache.get(pageDocumentPathGenerationKey(host, "/first")!));
      assert.equal(await cache.get(pageDocumentPathGenerationKey(otherHost, "/first")!), null);

      const moved = (await updateRedirect({ ...context, app, body: { redirectId: redirect.id, expectedRevision: redirect.revision,
        fromPath: "/second" } })).data as { revision: number };
      assert.deepEqual(retired, [origin + "/first", origin + "/second"]);
      await deleteRedirect({ ...context, app, body: { redirectId: redirect.id, expectedRevision: moved.revision } });
      assert.deepEqual(queued.map(job => [job.job.key, job.payload]), ["/first", "/second"].map(path =>
        [flushPageHtmlPublicationJob.key, { url: origin + path, locale: "en" }]));
      const domainId = site.domains.find(domain => domain.host === otherHost)!.id;
      const file = (await createSiteFile({ ...context, app, body: { domainId, path: "/first", content: { type: "text", text: "override" },
        contentType: "text/plain" } })).data as { id: string; revision: number };
      assert.equal(retired.at(-1), otherOrigin + "/first");
      assert.equal((await pages.get({ host: otherHost, path: "/first" })).kind, "file");
      await deleteSiteFile({ ...context, app, body: { siteFileId: file.id, expectedRevision: file.revision } });
      assert.deepEqual(queued.at(-1)?.payload, { url: otherOrigin + "/first", locale: "en" });

      const workPrefix = "cms.site.static-override-work.";
      const pending = () => readConfigPrefixPage(database, workPrefix, 10);
      const recover = () => reconcileStaticOverrideWork(database, cache, work =>
        applyStaticOverrideWork(database, cache, app.configuration, () => app.jobPublisher(), work));
      assert.deepEqual(await pending(), []);
      retirementUnavailable = true;
      const deferred = (await createRedirect({ ...context, app, body: { host, fromPath: "/first", toPath: "/retry" } })).data as { id: string; revision: number };
      assert.ok(deferred.id);
      assert.equal((await pending()).length, 1);
      await assert.rejects(recover, /Static route publication is pending/);
      assert.equal((await pending()).length, 1);
      retirementUnavailable = false;
      await recover();
      assert.equal(retired.at(-1), origin + "/first");
      assert.deepEqual(await pending(), []);
      await deleteRedirect({ ...context, app, body: { redirectId: deferred.id, expectedRevision: deferred.revision } });

      retirementUnavailable = true;
      const superseded = (await createRedirect({ ...context, app, body: { host, fromPath: "/first", toPath: "/old" } })).data as { id: string; revision: number };
      await deleteRedirect({ ...context, app, body: { redirectId: superseded.id, expectedRevision: superseded.revision } });
      assert.equal((await pending()).length, 1);
      const retireCount = retired.length;
      await recover();
      assert.equal(retired.length, retireCount);
      assert.deepEqual(queued.at(-1)?.payload, { url: origin + "/first", locale: "en" });
      assert.deepEqual(await pending(), []);

      const failedBatch = { ...database, batch: (statements: Parameters<typeof database.batch>[0]) => database.batch([...statements,
        database.prepare("update config_records set visibility='stale' where key like ? and deleted_at is null").bind(workPrefix + "%")]) };
      await assert.rejects(() => createCmsRedirectService(failedBatch, new Set(["/first"])).create(site.id,
        { host, fromPath: "/first", toPath: "/rollback" }));
      assert.equal(await createCmsRedirectService(database).resolve(site.id, "/first", host), undefined);
      assert.deepEqual(await pending(), []);

      retirementUnavailable = false;
      const automatic = { ...app.configuration, staticDocumentUrls: [], staticDocumentOrigins: [origin] };
      await cmsConfigFrom(database).set("cms.site.static-origin-routes", { value: [origin + "/first", origin + "/second"] });
      assert.deepEqual(await readStaticOriginRoutes(database, automatic), [origin + "/first", origin + "/second"]);
      assert.deepEqual(await reconcileStaticOriginRoutes(database, cache, automatic), {
        addresses: [origin + "/first", origin + "/second"], changed: true, inventoryVersion: 2,
      });
      await createCmsRedirectService(database).create(site.id, { host, fromPath: "/first", toPath: "/destination" });
      await createCmsEntryService(database).create(module.id, { page: { routeKey: "/third", templateKey: "home" } });
      queued.length = 0;
      const capabilities: Record<string, unknown> = { database, cache, queue: await app.jobPublisher(), serviceConfiguration: automatic };
      await (await cmsBackgroundHandlers.get("job:" + flushSiteHtmlPublicationJob.key)!.create({ get: key => capabilities[key] }))({}, undefined);
      assert.deepEqual(await readStaticOriginRoutes(database, automatic), [origin + "/second", origin + "/third"]);
      assert.equal(retired.at(-1), origin + "/first");
      assert.deepEqual(queued.map(job => (job.payload as { url: string }).url), [origin + "/second", origin + "/third"]);
      assert.equal((await reconcileStaticOriginRoutes(database, cache, automatic)).changed, false);

      const scans = countMatchingQueries(database, sql => /page\.route_path as route_path/i.test(sql));
      const mirrored: number[] = [];
      const observedAutomatic = { ...automatic, async publishStaticOriginInventory(version: number) { mirrored.push(version); } };
      await reconcileStaticOriginRoutes(scans.database, cache, observedAutomatic);
      assert.equal(scans.count(), 0);
      await invalidatePublicFiles(database);
      assert.equal((await reconcileStaticOriginRoutes(scans.database, cache, observedAutomatic)).changed, false);
      assert.equal(scans.count(), 1);
      assert.equal(mirrored[0], mirrored[1]);

      await createCmsSiteFileService(database).create(site.id, { path: "/third", content: { type: "text", text: "override" }, contentType: "text/plain" });
      assert.deepEqual((await reconcileStaticOriginRoutes(scans.database, cache, observedAutomatic)).addresses, [origin + "/second"]);
      assert.equal(scans.count(), 2);
      assert.ok(mirrored[2]! > mirrored[1]!);

      const nowForAudit = Date.now();
      t.mock.method(Date, "now", () => nowForAudit + 300_001);
      await database.prepare("update cms_pages set route_path='/moved-by-maintenance' where route_path='/second'").run();
      assert.deepEqual((await reconcileStaticOriginRoutes(scans.database, cache, observedAutomatic)).addresses, [origin + "/moved-by-maintenance"]);
      assert.equal(scans.count(), 3);
    } finally {
      await close();
    }
  });

  it("reuses versioned reference paths and observes entry moves and removal", async () => {
    const { database, close } = await openDatabase();
    try {
      const host = "links.example";
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
        domains: [{ host, canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString(), themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)")
        .bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
        .bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page" });
      const entries = createCmsEntryService(database);
      const home = await entries.create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      const linked = await entries.create(module.id, { page: { routeKey: "/before", templateKey: "home" } });
      assert.ok(home.page && linked.page);
      const stablePaths = Array.from({ length: 12 }, (_, index) => `/stable-${index}`);
      for (const routeKey of stablePaths) await entries.create(module.id, { page: { routeKey, templateKey: "home" } });
      const stableUrls = stablePaths.map(path => `https://${host}${path}`);
      await createCmsRedirectService(database).create(site.id, { fromPath: stablePaths[0]!, toPath: "/" });
      await createCmsSiteFileService(database).create(site.id, {
        path: stablePaths[1]!, content: { type: "text", text: "Override" }, contentType: "text/plain",
      });
      await database.prepare("update cms_pages set content_json=? where id=?")
        .bind(JSON.stringify({ related: { reference: "module.page", id: linked.id } }), home.page.id).run();
      const values = new Map([[documentGenerationKey, "original"]]);
      let retirementCacheScans = 0;
      const cache = {
        getManyBatchSize: 256,
        getVersionedSnapshot: async () => undefined,
        get: async (key: string) => values.get(key) ?? null,
        getMany: async (keys: readonly string[]) => keys.map(key => values.get(key) ?? null),
        put: async (key: string, value: string) => { values.set(key, value); },
        putMany: async (entries: readonly (readonly [string, string])[]) => {
          for (const [key, value] of entries) values.set(key, value);
        },
        delete: async (key: string) => { values.delete(key); },
        list: async () => { retirementCacheScans++; return [...values.keys()]; },
      };
      const watched = countMatchingQueries(database, sql => /select id,route_path from "?cms_pages"? where id in/i.test(sql));
      const pages = createPublicPageService(watched.database, cache, undefined, { snapshots: true });
      const clearSnapshots = () => {
        for (const key of values.keys()) if (key.startsWith("public-page-snapshot:v1:")) values.delete(key);
      };
      const path = async () => {
        const page = await pages.get({ host, path: "/" });
        assert.equal(page.kind, "page");
        return (page.refs.module?.page?.find(value => !!value && typeof value === "object" && "id" in value && value.id === linked.id) as { path?: string } | undefined)?.path;
      };
      assert.equal(await path(), "/before");
      assert.equal(watched.count(), 0);
      clearSnapshots();
      assert.equal(await path(), "/before");
      assert.equal(watched.count(), 0);
      const referenceCacheKey = `ref-page-path:${linked.page.id}`;
      const oldReference = await cache.get(referenceCacheKey);
      assert.ok(oldReference);
      const hint = [...values].find(([key]) => key.startsWith("public-page-snapshot:refs:"));
      assert.ok(hint?.[1].includes(referenceCacheKey));
      const context = saveContext(database, cache);
      const staticUrls = [`https://${host}/before`, `https://${host}/after`];
      const published = new Set(staticUrls);
      const checkedRoutes: string[] = [];
      let storageUnavailable = false;
      let queueUnavailable = false;
      const queued: EnqueueJobInput<unknown>[] = [];
      const queue = testDouble<Queue>({
        async enqueue(job) {
          if (queueUnavailable) throw new Error("Publication queue unavailable");
          queued.push(job);
          return {} as EnqueueReceipt;
        },
      });
      const configuration = { allowedOrigins: [`https://${host}`], staticDocumentUrls: [...staticUrls, ...stableUrls],
        async retireObsoleteStaticDocument(url: URL, obsolete: () => Promise<boolean>) {
          checkedRoutes.push(url.href);
          if (!published.has(url.href) || !await obsolete()) return;
          if (storageUnavailable) throw new Error("Static storage unavailable");
          published.delete(url.href);
        },
      };
      const ctx = { ...context, app: { ...context.app, configuration,
        platform: { mode: "production" as const, deployment: "workers" as const, appName: "test", environment: {} },
        async jobPublisher() { return queue; },
        async translation() { return testDouble<Translation>({ async clear() {} }); } } };
      const planner = countMatchingQueries(database, sql => /^select\b/i.test(sql));
      await retireObsoleteStaticPageRoutes(planner.database, cache, {
        ...configuration, staticDocumentUrls: stableUrls.slice(2),
      });
      assert.deepEqual(checkedRoutes, []);
      assert.ok(planner.count() < stableUrls.length - 2);
      const oldFileVersion = await publicFilesVersion(database);
      await updateEntry({ ...ctx, body: { entryId: linked.id, expectedRevision: linked.revision, page: { routeKey: "/after", templateKey: "home" } } });
      assert.deepEqual([...published], [`https://${host}/after`]);
      assert.deepEqual(checkedRoutes, [staticUrls[0], ...stableUrls.slice(0, 2)]);
      assert.equal(retirementCacheScans, 0);
      assert.notEqual(values.get(documentGenerationKey), "original");
      assert.notEqual(await publicFilesVersion(database), oldFileVersion);
      assert.equal(queued.length, 1);
      assert.equal(queued[0]?.job.key, flushSiteHtmlPublicationJob.key);
      assert.deepEqual(queued[0]?.payload, {});
      assert.ok(await cache.get(pageDocumentPathGenerationKey(host, "/before")!));
      assert.equal(await path(), "/after");
      assert.equal(watched.count(), 1);
      await cache.put(referenceCacheKey, oldReference);
      clearSnapshots();
      assert.equal(await path(), "/after");
      assert.equal(watched.count(), 2);
      storageUnavailable = true;
      await deleteEntry({ ...ctx, body: { entryId: linked.id, expectedRevision: linked.revision + 1 } });
      assert.equal(await path(), undefined);
      assert.deepEqual([...published], [`https://${host}/after`]);
      storageUnavailable = false;
      const handler = cmsBackgroundHandlers.get("schedule:cms.entry-lists.reconcile");
      assert.ok(handler);
      const capabilities: Record<string, unknown> = { database, cache, queue, serviceConfiguration: configuration };
      const reconcile = await handler.create({ get: key => capabilities[key] });
      queueUnavailable = true;
      await assert.rejects(reconcile(undefined, undefined), /Publication queue unavailable/);
      assert.deepEqual([...published], []);
      assert.equal(queued.length, 1);
      queueUnavailable = false;
      await reconcile(undefined, undefined);
      assert.equal(queued.length, 2);
      assert.equal(queued[1]?.job.key, flushSiteHtmlPublicationJob.key);
      await reconcile(undefined, undefined);
      assert.equal(queued.length, 2);
    } finally {
      await close();
    }
  });

  it("keeps warming later pages while translation generations change", async () => {
    const { database, close } = await openDatabase();
    try {
      const host = "snapshot-rotation.example";
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en", supportedLocales: ["en", "ja-jp"], defaultCurrency: "usd",
        domains: [{ host, canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString(), themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)")
        .bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
        .bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page" });
      const entries = createCmsEntryService(database);
      for (const path of ["/", ...Array.from({ length: 14 }, (_, index) => `/page-${index}`)]) {
        await entries.create(module.id, { page: { routeKey: path, templateKey: "home" } });
      }
      const values = new Map<string, string>();
      const paths = new Map((await publicPageWarmTargets(database, host, {})).map(({ url }) => {
        const { pathname } = new URL(url);
        return [pageDocumentPathGenerationKey(host, pathname)!, pathname] as const;
      }));
      assert.equal(paths.size, 30);
      const visits = new Set<string>();
      const cache = {
        get: async (key: string) => values.get(key) ?? null,
        async getMany(keys: readonly string[]) {
          for (const key of keys) {
            const path = paths.get(key);
            if (path) visits.add(path);
          }
          return keys.map(key => values.get(key) ?? null);
        },
        put: async (key: string, value: string) => { values.set(key, value); },
        delete: async (key: string) => { values.delete(key); },
        list: async () => [...values.keys()],
      };
      const translation = testDouble<Translation>({
        async hasRecordsWithPrefix() { return true; },
        async getManyWithSource(keys, locale) {
          return keys.map(key => ({
            source: { key, groupKey: key, sourceLocale: "en", version: 1, source: {}, checksum: "", updatedAt: now },
            record: { key, locale, revision: 1, sourceVersion: 1, sourceChecksum: null, origin: null, value: {}, createdAt: now, updatedAt: now },
          }));
        },
      });
      const tick = async (generation?: string) => {
        if (generation) await cache.put(translationLocaleGenerationKey("ja-jp"), generation);
        visits.clear();
        await warmPublishedPageSnapshots(database, cache, translation);
        assert.ok(visits.size <= 12);
        return [...visits];
      };
      const first = await tick("first");
      assert.equal(first.length, 12);
      assert.ok(first.includes("/") && first.includes("/ja-jp"));
      const second = await tick("second");
      assert.equal(second[0], "/ja-jp");
      assert.ok(!second.includes("/"));
      const third = await tick("third");
      assert.equal(new Set([...first, ...second, ...third]).size, paths.size);
      const stable = new Set([...third, ...await tick(), ...await tick()]);
      assert.equal(stable.size, paths.size);
      assert.deepEqual(await tick(), []);
      assert.equal((await tick("fourth"))[0], "/ja-jp");

      await cache.put(documentGenerationKey, "global-seo-change");
      visits.clear();
      const htmlRequests: string[] = [];
      const queueHomepage = async ({ url }: { url: string }) => {
        const { pathname } = new URL(url);
        htmlRequests.push(pathname);
        if (pathname === "/ja-jp") throw new Error("Queue temporarily unavailable");
      };
      await assert.rejects(warmPublishedPageSnapshots(database, cache, translation, undefined, queueHomepage), /Published page HTML warm-up/);
      assert.deepEqual(htmlRequests, ["/", "/ja-jp"]);
      assert.ok([...visits].some(path => path !== "/" && path !== "/ja-jp"));
      assert.ok(visits.size <= 12);

      const retryRequests: string[] = [];
      await warmPublishedPageSnapshots(database, cache, translation, undefined, async ({ url }) => {
        retryRequests.push(new URL(url).pathname);
      });
      assert.deepEqual(retryRequests, ["/ja-jp"]);

      const jobs: EnqueueJobInput<unknown>[] = [];
      const queue = testDouble<Queue>({ enqueueBatch: undefined, async enqueue(input) { jobs.push(input); return {} as EnqueueReceipt; } });
      const staticPage = `https://${host}/ja-jp/page-13`;
      const capabilities = { database, cache, queue, serviceConfiguration: { allowedOrigins: [`https://${host}`], staticDocumentUrls: [staticPage] } };
      const run = await cmsBackgroundHandlers.get(`job:${warmTranslatedHomepagesJob.key}`)!
        .create({ get: (name: keyof typeof capabilities) => capabilities[name] } as never);
      await notifyTranslationRecordsChanged(database, cache, [{ key: "admin-ui.test", locale: "en", revision: 1 }], queue);
      assert.equal(jobs.length, 0);
      await notifyTranslationRecordsChanged(database, cache, ["cms.layout.test", "cms.template.test"].map(key => ({ key, locale: "ja-jp", revision: 1 })), queue);
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0]?.job, warmTranslatedHomepagesJob);
      const publication = jobs.shift()!.payload;
      assert.deepEqual(publication, { generation: values.get(translationLocaleGenerationKey("ja-jp")), locales: ["ja-jp"] });
      await run(publication, undefined);
      assert.equal(jobs.length, 2);
      assert.ok(jobs.every(job => job.job === warmPageHtmlJob));
      assert.deepEqual(jobs.splice(0).map(job => (job.payload as { url: string }).url).sort(), [`https://${host}/ja-jp`, staticPage]);
      await cache.put(translationLocaleGenerationKey("ja-jp"), "superseded");
      await run(publication, undefined);
      assert.equal(jobs.length, 0);
      await cache.put(translationLocaleGenerationKey("ja-jp"), "deferred-cutover");
      const staticAttempts: string[] = [];
      await assert.rejects(warmPublishedPageSnapshots(database, cache, translation, undefined, async ({ url }) => {
        staticAttempts.push(url);
        if (url === staticPage) throw new Error("Queue temporarily unavailable");
      }, [staticPage]), /Published page HTML warm-up/);
      assert.ok(staticAttempts.includes(staticPage));
      assert.ok(staticAttempts.every(url => [staticPage, `https://${host}/`, `https://${host}/ja-jp`].includes(url)));
      const recoveredStatic: string[] = [];
      await warmPublishedPageSnapshots(database, cache, translation, undefined, async ({ url }) => { recoveredStatic.push(url); }, [staticPage]);
      assert.equal(recoveredStatic.filter(url => url === staticPage).length, 1);
      await notifyTranslationRecordsChanged(database, cache, [
        { key: "cms.field.owner.siteModuleEntry.test", locale: "ja-jp", revision: 1 },
        { key: "cms.layout.test", locale: "ja-jp", revision: 2 },
        { key: "cms.layout.test", locale: "en", revision: 1 },
      ], queue);
      assert.notEqual(values.get(translationLocaleGenerationKey("ja-jp")), "superseded");
      assert.deepEqual(jobs.map(job => job.payload), [{ generation: values.get(translationLocaleGenerationKey("en")), locales: ["en"] }]);
    } finally {
      await close();
    }
  });

  it("only reuses the routing layout under the same page snapshot generation", async () => {
    const { database, close } = await openDatabase();
    try {
      const host = "layout.example";
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
        domains: [{ host, canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString(), themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)")
        .bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
        .bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page" });
      await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      const key = themeLayoutCacheKey(site.id, themeId);
      const initialLayout = { slots: { initial: true } };
      const updatedLayout = { slots: { updated: true } };

      for (const publishDuringRouting of [false, true]) {
        const values = new Map([
          [key, JSON.stringify({ id: themeId, content: initialLayout })],
          [documentGenerationKey, "initial"],
        ]);
        let layoutReads = 0;
        const cache = {
          get: async (name: string) => values.get(name) ?? null,
          async getMany(keys: readonly string[]) {
            const found = keys.map(name => values.get(name) ?? null);
            if (keys.includes(key)) layoutReads++;
            if (publishDuringRouting && keys.length === 2 && keys[0] === key && keys[1] === documentGenerationKey) {
              values.set(key, JSON.stringify({ id: themeId, content: updatedLayout }));
              values.set(documentGenerationKey, "updated");
            }
            return found;
          },
          put: async (name: string, value: string) => { values.set(name, value); },
          delete: async (name: string) => { values.delete(name); },
          list: async () => [...values.keys()],
        };
        const page = await createPublicPageService(database, cache, undefined, { snapshots: true }).get({ host, path: "/" });
        assert.equal(page.kind, "page");
        if (page.kind !== "page") return;
        assert.deepEqual(page.layout, publishDuringRouting ? updatedLayout : initialLayout);
        assert.equal(layoutReads, publishDuringRouting ? 2 : 1);
      }
    } finally {
      await close();
    }
  });

  it("reuses the assembled page until a publication change and reads generated files after cache loss", async () => {
    const { database, close } = await openDatabase();
    try {
      const host = "publication.example";
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en", supportedLocales: ["en", "ja-jp"], defaultCurrency: "usd",
        domains: [{ host, canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString(), themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)")
        .bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)")
        .bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page" });
      const created = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      assert.ok(created.page);
      const cacheValues = new Map<string, string>(), fileValues = new Map<string, string>();
      const fileReads: string[] = [];
      let beforeFileRead: (() => Promise<void>) | undefined;
      const cache = {
        get: async (key: string) => cacheValues.get(key) ?? null,
        getMany: async (keys: readonly string[]) => keys.map(key => cacheValues.get(key) ?? null),
        put: async (key: string, value: string) => { cacheValues.set(key, value); },
        delete: async (key: string) => { cacheValues.delete(key); },
        list: async () => [...cacheValues.keys()],
      };
      const storage = {
        async get(key: string) {
          fileReads.push(key);
          await beforeFileRead?.();
          const value = fileValues.get(key);
          return value === undefined ? null : { key, body: new Response(value).body };
        },
        async put(key: string, value: BodyInit | null) {
          fileValues.set(key, await new Response(value).text());
          return {};
        },
      };
      const routes = countMatchingQueries(database, sql => /from "?cms_pages"?/i.test(sql) && /route_path/.test(sql));
      const scans = countMatchingQueries(database, sql => sql.includes("seo_locale.locale as noindex_locale"));
      const pages = createPublicPageService(routes.database, cache, undefined, { snapshots: true });
      const input = { host, path: "/" };
      const original = await pages.get(input);
      assert.equal(original.kind, "page");
      const firstCount = routes.count();
      assert.ok(firstCount);
      let databaseOpens = 0;
      const cacheOnly = createPublicPageService(async () => {
        databaseOpens++;
        throw new Error("Database unavailable");
      }, cache, undefined, { snapshots: true });
      const warm = await cacheOnly.get(input, { country: "US" });
      assert.equal(warm.kind, "page");
      assert.deepEqual(await cacheOnly.get({ ...input, search: "?utm_source=partner&gclid=example" }, { country: "US" }), warm);
      assert.equal(routes.count(), firstCount);
      assert.equal(databaseOpens, 0);
      const address = { host, path: "/", locale: "en", themeId };
      const versions = await cache.getMany(pageSnapshotVersionKeys(host, address.path, address.locale)!);
      const webDigest = async (value: unknown) => Buffer.from(await crypto.subtle.digest(
        "SHA-256", new TextEncoder().encode(JSON.stringify(value)),
      )).toString("hex");
      const expectedPrefix = `public-page-snapshot:v2:${await webDigest(address)}:`;
      const legacyKey = `public-page-snapshot:v1:${await webDigest([address, versions])}`;
      const snapshotReads: string[] = [];
      const batchedCache = {
        ...cache,
        async get(key: string) {
          if (key.startsWith("public-page-snapshot:")) snapshotReads.push(key);
          return cache.get(key);
        },
        async getVersionedSnapshot(keys: readonly string[], versionOffset: number, prefix: string) {
          assert.equal(prefix, expectedPrefix);
          const values = await cache.getMany(keys);
          const key = prefix + values.slice(versionOffset).map(value => value === null ? "-" : "v" + value).join(":");
          return { values, snapshot: { key, value: await cache.get(key) } };
        },
        async putIfAbsent(key: string, value: string) {
          if (cacheValues.has(key)) return false;
          await cache.put(key, value);
          return true;
        },
      };
      const batchedPage = createPublicPageService(async () => { throw new Error("Batch database unavailable"); }, batchedCache, undefined, { snapshots: true });
      assert.deepEqual(await batchedPage.get(input), original);
      assert.deepEqual(snapshotReads, [legacyKey]);
      snapshotReads.length = 0;
      assert.deepEqual(await batchedPage.get(input), original);
      assert.deepEqual(snapshotReads, []);
      await assert.rejects(batchedPage.get({ ...input, search: "?utm_source=partner&page=2" }), /Batch database unavailable/);
      const manualClear = saveContext(database, cache);
      await clearPageWarmCache({ ...manualClear, body: { pageId: created.page.id } });
      await clearWarmCache(manualClear);
      assert.deepEqual(await cacheOnly.get(input), original);
      assert.equal(databaseOpens, 0);

      await warmPageSnapshotTargets(database, cache, async () => undefined, [{ url: `https://${host}/` }], undefined, undefined, true);
      const archiveKey = `${pageSnapshotArchivePrefix}v2:${await webDigest([address, versions])}`;
      const rawArchive = cacheValues.get(archiveKey);
      assert.ok(rawArchive);
      const archiveReads: string[] = [];
      const archiveCache = {
        ...cache,
        async get(key: string) {
          if (key.startsWith(pageSnapshotArchivePrefix)) archiveReads.push(key);
          return cache.get(key);
        },
      };
      const archived = createPublicPageService(async () => { throw new Error("Archive database unavailable"); }, archiveCache, undefined,
        { snapshots: true, homepageSnapshots: "read" });
      assert.deepEqual(await archived.get(input), original);
      assert.deepEqual(archiveReads, []);
      await cache.delete(legacyKey);
      assert.deepEqual(await archived.get(input), original);
      assert.deepEqual(archiveReads, [archiveKey]);
      assert.ok(await cache.get(legacyKey));

      await cache.delete(legacyKey);
      await cache.delete(archiveKey);
      await assert.rejects(archived.get(input), /Archive database unavailable/);

      await cache.put(archiveKey, rawArchive);
      await cache.put(documentGenerationKey, "changed-after-archive");
      await assert.rejects(archived.get(input), /Archive database unavailable/);
      await assert.rejects(archived.get({ ...input, search: "?utm_source=partner" }), /Archive database unavailable/);
      assert.notEqual(archiveReads.at(-1), archiveKey);
      assert.equal(await cache.get(archiveKey), rawArchive);
      if (versions[0] === null) await cache.delete(documentGenerationKey);
      else await cache.put(documentGenerationKey, versions[0]!);
      const storedArchive = JSON.parse(rawArchive);
      await cache.put(archiveKey, JSON.stringify({ ...storedArchive, version: "old-archive" }));
      await assert.rejects(archived.get(input), /Archive database unavailable/);
      await cache.put(archiveKey, JSON.stringify({ ...storedArchive, expiresAt: Date.now() - 1 }));
      await assert.rejects(archived.get(input), /Archive database unavailable/);
      await cache.delete(archiveKey);
      assert.deepEqual(fileReads, []);

      for (const key of cacheValues.keys()) if (key.startsWith("public-page-snapshot:v1:")) cacheValues.delete(key);
      const watchedLease = Promise.withResolvers<void>();
      const beginLoad = Promise.withResolvers<void>();
      const continueLoad = Promise.withResolvers<void>();
      const leases = new Map<string, () => void>();
      const replicaCache = () => ({
        ...cache,
        async putIfAbsent(key: string, value: string) {
          if (cacheValues.has(key)) return false;
          cacheValues.set(key, value);
          return true;
        },
        async acquireLease(key: string) {
          if (cacheValues.has(key)) return null;
          cacheValues.set(key, "held");
          return async () => {
            cacheValues.delete(key);
            leases.get(key)?.();
          };
        },
        watchLeaseRelease(key: string, notify: () => void) {
          leases.set(key, notify);
          watchedLease.resolve();
          return { ready: () => true, close() { leases.delete(key); } };
        },
      });
      const leader = createPublicPageService(async () => {
        beginLoad.resolve();
        await continueLoad.promise;
        return routes.database;
      }, replicaCache(), undefined, { snapshots: true });
      const follower = createPublicPageService(async () => {
        throw new Error("Follower should reuse the published snapshot");
      }, replicaCache(), undefined, { snapshots: true });
      const leaderRead = leader.get(input);
      await beginLoad.promise;
      const followerRead = follower.get(input);
      await watchedLease.promise;
      continueLoad.resolve();
      assert.deepEqual(await leaderRead, original);
      const followerPage = await followerRead;
      assert.deepEqual(followerPage, original);
      assert.equal(leases.size, 0);

      const catalogRead = Promise.withResolvers<void>();
      const reuseCatalog = Promise.withResolvers<void>();
      await cache.delete(redirectCatalogKey());
      const replica = replicaCache();
      const racingCatalog = createPublicPageService(database, {
        ...replica,
        async putIfAbsent(key, value) {
          if (key === redirectCatalogKey()) {
            catalogRead.resolve();
            await reuseCatalog.promise;
          }
          return replica.putIfAbsent(key, value);
        },
      }, undefined, { snapshots: true });
      const target = racingCatalog.get({ host, path: "/catalog-race" });
      await catalogRead.promise;
      await createCmsRedirectService(database).create(site.id, { fromPath: "/catalog-race", toPath: "/" });
      await refreshPublicPathCatalogs(database, cache, "redirects");
      reuseCatalog.resolve();
      const redirected = await target;
      assert.equal(redirected.kind, "redirect");
      assert.equal(redirected.location, "/");
      assert.match((await cache.get(redirectCatalogKey())) ?? "", /catalog-race/);

      const failedAddress = { host, path: "/failed-replica", locale: "en", themeId };
      const failing = await readPageSnapshot(replicaCache(), failedAddress, null);
      assert.ok(failing);
      await assert.rejects(failing.build(async () => { throw new Error("Snapshot load failed"); }), /Snapshot load failed/);
      assert.equal([...cacheValues.keys()].some(key => key.startsWith("public-page-snapshot-build:")), false);
      const retry = await readPageSnapshot(replicaCache(), failedAddress, null);
      assert.ok(retry);
      assert.deepEqual(await retry.build(async () => original), original);

      const racingAddress = { host, path: "/race", locale: "en", themeId };
      const racingKey = pageDocumentPathGenerationKey(host, racingAddress.path);
      assert.ok(racingKey);
      const pending = await readPageSnapshot(cache, racingAddress, null);
      assert.ok(pending);
      const wait = Promise.withResolvers<void>();
      const oldSnapshot = pending.build(async () => {
        await wait.promise;
        return original;
      });
      const snapshotsBefore = [...cacheValues.keys()].filter(key => key.startsWith("public-page-snapshot:v1:")).length;
      await cache.put(racingKey, "new-version");
      wait.resolve();
      await oldSnapshot;
      assert.equal((await readPageSnapshot(cache, racingAddress, null))?.value, undefined);
      assert.equal([...cacheValues.keys()].filter(key => key.startsWith("public-page-snapshot:v1:")).length, snapshotsBefore);

      const publish = Promise.withResolvers<void>();
      const streamedAddress = { host, path: "/streamed-replica", locale: "en", themeId };
      const streamedCache = {
        ...replicaCache(),
        async putIfVersionsMatch(key: string, value: string, versions: readonly (readonly [string, string | null])[]) {
          await publish.promise;
          if (versions.some(([name, expected]) => (cacheValues.get(name) ?? null) !== expected)) return false;
          cacheValues.set(key, value);
          return true;
        },
      };
      const streaming = await readPageSnapshot(streamedCache, streamedAddress, null);
      assert.ok(streaming);
      const background: Promise<unknown>[] = [];
      assert.deepEqual(await runWithWorkersEnvironment({}, () => streaming.build(async () => original, false, true),
        promise => background.push(promise)), original);
      assert.equal(background.length, 1);
      assert.equal([...cacheValues.keys()].some(key => key.startsWith("public-page-snapshot-build:")), true);
      let strictWaiterSettled = false;
      const publishing = streaming.build(async () => { throw new Error("A second reader must reuse the in-flight build"); }).then(page => {
        strictWaiterSettled = true;
        return page;
      });
      await cache.put(pageDocumentPathGenerationKey(host, streamedAddress.path)!, "new-version");
      assert.equal(strictWaiterSettled, false);
      publish.resolve();
      assert.deepEqual(await publishing, original);
      await Promise.all(background);
      assert.equal([...cacheValues.keys()].some(key => key.startsWith("public-page-snapshot-build:")), false);
      assert.equal((await readPageSnapshot(streamedCache, streamedAddress, null))?.value, undefined);

      const sourceJobs: EnqueueJobInput<unknown>[] = [];
      const sourceSaveContext = saveContext(database, cache);
      const sourceBody = { pageId: created.page.id, entryId: created.id, expectedRevision: created.revision,
        contentJson: JSON.stringify({ slots: { main: [{ id: "abc", key: "heading", messages: { title: "Source" } }] } }) };
      const sourceSave = { ...sourceSaveContext, body: sourceBody, app: { ...sourceSaveContext.app,
        platform: { deployment: "workers", mode: "production", appName: "test", environment: {} } as const,
        configuration: { allowedOrigins: [`https://${host}`] },
        async jobPublisher() { return testDouble<Queue>({ enqueueBatch: undefined, async enqueue(job) { sourceJobs.push(job); return {} as EnqueueReceipt; } }); },
      } };
      const savedSource = await updatePageDocument(sourceSave);
      assert.equal(Object.hasOwn(savedSource.data as object, "snapshotWorkMarker"), false);
      assert.ok(sourceJobs.every(job => job.job.key === "cms.page-html.warm"));
      assert.deepEqual(sourceJobs.map(job => (job.payload as { url: string }).url).sort(), [`https://${host}/`, `https://${host}/ja-jp`]);
      const sourcePathGeneration = pageDocumentPathGenerationKey(host, "/")!;
      const savedGeneration = await cache.get(sourcePathGeneration);
      await updatePageDocument({ ...sourceSave, body: { ...sourceBody, expectedRevision: created.revision + 1 } });
      assert.equal(await cache.get(sourcePathGeneration), savedGeneration);
      assert.equal(sourceJobs.length, 2);
      await assert.rejects(cacheOnly.get(input), /Database unavailable/);
      await assert.rejects(batchedPage.get(input), /Batch database unavailable/);
      assert.equal(databaseOpens, 1);
      const updated = await pages.get(input);
      assert.equal(updated.kind, "page");
      assert.ok(routes.count() > firstCount);

      const translation = testDouble<Translation>({
        async hasRecordsWithPrefix() { return true; },
        async getManyWithSource(keys, locale) {
          return keys.map(key => ({
            source: { key, groupKey: key, sourceLocale: "en", version: 1, source: {}, checksum: "", updatedAt: now },
            record: { key, locale, revision: 1, sourceVersion: 1, sourceChecksum: null, origin: null, value: {}, createdAt: now, updatedAt: now },
          }));
        },
      });
      const context = saveContext(database, cache);
      const production = {
        ...context,
        app: {
          ...context.app,
          platform: { ...context.app.platform, mode: "production" as const, environment: {} },
          async translation() { return translation; },
        },
      };
      const themes = createCmsThemeService(database);
      const draft = await themes.createPageLocale(created.page.id, "ja-jp");
      const localizedInput = { host, path: "/ja-jp" };
      const localizedPages = createPublicPageService(routes.database, cache, translation, { snapshots: true });
      const contentJson = JSON.stringify({ slots: { main: [{ id: "abc", key: "heading", messages: { title: "Localized" } }] } });
      const sourceGenerationKey = pageDocumentPathGenerationKey(host, input.path)!;
      const localizedGenerationKey = pageDocumentPathGenerationKey(host, localizedInput.path)!;
      const sourceGeneration = await cache.get(sourceGenerationKey);
      const oldLocalizedGeneration = await cache.get(localizedGenerationKey);
      const saveResponse = await savePageLocale({
        ...production,
        body: { pageId: created.page.id, locale: "ja-jp", expectedRevision: draft.revision, contentJson },
      });
      assert.deepEqual(saveResponse.data, {
        pageId: created.page.id, siteId: site.id, locale: "ja-jp", contentJson, revision: draft.revision + 1,
      });
      const marker = await pageSnapshotWorkMarker(database, created.page.id, "ja-jp");
      assert.ok(marker);
      assert.equal(await cache.get(marker), "1");
      assert.equal(await cache.get(sourceGenerationKey), sourceGeneration);
      const localizedGeneration = await cache.get(localizedGenerationKey);
      assert.notEqual(localizedGeneration, oldLocalizedGeneration);
      assert.deepEqual(await cacheOnly.get(input), updated);
      const countAfterSave = routes.count();
      const localized = await localizedPages.get(localizedInput);
      assert.equal(localized.kind, "page");
      if (localized.kind === "page") assert.equal(slotTitle(localized.page), "Localized");
      assert.equal(routes.count(), countAfterSave);
      await deletePageLocale({
        ...production,
        body: { pageId: created.page.id, locale: "ja-jp", expectedRevision: draft.revision + 1 },
      });
      assert.equal(await cache.get(sourceGenerationKey), sourceGeneration);
      assert.notEqual(await cache.get(localizedGenerationKey), localizedGeneration);
      assert.deepEqual(await cacheOnly.get(input), updated);
      const countAfterDelete = routes.count();
      const fallbackPage = await localizedPages.get(localizedInput);
      assert.equal(fallbackPage.kind, "page");
      if (fallbackPage.kind === "page") {
        assert.equal(slotTitle(fallbackPage.page), "Source");
        assert.equal(fallbackPage.translationComplete, false);
      }
      assert.equal(routes.count(), countAfterDelete);
      assert.deepEqual(await cacheOnly.get(localizedInput), fallbackPage);
      const temporary = [...cacheValues].find(([key, value]) =>
        key.startsWith("public-page-snapshot:v1:") && JSON.parse(value).page?.translationComplete === false);
      assert.ok(temporary);
      const [temporaryKey, rawTemporary] = temporary;
      const storedTemporary = JSON.parse(rawTemporary);
      assert.ok(storedTemporary.expiresAt > Date.now() && storedTemporary.expiresAt <= Date.now() + 60_000);
      await cache.put(temporaryKey, JSON.stringify({ ...storedTemporary, expiresAt: Date.now() - 1 }));
      await assert.rejects(cacheOnly.get(localizedInput), /Database unavailable/);
      await localizedPages.get(localizedInput);
      assert.ok(routes.count() > countAfterDelete);
      await cache.put(translationLocaleGenerationKey("ja-jp"), "updated-translation");
      await assert.rejects(cacheOnly.get(localizedInput), /Database unavailable/);

      const recoveryDraft = await themes.createPageLocale(created.page.id, "ja-jp");
      await themes.savePageLocale({ pageId: created.page.id, locale: "ja-jp", expectedRevision: recoveryDraft.revision, contentJson });
      const previousGeneration = await cache.get(localizedGenerationKey);
      const handler = cmsBackgroundHandlers.get("schedule:cms.page-snapshots.warm");
      assert.ok(handler);
      const jobs: EnqueueJobInput<unknown>[] = [];
      const queue = testDouble<Queue>({ enqueueBatch: undefined, async enqueue(input) { jobs.push(input); return {} as EnqueueReceipt; } });
      const capabilities: Record<string, unknown> = {
        database, cache, translation, queue,
        serviceConfiguration: { allowedOrigins: [`https://${host}`], archiveHomepageSnapshots: true },
      };
      await (await handler.create({ get: key => capabilities[key] }))(undefined, undefined);
      assert.ok(jobs.some(job => job.job.key === "cms.page-html.warm" &&
        (job.payload as { url: string }).url === `https://${host}/ja-jp`));
      assert.ok(jobs.some(job => job.job.key === "cms.homepage-payload.archive" &&
        (job.payload as { url: string }).url === `https://${host}/ja-jp`));
      assert.equal(await cache.get(sourceGenerationKey), sourceGeneration);
      assert.notEqual(await cache.get(localizedGenerationKey), previousGeneration);
      const recovered = await localizedPages.get(localizedInput);
      assert.equal(recovered.kind, "page");
      if (recovered.kind === "page") assert.equal(slotTitle(recovered.page), "Localized");

      const workerJobs: EnqueueJobInput<unknown>[] = [];
      let saveTranslationOpens = 0;
      const workerEdit = JSON.stringify({ slots: { main: [{ id: "abc", key: "heading", messages: { title: "Worker edit" } }] } });
      const revision = (await themes.readPageLocale(created.page.id, "ja-jp")).revision;
      const workerSave = await savePageLocale({
        ...production,
        app: {
          ...production.app,
          platform: { ...production.app.platform, deployment: "workers" },
          configuration: { allowedOrigins: [`https://${host}`] },
          async translation() { saveTranslationOpens++; return translation; },
          async jobPublisher() { return testDouble<Queue>({ enqueueBatch: undefined, async enqueue(input) { workerJobs.push(input); return {} as EnqueueReceipt; } }); },
        },
        body: { pageId: created.page.id, locale: "ja-jp", expectedRevision: revision, contentJson: workerEdit },
      });
      assert.equal((workerSave.data as { contentJson: string }).contentJson, workerEdit);
      assert.equal(saveTranslationOpens, 0);
      assert.equal(workerJobs.length, 1);
      assert.equal(workerJobs[0]?.job.key, "cms.page-html.warm");
      assert.equal((workerJobs[0]?.payload as { url: string }).url, `https://${host}/ja-jp`);
      const workerMarker = await pageSnapshotWorkMarker(database, created.page.id, "ja-jp");
      assert.ok(workerMarker);
      assert.equal(await cache.get(workerMarker), "1");
      assert.equal(await cache.get(sourceGenerationKey), sourceGeneration);
      await assert.rejects(cacheOnly.get(localizedInput), /Database unavailable/);
      const immediate = await localizedPages.get(localizedInput);
      assert.ok(immediate.kind === "page");
      assert.equal(slotTitle(immediate.page), "Worker edit");
      assert.deepEqual(await cacheOnly.get(localizedInput), immediate);

      const recoveredEdit = workerEdit.replace("Worker edit", "Recovered worker edit");
      await savePageLocale({
        ...production,
        app: {
          ...production.app,
          platform: { ...production.app.platform, deployment: "workers" },
          configuration: { allowedOrigins: [`https://${host}`] },
          async translation() { saveTranslationOpens++; return translation; },
          async jobPublisher() { return testDouble<Queue>({ enqueueBatch: undefined, async enqueue() { throw new Error("Queue unavailable"); } }); },
        },
        body: { pageId: created.page.id, locale: "ja-jp", expectedRevision: revision + 1, contentJson: recoveredEdit },
      });
      assert.equal(saveTranslationOpens, 0);
      await assert.rejects(cacheOnly.get(localizedInput), /Database unavailable/);
      const versionAfterFailedDispatch = await cache.get(localizedGenerationKey);
      jobs.length = 0;
      await (await handler.create({ get: key => capabilities[key] }))(undefined, undefined);
      assert.equal(await cache.get(localizedGenerationKey), versionAfterFailedDispatch);
      assert.ok(jobs.some(job => job.job.key === "cms.page-html.warm" &&
        (job.payload as { url: string }).url === `https://${host}/ja-jp`));
      const replayed = await cacheOnly.get(localizedInput);
      assert.ok(replayed.kind === "page");
      assert.equal(slotTitle(replayed.page), "Recovered worker edit");

      const sourceRecovery = await updatePageDocument({ ...sourceSave,
        body: { ...sourceBody, expectedRevision: created.revision + 1, contentJson: sourceBody.contentJson.replace("Source", "Recovered source") },
        app: {
          ...sourceSave.app,
          async jobPublisher() { return testDouble<Queue>({ enqueueBatch: undefined, async enqueue() { throw new Error("Queue unavailable"); } }); },
        },
      });
      assert.equal((sourceRecovery.data as { entryRevision: number }).entryRevision, created.revision + 2);
      const versionAfterSourceSave = await cache.get(sourceGenerationKey);
      assert.notEqual(versionAfterSourceSave, sourceGeneration);
      jobs.length = 0;
      await (await handler.create({ get: key => capabilities[key] }))(undefined, undefined);
      assert.equal(await cache.get(sourceGenerationKey), versionAfterSourceSave);
      assert.ok(jobs.some(job => job.job.key === "cms.page-html.warm" && (job.payload as { url: string }).url === `https://${host}/`));
      const replayedSource = await cacheOnly.get(input);
      assert.ok(replayedSource.kind === "page");
      assert.equal(slotTitle(replayedSource.page), "Recovered source");

      for (const key of cacheValues.keys()) if (key.startsWith("public-page-snapshot:v1:")) cacheValues.delete(key);
      const scansBeforeWarm = scans.count();
      const localizedWarmPlan = await planWarm({
        ...production,
        app: { ...production.app, async database() { return scans.database; } },
        query: { pageId: [created.page.id], locale: ["ja-jp"], preparePayload: ["1"] },
      });
      assert.deepEqual(localizedWarmPlan.data, [{ url: `https://${host}/ja-jp`, locale: "ja-jp" }]);
      assert.equal(scans.count() - scansBeforeWarm, 1);
      assert.equal((await cacheOnly.get(localizedInput)).kind, "page");
      await assert.rejects(cacheOnly.get(input), /Database unavailable/);

      await rebuildPublicDocuments(database, storage);
      cacheValues.clear();
      fileReads.length = 0;
      const published = createPublicPageService(scans.database, cache, undefined, { publicFileStorage: async () => storage });
      const sitemap = await published.get({ host, path: "/sitemap.xml" });
      assert.equal(sitemap.kind, "sitemap");
      if (sitemap.kind === "sitemap") assert.match(sitemap.body ?? "", /<sitemapindex/);
      assert.equal(fileReads.length, 1);
      assert.match(fileReads.pop() ?? "", /\/ready$/);
      const robots = await published.get({ host, path: "/robots.txt" });
      assert.equal(robots.kind, "robots");
      if (robots.kind === "robots") assert.match(robots.body, /https:\/\/publication.example\/sitemap.xml/);
      assert.equal(fileReads.length, 1);
      assert.match(fileReads.pop() ?? "", /\/ready$/);
      assert.deepEqual(await published.get({ host, path: "/robots.txt" }), robots);
      assert.deepEqual(fileReads, []);
      assert.equal(scans.count(), scansBeforeWarm + 1);

      const readyKey = [...fileValues.keys()].find(key => key.endsWith("/ready"));
      assert.ok(readyKey);
      const packed = fileValues.get(readyKey)!;
      fileValues.set(readyKey, JSON.parse(packed).run);
      const legacyPart = await published.get({ host, path: "/sitemap-page.xml" });
      assert.equal(legacyPart.kind, "sitemap");
      if (legacyPart.kind === "sitemap") assert.match(legacyPart.body ?? "", /<urlset/);
      assert.equal(fileReads.splice(0).length, 2);
      fileValues.delete(readyKey);
      for (const key of cacheValues.keys()) if (key.startsWith("public-file:v1:")) cacheValues.delete(key);
      const scannedPart = await published.get({ host, path: "/sitemap-page.xml" });
      assert.equal(scannedPart.kind, "sitemap");
      if (scannedPart.kind === "sitemap") assert.ok(scannedPart.document.urls.length);
      fileValues.set(readyKey, packed);
      const seo = createCmsSeoService(database);
      beforeFileRead = async () => {
        beforeFileRead = undefined;
        await seo.savePage(created.page.id, { noindex: true });
        await invalidatePublicFiles(database);
      };
      const fallback = await published.get({ host, path: "/sitemap-page.xml" });
      assert.equal(fallback.kind, "sitemap");
      if (fallback.kind === "sitemap") {
        assert.equal(fallback.body, undefined);
        assert.deepEqual(fallback.document.urls, []);
      }
      await rebuildPublicDocuments(database, storage);
      const rebuilt = await published.get({ host, path: "/sitemap-page.xml" });
      assert.equal(rebuilt.kind, "sitemap");
      if (rebuilt.kind === "sitemap") {
        assert.match(rebuilt.body ?? "", /<urlset/);
        assert.deepEqual(rebuilt.document.urls, []);
      }

      for (const key of cacheValues.keys()) if (key.startsWith("public-file:v1:")) cacheValues.delete(key);
      const legacyObjects = new Map(fileValues);
      fileReads.length = 0;
      const filePublisher = cmsBackgroundHandlers.get("schedule:cms.public-files.publish");
      assert.ok(filePublisher);
      const fileCapabilities: Record<string, unknown> = {
        database, storage, cache,
        serviceConfiguration: { allowedOrigins: [`https://${host}`], publishPublicFilesToCache: true },
      };
      const publishFiles = await filePublisher.create({ get: key => fileCapabilities[key] });
      await publishFiles(undefined, undefined);
      await publishFiles(undefined, undefined);
      assert.deepEqual(fileValues, legacyObjects);
      assert.deepEqual(fileReads, []);

      const fileQueries = countMatchingQueries(database, () => true);
      const fileCacheReads: (readonly string[])[] = [];
      const fromKv = createPublicPageService(fileQueries.database, {
        ...cache,
        async get(key) {
          fileCacheReads.push([key]);
          return cache.get(key);
        },
        async getMany(keys) {
          fileCacheReads.push(keys);
          return cache.getMany(keys);
        },
      }, undefined, { publicFileStorage: async () => storage });
      const fileVersion = await publicFilesVersion(database);
      for (const [path, expected] of [["/sitemap.xml", sitemap], ["/sitemap-page.xml", rebuilt], ["/robots.txt", robots]] as const) {
        const before = fileQueries.count();
        fileCacheReads.length = 0;
        assert.deepEqual(await fromKv.get({ host, path }), expected);
        assert.equal(fileQueries.count() - before, 1);
        assert.deepEqual(fileCacheReads, [
          [`host:${host}`, localeRoutingCacheGenerationKey, filePathCatalogKey(), redirectCatalogKey()],
          [publicFileCacheKey(`https://${host}`, fileVersion, path), translationLocaleGenerationKey("en")],
        ]);
      }
      assert.deepEqual(fileReads, []);

      await invalidatePublicFiles(database);
      const unpublished = await fromKv.get({ host, path: "/sitemap-page.xml" });
      assert.equal(unpublished.kind, "sitemap");
      if (unpublished.kind === "sitemap") assert.equal(unpublished.body, undefined);
      await publishFiles(undefined, undefined);
      fileReads.length = 0;
      assert.deepEqual(await fromKv.get({ host, path: "/sitemap-page.xml" }), rebuilt);
      assert.deepEqual(fileReads, []);

      const largePart = { kind: "sitemap", body: "x".repeat(24 * 1024 * 1024) };
      const oversizedVersion = "oversized-test";
      const publicationOrigin = `https://${host}`;
      const oversizedFiles = [["/sitemap-large.xml", largePart], ["/sitemap.xml", sitemap]] as const;
      await publishPublicFiles(storage, publicationOrigin, oversizedVersion, oversizedFiles, cache);
      assert.equal(await publicFilesReady(storage, publicationOrigin, oversizedVersion, cache), true);
      assert.equal(await cache.get(publicFileCacheKey(publicationOrigin, oversizedVersion, "/sitemap-large.xml")), null);
      assert.ok(await cache.get(publicFileCacheKey(publicationOrigin, oversizedVersion, "/sitemap.xml")));
      const oversized = await readPublishedFile<typeof largePart>(storage, publicationOrigin, oversizedVersion, "/sitemap-large.xml");
      assert.equal(oversized?.body, largePart.body);

      await createCmsRedirectService(database).create(site.id, { fromPath: "/robots.txt", toPath: "/new-robots.txt" });
      await refreshPublicPathCatalogs(database, cache, "redirects");
      const redirectedRobots = await fromKv.get({ host, path: "/robots.txt" });
      assert.ok(redirectedRobots.kind === "redirect");
      assert.equal(redirectedRobots.location, "/new-robots.txt");
      await createCmsSiteFileService(database).create(site.id, {
        path: "/robots.txt", content: { type: "text", text: "Custom robots" }, contentType: "text/plain",
      });
      await refreshPublicPathCatalogs(database, cache, "files");
      const customRobots = await fromKv.get({ host, path: "/robots.txt" });
      assert.ok(customRobots.kind === "file");
      assert.equal(customRobots.body, "Custom robots");

      const watchedCandidate = countMatchingQueries(database, () => true);
      const candidatePages = createPublicPageService(watchedCandidate.database, cache, undefined, { snapshots: true });
      const candidate = Object.freeze({ locale: "en", generation: "candidate-page" });
      const renderCandidate = (country: string, selected = candidate) => {
        const memo = createQueryMemo();
        memo.documentCandidate = selected;
        return withQueryMemo(memo, () => candidatePages.get(input, { country }));
      };
      const liveSnapshots = () => [...cacheValues].filter(([key]) => key.startsWith("public-page-snapshot:"));
      const before = liveSnapshots();
      const us = await renderCandidate("US");
      assert.ok(us.kind === "page");
      assert.equal(us.consentVisit.mode, "open");
      Object.assign(us.layout as object, { changedByRenderer: true });
      const afterFirst = watchedCandidate.count();
      assert.ok(afterFirst > 0);
      const germany = await renderCandidate("DE");
      assert.ok(germany.kind === "page");
      assert.equal(germany.consentVisit.mode, "opt-in");
      assert.equal("changedByRenderer" in (germany.layout as object), false);
      assert.equal(watchedCandidate.count(), afterFirst);
      const swiss = await renderCandidate("CH");
      assert.ok(swiss.kind === "page");
      assert.equal(swiss.consentVisit.mode, "opt-out");
      assert.equal(watchedCandidate.count(), afterFirst);
      await cache.put(documentGenerationKey, "candidate-document-change");
      assert.equal((await renderCandidate("US")).kind, "page");
      const afterVersionChange = watchedCandidate.count();
      assert.ok(afterVersionChange > afterFirst);
      assert.equal((await renderCandidate("US", { ...candidate })).kind, "page");
      assert.ok(watchedCandidate.count() > afterVersionChange);
      assert.deepEqual(liveSnapshots(), before);
    } finally {
      await close();
    }
  });

  it("shares one 60 second sitemap scan across the index and module files", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd", domains: [{ host: "fixed.example", canonicalPolicy: "independent" }] });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page" });
      const entries = createCmsEntryService(database);
      await entries.create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      const second = await entries.create(module.id, { page: { routeKey: "/new", templateKey: "home" } });
      const watched = countMatchingQueries(database, (sql) => sql.includes("seo_locale.locale as noindex_locale"));
      const stored = new Map<string, string>();
      const ttls = new Map<string, number | undefined>();
      const cache = {
        async get(key: string) { return stored.get(key) ?? null; },
        async put(key: string, value: string, options?: { expirationTtl?: number }) {
          stored.set(key, value);
          ttls.set(key, options?.expirationTtl);
        },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { return [...stored.keys()]; },
      };
      const pages = createPublicPageService(watched.database, cache);
      const [index, child] = await Promise.all([
        pages.get({ host: "fixed.example", path: "/sitemap.xml" }),
        pages.get({ host: "fixed.example", path: "/sitemap-page.xml" }),
      ]);
      assert.equal(watched.count(), 1);
      assert.equal(index.kind, "sitemap");
      assert.equal(child.kind, "sitemap");
      if (index.kind !== "sitemap" || index.document.type !== "index" || child.kind !== "sitemap" || child.document.type !== "urlset") return;
      assert.deepEqual(index.document.urls, ["https://fixed.example/sitemap-page.xml"]);
      assert.deepEqual(child.document.urls.map((url) => new URL(url.loc).pathname).sort(), ["/", "/new"]);
      assert.ok(index.siteId);
      const key = sitemapScanCacheKey(index.siteId);
      assert.equal(ttls.get(key), 60);
      await pages.get({ host: "fixed.example", path: "/sitemap-missing.xml" });
      assert.equal(watched.count(), 1);
      await entries.update(second.id, { expectedRevision: second.revision, status: "inactive" });
      const stale = await pages.get({ host: "fixed.example", path: "/sitemap-page.xml" });
      assert.equal(stale.kind, "sitemap");
      if (stale.kind === "sitemap" && stale.document.type === "urlset") assert.deepEqual(stale.document.urls.map((url) => new URL(url.loc).pathname).sort(), ["/", "/new"]);
      const fresh = await createPublicPageService(database).get({ host: "fixed.example", path: "/sitemap-page.xml" });
      assert.equal(fresh.kind, "sitemap");
      if (fresh.kind === "sitemap" && fresh.document.type === "urlset") assert.deepEqual(fresh.document.urls.map((url) => new URL(url.loc).pathname), ["/"]);
      const entryContext = saveContext(database, cache);
      await updateEntry({
        ...entryContext,
        app: { ...entryContext.app, async translation() { return testDouble<Translation>({}); } },
        body: { entryId: second.id, expectedRevision: second.revision + 1, status: "inactive" },
      });
      assert.equal(stored.has(key), false);
      const saved = await pages.get({ host: "fixed.example", path: "/sitemap-page.xml" });
      assert.equal(watched.count(), 2);
      if (saved.kind === "sitemap" && saved.document.type === "urlset") assert.deepEqual(saved.document.urls.map((url) => new URL(url.loc).pathname), ["/"]);
      stored.set(key, "{");
      const repaired = await pages.get({ host: "fixed.example", path: "/sitemap-page.xml" });
      assert.equal(watched.count(), 3);
      if (repaired.kind === "sitemap" && repaired.document.type === "urlset") assert.deepEqual(repaired.document.urls.map((url) => new URL(url.loc).pathname), ["/"]);
      assert.equal(stored.get(key)?.startsWith("{"), true);
      assert.notEqual(stored.get(key), "{");
    } finally {
      await close();
    }
  });

  it("sends visitors who still follow an old redirect back to the restored domain", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
        domains: [
          { host: "old.example", canonicalPolicy: "alias", redirectStatusCode: 301, redirectTo: "https://new.example${path}" },
          { host: "new.example", canonicalPolicy: "independent" },
        ],
      });
      const domains = createCmsDomainService(database);
      const cn = await domains.create(site.id, { host: "cn.example", canonicalPolicy: "alias", redirectStatusCode: 301, redirectTo: "https://new.example/china${path}" });
      const listed = await domains.list(site.id, { offset: 0, limit: 10 });
      const restored = listed.items.find((item) => item.host === "old.example");
      assert.ok(restored);
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      const pages = createPublicPageService(database);
      const before = await pages.get({ host: "new.example", path: "/aaa/bbb" });
      assert.equal(before.varyReferer, true);
      const linkedBefore = await pages.get({ host: "new.example", path: "/aaa/bbb", referer: "https://old.example/" });
      assert.notEqual(linkedBefore.kind, "redirect");
      assert.equal(linkedBefore.cache, "no-store");
      await domains.update(restored.id, { expectedRevision: restored.revision, canonicalPolicy: "independent", recoveryEnabled: true });
      await domains.update(cn.id, { expectedRevision: cn.revision, canonicalPolicy: "independent", recoveryEnabled: true });
      const bounced = await pages.get({
        host: "new.example",
        path: "/aaa/bbb",
        origin: "https://new.example",
        search: "?id=123",
        referer: "https://old.example/aaa/bbb?id=123",
      });
      assert.equal(bounced.kind, "redirect");
      if (bounced.kind === "redirect") {
        assert.equal(bounced.status, 302);
        assert.equal(bounced.location, "https://old.example/aaa/bbb?id=123&restore=1");
        assert.equal(bounced.cache, "no-store");
      }
      const fromCn = await pages.get({
        host: "new.example",
        path: "/china/aaa/bbb",
        origin: "https://new.example",
        search: "?id=123",
        referer: "https://cn.example/",
      });
      assert.equal(fromCn.kind, "redirect");
      if (fromCn.kind === "redirect") {
        assert.equal(fromCn.location, "https://cn.example/aaa/bbb?id=123&restore=1");
      }
      const outside = await pages.get({ host: "new.example", path: "/china-extra", referer: "https://cn.example/" });
      assert.notEqual(outside.kind, "redirect");
      const landing = await pages.get({ host: "cn.example", path: "/EN/unpublished", search: "?restore=1" });
      assert.equal(landing.status, 404);
      assert.equal(landing.clearSiteCache, true);
      assert.equal(landing.cache, "no-store");
      const encoded = await pages.get({
        host: "new.example",
        path: "/Aaa/bbb/",
        origin: "https://new.example",
        search: "?filter[status]=open&name=a%20b&ticket=secret",
        referer: "https://old.example/Aaa/bbb/",
      });
      assert.equal(encoded.kind, "redirect");
      if (encoded.kind === "redirect") {
        assert.equal(encoded.location, "https://old.example/aaa/bbb?filter[status]=open&name=a%20b&restore=1");
      }
      const broken = await pages.get({
        host: "new.example",
        path: "/docs",
        origin: "https://new.example",
        search: "?id=1\r\nX=2",
        referer: "https://old.example/docs",
      });
      assert.equal(broken.kind, "redirect");
      if (broken.kind === "redirect") assert.equal(broken.location, "https://old.example/docs?restore=1");
      const plain = await pages.get({
        host: "new.example",
        path: "/china/docs",
        origin: "https://new.example",
        referer: "https://cn.example/docs",
      });
      assert.equal(plain.kind, "redirect");
      if (plain.kind === "redirect") assert.equal(plain.location, "https://cn.example/docs?restore=1");
      const staleTicket = await pages.get({
        host: "new.example",
        path: "/aaa/bbb",
        origin: "https://new.example",
        search: "?id=123&ticket=secret",
        ticket: "secret",
        referer: "https://old.example/aaa/bbb?id=123",
      });
      assert.equal(staleTicket.kind, "redirect");
      if (staleTicket.kind === "redirect") assert.equal(staleTicket.location, "https://old.example/aaa/bbb?id=123&restore=1");
      const stored = new Map<string, string>();
      const previewCache = {
        get: async (key: string) => stored.get(key) ?? null,
        getMany: async (keys: readonly string[]) => keys.map(key => stored.get(key) ?? null),
        put: async (key: string, value: string) => { stored.set(key, value); },
        delete: async (key: string) => { stored.delete(key); },
        list: async () => [...stored.keys()],
      };
      const { ticket } = await issuePreviewTicket(database, previewCache, { siteId: site.id, themeId, path: "/" });
      const preview = await createPublicPageService(database, previewCache).get({
        host: "new.example", path: "/aaa/bbb", ticket, search: "?ticket=" + ticket, referer: "https://old.example/",
      });
      assert.notEqual(preview.kind, "redirect");
      assert.equal(preview.cache, "no-store");
      const freePaginationPath = await pages.get({ host: "new.example", path: "/unused/page/3", probe: "pagination" });
      assert.equal(freePaginationPath.kind, "error");
      if (freePaginationPath.kind === "error") {
        assert.equal(freePaginationPath.reason, "no-page");
        assert.equal(freePaginationPath.template, undefined);
      }
      const probeMiss = await pages.get({
        host: "new.example",
        path: "/Aaa/bbb/",
        origin: "https://new.example",
        probe: "recovery",
      });
      assert.equal(probeMiss.kind, "error");
      if (probeMiss.kind === "error") assert.equal(probeMiss.template, undefined);
      const probeHit = await pages.get({
        host: "new.example",
        path: "/Aaa/bbb/",
        origin: "https://new.example",
        search: "?id=123",
        referer: "https://old.example/Aaa/bbb/?id=123",
        probe: "recovery",
      });
      assert.equal(probeHit.kind, "redirect");
      if (probeHit.kind === "redirect") {
        assert.equal(probeHit.location, "https://old.example/aaa/bbb?id=123&restore=1");
      }
      const stayed = await pages.get({
        host: "new.example",
        path: "/aaa/bbb",
        origin: "https://new.example",
        search: "?id=123",
      });
      assert.equal(stayed.kind, "error");
      if (stayed.kind === "error") assert.equal(stayed.cache, "public");
      assert.equal(stayed.varyReferer, true);
      assert.equal("domainRecovery" in stayed, false);
      const sameHost = await pages.get({
        host: "new.example",
        path: "/aaa/bbb",
        origin: "https://new.example",
        search: "?id=123",
        referer: "https://new.example/other",
      });
      assert.notEqual(sameHost.kind, "redirect");
      assert.equal(sameHost.cache, "no-store");
      assert.equal(sameHost.varyReferer, undefined);
      const outsider = await pages.get({
        host: "new.example",
        path: "/aaa/bbb",
        origin: "https://new.example",
        search: "?id=123",
        referer: "https://elsewhere.example/aaa/bbb",
      });
      assert.notEqual(outsider.kind, "redirect");
      assert.equal(outsider.cache, "no-store");
      assert.equal(outsider.varyReferer, undefined);
      const landed = await pages.get({
        host: "old.example",
        path: "/aaa/bbb",
        origin: "https://old.example",
        search: "?id=123&restore=1",
      });
      assert.notEqual(landed.kind, "redirect");
      assert.equal(landed.cache, "no-store");
      assert.equal(landed.clearSiteCache, true);
      const again = await pages.get({
        host: "new.example",
        path: "/docs",
        origin: "https://new.example",
        search: "?id=123&restore=1",
        referer: "https://old.example/docs",
      });
      assert.notEqual(again.kind, "redirect");
    } finally {
      await close();
    }
  });
});


function countMatchingQueries(database: ReturnType<typeof createSqliteDatabase>, match: (sql: string) => boolean) {
  let count = 0;
  return {
    count: () => count,
    database: {
      names: [],
      db(name: string): never {
        throw new Error(`Database is not configured: ${name}`);
      },
      prepare(query: string) {
        if (match(query)) count += 1;
        return database.prepare(query);
      },
      batch(statements: Parameters<typeof database.batch>[0]) {
        return database.batch(statements);
      },
    },
  };
}

function layoutBrand(layout: unknown) {
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return undefined;
  const settings = (layout as { settings?: { brandName?: unknown } }).settings;
  return typeof settings?.brandName === "string" ? settings.brandName : undefined;
}

function saveContext(database: ReturnType<typeof createSqliteDatabase>, cache: { get(key: string): Promise<string | null>; put(key: string, value: string): Promise<void>; delete(key: string): Promise<void>; list(): Promise<string[]> }): RequestContext {
  const headers = new Headers();
  const fail = (status: number, code: string, message: string, details?: unknown): never =>
    throwContextFailure("test", headers, status, code, message, details);
  return {
    app: {
      configuration: {},
      async database() { return database; },
      async cache() { return cache; },
      async config() { return cmsConfigFrom(database); },
      async translation() { throw new Error("unused"); },
    },
    body: undefined,
    query: {},
    parse: ((schema, value, part) => parseRequestPart(schema, value, part, fail)) satisfies RequestContext["parse"],
    fail,
    json,
  } as unknown as RequestContext;
}

function slotTitle(page: unknown) {
  const slots = page && typeof page === "object" && !Array.isArray(page)
    ? (page as { slots?: { main?: Array<{ messages?: { title?: string } }> } }).slots
    : undefined;
  return slots?.main?.[0]?.messages?.title;
}
