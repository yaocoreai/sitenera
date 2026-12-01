import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Cache } from "@platform/cache/contracts.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { configTables } from "@service/common/config/tables.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { translationTables } from "@service/common/translation/tables.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { publicHostCacheKey, themeLayoutCacheKey } from "@service/features/cms/page/service.ts";
import { entryCacheKey, entryPageCacheKey, pageCacheKey, pageLocaleCacheKey, pageLocaleFillCacheKey, readEntryPageRecord, readEntryRecord, readKnownEntryRecords, readPageLocaleRecords, refreshEntryRecord, refreshPayloadRecords } from "@service/features/cms/page/record-cache.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { cmsConfigFrom, readDomainsRecord } from "@service/features/cms/site/document.ts";
import { createCmsSiteService, patchCmsSiteRecord } from "@service/features/cms/site/service.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import { saveFixedModuleValues } from "@service/features/cms/module/fixed-fields.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { confirmMode, parseMaintenanceArgs } from "../scripts/maintenance/plan.ts";
import { warmEndpointEnvironment } from "../scripts/warm/environment.ts";
import { warmRequests, warmServiceMode } from "../scripts/warm/requests.ts";
import { warmPublicPayload, type WarmProgress } from "../scripts/warm/run.ts";

describe("warm command", () => {
  it("parses an endpoint and confirms a write", () => {
    assert.deepEqual(parseMaintenanceArgs(["direct:standalone", "--yes"], "warm"), {
      endpoint: "direct:standalone",
      yes: true,
    });
    assert.deepEqual(parseMaintenanceArgs([], "warm"), { yes: false });
    assert.throws(() => parseMaintenanceArgs(["local:standalone", "extra"], "warm"), /Unknown argument/);
    assert.equal(confirmMode({ kind: "warm", place: "remote", endpointFromArgs: true, yes: false }), "endpoint");
    assert.equal(confirmMode({ kind: "warm", place: "direct", endpointFromArgs: true, yes: false }), "none");
    assert.equal(confirmMode({ kind: "warm", place: "local", endpointFromArgs: true, yes: true }), "none");
  });

  it("expands published paths by locale routing", () => {
    const site = {
      status: "active",
      defaultLocale: "en",
      supportedLocales: ["en", "zh"],
      localeRouting: "path" as const,
      publishedThemeId: "theme",
      domains: [
        { host: "www.example", defaultLocale: null, canonicalPolicy: "independent" },
        { host: "old.example", defaultLocale: null, canonicalPolicy: "alias" },
      ],
    };
    assert.deepEqual(warmRequests(site, ["/", "/about"], "production"), [
      { host: "old.example", path: "/" },
      { host: "www.example", path: "/" },
      { host: "www.example", path: "/about" },
      { host: "www.example", path: "/manifest.webmanifest" },
      { host: "www.example", path: "/zh" },
      { host: "www.example", path: "/zh/about" },
    ]);
    assert.deepEqual(warmRequests({
      ...site,
      localeRouting: "host",
      domains: [
        { host: "en.example", defaultLocale: "en", canonicalPolicy: "independent" },
        { host: "zh.example", defaultLocale: "zh", canonicalPolicy: "independent" },
      ],
    }, ["/about"], "production"), [
      { host: "en.example", path: "/about" },
      { host: "en.example", path: "/manifest.webmanifest" },
      { host: "zh.example", path: "/about" },
      { host: "zh.example", path: "/manifest.webmanifest" },
    ]);
    assert.deepEqual(warmRequests({
      ...site,
      localeRouting: "host",
      domains: [
        { host: "en.example", defaultLocale: "en", canonicalPolicy: "independent" },
        { host: "zh.example", defaultLocale: "zh", canonicalPolicy: "independent" },
      ],
    }, ["/about"], "development"), [
      { host: "en.example", path: "/about" },
      { host: "en.example", path: "/manifest.webmanifest" },
    ]);
    assert.deepEqual(warmRequests({ ...site, status: "disabled" }, ["/"], "production"), []);
    assert.deepEqual(warmRequests({ ...site, publishedThemeId: null }, ["/"], "production"), []);
  });

  it("follows the deployed Cloudflare worker mode", () => {
    assert.equal(warmServiceMode("direct", "cloudflare", {}), "production");
    assert.equal(warmServiceMode("remote", "cloudflare", { NODE_ENV: "development" }), "production");
    assert.equal(warmServiceMode("local", "cloudflare", {}), "development");
    assert.equal(warmServiceMode("direct", "standalone", {}), "development");
    assert.equal(warmServiceMode("direct", "container", { NODE_ENV: "production" }), "production");
  });

  it("matches the local development suite environment", () => {
    const file = { NODE_ENV: "development", STORAGE_ORIGIN: "http://file.example" };
    const processEnv = { NODE_ENV: "production", STORAGE_ORIGIN: "http://process.example", DATABASE_URL: "postgres://db.example/app" };
    const local = warmEndpointEnvironment("local:standalone", file, processEnv);
    assert.equal(local.NODE_ENV, "development");
    assert.equal(local.STORAGE_ORIGIN, "http://process.example");
    assert.equal(local.DATABASE_URL, "");
    assert.equal(warmServiceMode("local", "standalone", local), "development");
    const fromFile = warmEndpointEnvironment("local:container", { NODE_ENV: "production" }, {});
    assert.equal(fromFile.NODE_ENV, "development");
    assert.equal(warmServiceMode("local", "standalone", warmEndpointEnvironment("local:standalone", {}, {})), "development");
    const direct = warmEndpointEnvironment("direct:standalone", file, processEnv);
    assert.equal(direct.NODE_ENV, "development");
    assert.equal(direct.STORAGE_ORIGIN, "http://file.example");
    assert.equal(direct.SERVICE_REMOTE_PROXY, "false");
  });

  it("writes permanent payload keys for each published locale", async () => {
    const { database, close } = await openDatabase();
    const cache = memoryCache();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh"],
        localeRouting: "path",
        defaultCurrency: "usd",
        domains: [{ host: "www.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page", moduleProperties: [{ key: "caption", type: "text" }], entryProperties: [{ key: "title", type: "text" }] });
      await saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: module.revision, values: { caption: "Section" } });
      const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { title: "Home" } });
      const pageId = entry.page?.id;
      if (!pageId) throw new Error("Missing page");
      const progress: WarmProgress[] = [];
      const result = await warmPublicPayload({
        database,
        cache,
        translation: createTranslationService({ database, cache }),
        mode: "production",
        onProgress(item) { progress.push(item); },
      });
      assert.deepEqual(result, { pages: 1, requests: 3, hosts: 1 });
      assert.equal(await cache.get(themeLayoutCacheKey(site.id, themeId)) !== null, true);
      assert.equal(await cache.get(entryPageCacheKey(pageId)) !== null, true);
      assert.equal(JSON.parse(String(await cache.get(entryPageCacheKey(pageId)))).fields.title, "Home");
      assert.equal(await cache.get(pageLocaleCacheKey(pageId, "zh")), null);
      assert.equal(await cache.get(pageLocaleFillCacheKey(pageId, "zh")), "null");
      assert.equal(await cache.get(pageLocaleCacheKey(pageId, "en")), null);
      assert.deepEqual(progress.filter((item) => item.phase === "paths").map((item) => `${item.index}/${item.total} ${item.host} ${item.path}`), [
        "1/3 www.example /",
        "2/3 www.example /manifest.webmanifest",
        "3/3 www.example /zh",
      ]);
      await database.prepare("update cms_entry_page set field_title=? where id=?").bind("Updated", entry.id).run();
      await database.prepare("update cms_pages set content_json=? where id=?").bind(JSON.stringify({ headline: "Next" }), pageId).run();
      await database.prepare("insert into cms_page_locales (page_id, locale, content_json, revision) values (?, 'zh', ?, 1)").bind(pageId, JSON.stringify({ headline: "Zh" })).run();
      const inactivePageId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_pages (id, module_id, route_prefix, route_key, route_path, template_key, content_json, status, created_at, updated_at) values (?, ?, '', 'draft', '/draft', 'home', ?, 'inactive', ?, ?)",
      ).bind(inactivePageId, module.id, JSON.stringify({ headline: "Draft" }), now, now).run();
      await cache.put(entryCacheKey("missing"), JSON.stringify({ id: "missing" }));
      await cache.put(pageCacheKey("missing-page"), JSON.stringify({ routePath: "/missing" }));
      await cache.put(pageCacheKey(inactivePageId), JSON.stringify({ content: { headline: "Stale" } }));
      await cache.put(publicHostCacheKey("gone.example"), "{}");
      await cache.put("layout:missing", "{}");
      await cache.put("page-document:www.example/", "kept");
      await warmPublicPayload({
        database,
        cache,
        translation: createTranslationService({ database, cache }),
        mode: "production",
      });
      assert.equal(JSON.parse(String(await cache.get(entryPageCacheKey(pageId)))).fields.title, "Updated");
      assert.equal(JSON.parse(String(await cache.get(pageCacheKey(pageId)))).content.headline, "Next");
      assert.equal(JSON.parse(String(await cache.get(pageCacheKey(inactivePageId)))).content.headline, "Draft");
      assert.equal(JSON.parse(String(await cache.get(pageLocaleCacheKey(pageId, "zh")))).headline, "Zh");
      assert.equal(await cache.get(entryCacheKey("missing")), "null");
      assert.equal(await cache.get(pageCacheKey("missing-page")), "null");
      assert.equal(await cache.get(publicHostCacheKey("gone.example")), null);
      assert.equal(await cache.get("layout:missing"), null);
      assert.equal(await cache.get("page-document:www.example/"), "kept");
    } finally {
      await close();
    }
  });

  it("does not restore a removed host from stale site config in development", async () => {
    const { database, close } = await openDatabase();
    const cache = memoryCache();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        localeRouting: "path",
        defaultCurrency: "usd",
        domains: [{ host: "www.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      await warmPublicPayload({
        database,
        cache,
        translation: createTranslationService({ database, cache }),
        mode: "development",
      });
      assert.equal(await cache.get(publicHostCacheKey("www.example")) !== null, true);
      assert.ok((await cache.list()).some((key) => key.startsWith("config:record:cms.site")));
      const domains = await readDomainsRecord(cmsConfigFrom(database));
      const domain = domains.value.items[0];
      if (!domain) throw new Error("Missing domain");
      await createCmsDomainService(database).update(domain.id, { host: "next.example", expectedRevision: domain.revision });
      await warmPublicPayload({
        database,
        cache,
        translation: createTranslationService({ database, cache }),
        mode: "development",
      });
      assert.equal(await cache.get(publicHostCacheKey("www.example")), null);
      assert.equal(await cache.get(publicHostCacheKey("next.example")) !== null, true);
    } finally {
      await close();
    }
  });

  it("clears the host key after the site record is removed", async () => {
    const { database, close } = await openDatabase();
    const cache = memoryCache();
    try {
      await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        localeRouting: "path",
        defaultCurrency: "usd",
        domains: [{ host: "www.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await warmPublicPayload({
        database,
        cache,
        translation: createTranslationService({ database, cache }),
        mode: "production",
      });
      assert.equal(await cache.get(publicHostCacheKey("www.example")) !== null, true);
      await database.prepare("delete from config_records where key = ?").bind("cms.site").run();
      const result = await warmPublicPayload({
        database,
        cache,
        translation: createTranslationService({ database, cache }),
        mode: "production",
      });
      assert.deepEqual(result, { pages: 0, requests: 0, hosts: 0 });
      assert.equal(await cache.get(publicHostCacheKey("www.example")), null);
    } finally {
      await close();
    }
  });

  it("keeps the page module entry when another module uses the same page id", async () => {
    const { database, close } = await openDatabase();
    const cache = memoryCache();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        localeRouting: "path",
        defaultCurrency: "usd",
        domains: [{ host: "www.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id,name,content_json,revision,created_at,updated_at) values (?,?,?,1,?,?)").bind(themeId, "Theme", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      await database.prepare("insert into cms_theme_templates (id,theme_id,key,name,content_json,revision,created_at,updated_at) values (?,?,?,?,?,1,?,?)").bind(crypto.randomUUID(), themeId, "home", "Home", "{}", now, now).run();
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      const pageLayout = await installEntityFixture(database, module.id, { key: "page", entryProperties: [{ key: "title", type: "text" }] });
      const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/", templateKey: "home" } });
      await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { title: "Home" } });
      const pageId = entry.page?.id;
      if (!pageId) throw new Error("Missing page");
      const note = await createCmsModuleService(database).create(site.id, { key: "note", name: "Note", type: "model" });
      await installEntityFixture(database, note.id, { key: "note", entryProperties: [{ key: "title", type: "text" }] });
      const noteId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_entry_note (id, module_id, page_id, sort_order, status, revision, created_at, updated_at, field_title) values (?, ?, ?, 0, 'active', 1, ?, ?, ?)",
      ).bind(noteId, note.id, pageId, now, now, "Other").run();
      await warmPublicPayload({
        database,
        cache,
        translation: createTranslationService({ database, cache }),
        mode: "production",
      });
      const cached = JSON.parse(String(await cache.get(entryPageCacheKey(pageId))));
      assert.equal(cached.id, entry.id);
      assert.equal(cached.fields.title, "Home");
      assert.equal(JSON.parse(String(await cache.get(entryCacheKey(noteId)))).fields.title, "Other");
      await cache.delete(entryCacheKey(entry.id));
      await cache.delete(entryPageCacheKey(pageId));
      const refs = await readKnownEntryRecords(database, cache, [{ moduleId: module.id, entryId: entry.id, layout: pageLayout }]);
      assert.equal(refs.get(entry.id)?.fields.title, "Home");
      assert.equal(JSON.parse(String(await cache.get(entryCacheKey(entry.id)))).id, entry.id);
      assert.equal(await cache.get(entryPageCacheKey(pageId)), null);
      assert.equal((await readEntryPageRecord(database, cache, pageLayout, module.id, pageId))?.id, entry.id);
      assert.equal(JSON.parse(String(await cache.get(entryPageCacheKey(pageId)))).id, entry.id);
      await cache.put(entryPageCacheKey(pageId), JSON.stringify({
        id: noteId,
        moduleId: note.id,
        pageId,
        parentEntryId: null,
        status: "active",
        revision: 1,
        fields: { title: "Other" },
        sourceReady: true,
      }));
      const healed = await readEntryPageRecord(database, cache, pageLayout, module.id, pageId);
      assert.equal(healed?.id, entry.id);
      await cache.delete(entryCacheKey(noteId));
      await readEntryRecord(database, cache, noteId);
      const afterMiss = JSON.parse(String(await cache.get(entryPageCacheKey(pageId))));
      assert.equal(afterMiss.id, entry.id);
      assert.equal(afterMiss.fields.title, "Home");
      await database.prepare("delete from cms_entry_note where id=?").bind(noteId).run();
      await refreshEntryRecord(database, cache, noteId);
      const afterDelete = JSON.parse(String(await cache.get(entryPageCacheKey(pageId))));
      assert.equal(afterDelete.id, entry.id);
      await database.prepare("delete from cms_entry_page where id=?").bind(entry.id).run();
      await refreshEntryRecord(database, cache, entry.id);
      assert.equal(await cache.get(entryPageCacheKey(pageId)), "null");
    } finally {
      await close();
    }
  });

  it("rewrites 100 entries inside the D1 parameter limit", async () => {
    const { database, close } = await openDatabase();
    const cache = memoryCache();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        localeRouting: "path",
        defaultCurrency: "usd",
        domains: [{ host: "www.example", canonicalPolicy: "independent" }],
      });
      const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "", defaultTemplateKey: "home" });
      await installEntityFixture(database, module.id, { key: "page", entryProperties: [{ key: "title", type: "text" }] });
      const now = new Date().toISOString();
      const ids: string[] = [];
      for (let index = 0; index < 100; index += 1) {
        const id = crypto.randomUUID();
        ids.push(id);
        await database.prepare(
          "insert into cms_entry_page (id, module_id, page_id, sort_order, status, revision, created_at, updated_at, field_title) values (?, ?, null, 0, 'active', 1, ?, ?, ?)",
        ).bind(id, module.id, now, now, `Title ${index}`).run();
      }
      await refreshPayloadRecords(withD1ParameterLimit(database), cache);
      assert.equal(JSON.parse(String(await cache.get(entryCacheKey(ids[0])))).fields.title, "Title 0");
      assert.equal(JSON.parse(String(await cache.get(entryCacheKey(ids[99])))).fields.title, "Title 99");
    } finally {
      await close();
    }
  });

  it("reads 100 page slots inside the D1 parameter limit", async () => {
    const { database, close } = await openDatabase();
    try {
      const pageIds = Array.from({ length: 100 }, () => crypto.randomUUID());
      const slots = await readPageLocaleRecords(withD1ParameterLimit(database), memoryCache(), pageIds, "zh");
      assert.equal(slots.size, 0);
    } finally {
      await close();
    }
  });
});

function memoryCache(): Cache {
  const values = new Map<string, string>();
  return {
    async get(key) {
      return values.get(key) ?? null;
    },
    async put(key, value) {
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    async list() {
      return [...values.keys()];
    },
  };
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-warm-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "warm.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, ...configTables, ...translationTables, ...analyticsTables, ...chatTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
