import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import { testDouble } from "./test-double.ts";
import { installEntityFixture, installSiteFieldsFixture } from "./cms-entity-fixture.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { JsonValue } from "@platform/schema/index.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Translation, TranslationRecord } from "@service/common/translation/contracts.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { surveyTables } from "@service/features/survey/tables.ts";
import { guestTables } from "@service/features/guest/tables.ts";
import { memberTables } from "@service/features/member/tables.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { json, parseRequestPart, throwContextFailure, type RequestContext } from "@service/common/route/controller.ts";
import { entryQuery, entrySchema, publicEntryQuery, publicEntrySchema } from "@service/features/cms/entry/controller.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { readFields } from "@service/features/cms/page/fields.ts";
import { listModules as listAdminModules } from "@service/features/cms/module/controller.ts";
import moduleRoutes from "@service/features/cms/module/route.ts";
import { assertOpenCmsModule, createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { appCms } from "@service/app/cms.ts";
import { resolvePublicRefs } from "@service/features/cms/page/ref-type.ts";
import { mergeTranslatableValue, projectTranslatableValue } from "@service/features/cms/field/owner-translation.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { listDefinitions as listAdminMetaDefinitions, readFixedValues, saveFixedValues } from "@service/features/cms/field/controller.ts";

describe("cms modules and entries", () => {
  it("exposes only the complete admin module list", () => {
    assert.deepEqual(moduleRoutes.routes.map((route) => [route.mate.method, route.mate.name, route.mate.path]), [
      ["GET", "admin.cms-module.list", "/admin/cms-module/list"],
    ]);
  });

  it("returns every matching module through the admin list", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const modules = createCmsModuleService(database);
      for (let index = 0; index < 105; index += 1) {
        await modules.create(site.id, { key: `module-${index}`, name: `Module ${index}`, type: "model", status: index === 104 ? "inactive" : "active" });
      }
      const context = entryRouteContext(database, { query: { siteId: [site.id] } });
      const result = await listAdminModules({
        ...context,
        app: { ...context.app, translation: async () => { throw new Error("Unexpected translation initialization"); } },
      } as RequestContext);
      assert.equal(result.data.items.length, 105);
      assert.equal(result.data.total, 105);
      const active = await listAdminModules(entryRouteContext(database, { query: { siteId: [site.id], status: ["active"] } }));
      assert.equal(active.data.items.length, 104);
      assert.equal(active.data.total, 104);
      const filtered = await listAdminModules(entryRouteContext(database, { query: { siteId: [site.id], keyword: ["MODULE-104"] } }));
      assert.deepEqual(filtered.data.items.map((item: { key: string }) => item.key), ["module-104"]);
      assert.equal(filtered.data.total, 1);
      const empty = await listAdminModules(entryRouteContext(database, { query: { siteId: [site.id], keyword: ["does-not-exist"] } }));
      assert.deepEqual(empty.data.items, []);
      assert.equal(empty.data.total, 0);
    } finally { await close(); }
  });

  it("counts entries across more than one hundred entity modules", async () => {
    const { database: sqlite, close } = await openDatabase();
    try {
      const database = withD1ParameterLimit(sqlite);
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const modules = createCmsModuleService(database);
      for (let index = 0; index < 101; index += 1) {
        const key = `model-${index}`;
        const module = await modules.create(site.id, { key, name: key, type: "model" });
        const layout = await installEntityFixture(database, module.id, { key });
        if (index % 2 === 0) {
          await database.prepare(`insert into "${layout.table}" (id,module_id,status,created_at,updated_at) values (?,?,?,?,?)`).bind(crypto.randomUUID(), module.id, "active", "now", "now").run();
        }
      }
      const result = await listAdminModules(entryRouteContext(database, { query: { siteId: [site.id] } }));
      assert.equal(result.data.total, 101);
      assert.equal(result.data.items.length, 101);
      for (const module of result.data.items) {
        const index = Number(module.key.slice("model-".length));
        assert.equal(module.entryCount, index % 2 === 0 ? 1 : 0, module.key);
      }
    } finally { await close(); }
  });

  it("counts entries from the listed modules without reading the module table again", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const modules = createCmsModuleService(database);
      const page = await modules.create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "" });
      const model = await modules.create(site.id, { key: "hours", name: "Hours", type: "model" });
      const layout = await installEntityFixture(database, model.id, { key: "hours" });
      const now = "2026-06-14T00:00:00.000Z";
      await database.prepare(`insert into "${layout.table}" (id, module_id, status, created_at, updated_at) values (?, ?, 'active', ?, ?)`).bind(crypto.randomUUID(), model.id, now, now).run();
      let moduleTableReads = 0;
      const counted = new Proxy(database, {
        get(target, prop, receiver) {
          if (prop === "prepare") {
            return (sql: string) => {
              if (sql.startsWith("select id,key from cms_modules")) moduleTableReads += 1;
              return target.prepare(sql);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as Database;
      const listed = await createCmsModuleService(counted).list(site.id, {});
      assert.equal(moduleTableReads, 0);
      assert.equal(listed.items.find((item) => item.id === model.id)?.entryCount, 1);
      assert.equal(listed.items.find((item) => item.id === page.id)?.entryCount, 0);
      assert.equal((await createCmsModuleService(counted).get(model.id))?.entryCount, 1);
      assert.equal(moduleTableReads, 0);
    } finally { await close(); }
  });

  it("reads the site record once when module lists share a cache", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const cache = memoryCache();
      let configReads = 0;
      const counted = new Proxy(database, {
        get(target, prop, receiver) {
          if (prop === "prepare") {
            return (sql: string) => {
              if (/\bfrom\s+"?config_records"?\b/i.test(sql)) configReads += 1;
              return target.prepare(sql);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as Database;
      const modules = createCmsModuleService(counted, { cache });
      assert.equal((await modules.list(site.id, {})).total, 0);
      assert.ok(configReads > 0);
      configReads = 0;
      assert.equal((await modules.list(site.id, {})).total, 0);
      assert.equal(configReads, 0);
    } finally { await close(); }
  });

  it("creates the module with its own properties", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const modules = createCmsModuleService(database);
      const module = await modules.create(site.id, { key: "product", name: "Product", type: "model" });
      assert.deepEqual((await database.prepare("select properties_json from cms_modules where id=?").bind(module.id).all()).results, [{ properties_json: "{}" }]);
      database.execute("create trigger reject_module_fields before insert on cms_modules begin select raise(abort, 'module fields rejected'); end;");
      await assert.rejects(() => modules.create(site.id, { key: "failed", name: "Failed", type: "model" }), /module fields rejected/);
      assert.equal(await database.prepare("select 1 from cms_modules where key='failed'").first(), null);
    } finally { await close(); }
  });

  it("reads and saves fixed entry fields through the admin contract", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
      const module = await createCmsModuleService(database).create(site.id, { key: "article", name: "Article", type: "model" });
      await installEntityFixture(database, module.id, { key: module.key, moduleProperties: [{ key: "caption", type: "text" }], entryProperties: [{ key: "title", type: "text", locale: true }] });
      const entry = await createCmsEntryService(database).create(module.id, {});
      const translation = memoryTranslation();
      const saved = await saveFixedValues(entryRouteContext(database, { body: { ownerType: "siteModuleEntry", ownerId: entry.id, expectedRevision: 1, values: { title: "Hello" } } }, translation));
      assert.equal(saved.status, 200);
      assert.deepEqual((await translation.readSource(`cms.field.owner.siteModuleEntry.${entry.id}`))?.source, { title: "Hello" });
      const synced = await database.prepare("select translation_generation,translation_applied from cms_entry_article where id=?").bind(entry.id).first<{ translation_generation: number; translation_applied: number }>();
      assert.equal(synced?.translation_generation, synced?.translation_applied);
      assert.ok((synced?.translation_generation ?? 0) > 0);
      const read = await readFixedValues(entryRouteContext(database, { query: { ownerType: ["siteModuleEntry"], ownerId: [entry.id] } }));
      assert.deepEqual(read.data, { revision: 2, fields: { title: "Hello" } });
      const moduleSaved = await saveFixedValues(entryRouteContext(database, { body: { ownerType: "siteModule", ownerId: module.id, expectedRevision: 1, values: { caption: "Articles" } } }));
      assert.equal(moduleSaved.status, 200);
      const moduleRead = await readFixedValues(entryRouteContext(database, { query: { ownerType: ["siteModule"], ownerId: [module.id] } }));
      assert.deepEqual(moduleRead.data, { revision: 2, fields: { caption: "Articles" } });
      const listedDefinitions = await listAdminMetaDefinitions(entryRouteContext(database, { query: { ownerType: ["siteModule"], ownerId: [module.id], page: ["1"], pageSize: ["10"] } }));
      assert.equal(listedDefinitions.data.total, 2);
      assert.deepEqual(listedDefinitions.data.items.map((item: { key: string }) => item.key).sort(), ["caption", "title"]);
      await installSiteFieldsFixture(database, [{ key: "tagline", type: "text" }]);
      const siteRead = await readFixedValues(entryRouteContext(database, { query: { ownerType: ["site"], ownerId: [site.id] } }));
      assert.deepEqual(siteRead.data, { revision: 1, fields: {} });
      const siteSaved = await saveFixedValues(entryRouteContext(database, { body: { ownerType: "site", ownerId: site.id, expectedRevision: 1, values: { tagline: "New" } } }));
      assert.deepEqual(siteSaved.data, { revision: 2 });
      await assert.rejects(() => saveFixedValues(entryRouteContext(database, { body: { ownerType: "siteModuleEntry", ownerId: entry.id, expectedRevision: 2, values: { unknown: "stale" } } })), /Unknown/);
      const failing = memoryTranslation();
      failing.submit = async () => { throw new Error("submit failed"); };
      const retried = await saveFixedValues(entryRouteContext(database, { body: { ownerType: "siteModuleEntry", ownerId: entry.id, expectedRevision: 2, values: { title: "Again" } } }, failing));
      assert.equal(retried.status, 200);
      const pending = await database.prepare("select translation_generation,translation_applied from cms_entry_article where id=?").bind(entry.id).first<{ translation_generation: number; translation_applied: number }>();
      assert.notEqual(pending?.translation_generation, pending?.translation_applied);
    } finally { await close(); }
  });
  it("replays entry creation without duplicate entries or orphaned pages", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
      const modules = createCmsModuleService(database);
      const pageModule = await modules.create(site.id, { key: "items", name: "Items", type: "page", routePrefix: "/items" });
      await installEntityFixture(database, pageModule.id, { key: pageModule.key });
      const modelModule = await modules.create(site.id, { key: "stock", name: "Stock", type: "model" });
      await installEntityFixture(database, modelModule.id, { key: modelModule.key });
      const entries = createCmsEntryService(database);
      const requestId = crypto.randomUUID(), input = { requestId, status: "active", page: { routeKey: "shirt", templateKey: "product" } };
      const attempts = await Promise.all([entries.create(pageModule.id, input), entries.create(pageModule.id, input)]);
      assert.equal(attempts[0]!.id, requestId);
      assert.equal(attempts[1]!.id, requestId);
      assert.equal(attempts[0]!.page?.id, attempts[1]!.page?.id);
      assert.equal((await database.prepare("select count(*) as total from cms_pages where module_id=?").bind(pageModule.id).first<{ total: number }>())?.total, 1);
      await assert.rejects(() => entries.create(pageModule.id, { ...input, page: { routeKey: "other", templateKey: "product" } }), /request id already used/);
      await assert.rejects(() => entries.create(modelModule.id, { requestId }), /request id already used/);
      await assert.rejects(() => entries.create(pageModule.id, { requestId: crypto.randomUUID(), page: input.page }), /page path already exists/);
      assert.equal((await database.prepare("select count(*) as total from cms_pages where module_id=?").bind(pageModule.id).first<{ total: number }>())?.total, 1);
      const modelId = crypto.randomUUID();
      assert.equal((await entries.create(modelModule.id, { requestId: modelId })).id, modelId);
      assert.equal((await entries.create(modelModule.id, { requestId: modelId })).id, modelId);
    } finally { await close(); }
  });
  it("keeps the page module route prefix empty", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const modules = createCmsModuleService(database);
      await assert.rejects(
        () => modules.create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "/pages" }),
        /page module route prefix stays empty/,
      );
      const page = await modules.create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "" });
      assert.equal(page.routePrefix, "");
      await assert.rejects(
        () => modules.update(page.id, { expectedRevision: page.revision, routePrefix: "/pages" }),
        /page module route prefix stays empty/,
      );
      await database.prepare("update cms_modules set route_prefix=? where id=?").bind("/old", page.id).run();
      const renamed = await modules.update(page.id, { expectedRevision: page.revision, name: "Pages" });
      assert.equal(renamed.routePrefix, "");
      const notes = await modules.create(site.id, { key: "notes", name: "Notes", type: "page", routePrefix: "/notes" });
      assert.equal(notes.routePrefix, "/notes");
    } finally {
      await close();
    }
  });

  it("stores path, template, and sitemap on page entries", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const modules = createCmsModuleService(database);
      const blog = await modules.create(site.id, {
        key: "blog",
        name: "Blog",
        type: "page",
        routePrefix: "/blog",
        defaultTemplateKey: "blog.default",
        includeInSitemap: true,
      });
      await installEntityFixture(database, blog.id, { key: blog.key });
      const entries = createCmsEntryService(database);
      const news = await entries.create(blog.id, {
        page: { routeKey: "news", templateKey: "blog.news" },
      });
      await createCmsSeoService(database).savePage(news.page!.id, { includeInSitemap: false, noindex: false, content: null });
      const excluded = await entries.get(news.id);
      assert.equal(excluded?.page?.routeKey, "/news");
      assert.equal(excluded?.page?.fullPath, "/blog/news");
      assert.equal(excluded?.page?.templateKey, "blog.news");
      assert.equal(excluded?.page?.includeInSitemap, false);
      assert.equal(news.page?.status, "active");
      assert.equal(news.page?.remark, null);
      assert.equal((await entries.query(blog.id, {})).items[0]?.page?.fullPath, "/blog/news");
      assert.deepEqual(
        (await entries.query(blog.id, { filters: [{ field: "pagePath", operator: "contains", value: "/blog/news" }] })).items.map((item) => item.id),
        [news.id],
      );
      assert.deepEqual(
        (await entries.query(blog.id, { filters: [{ field: "pagePath", operator: "contains", value: "/BLOG/NEWS" }] })).items.map((item) => item.id),
        [news.id],
      );
      assert.deepEqual(
        (await entries.query(blog.id, { filters: [{ field: "includeInSitemap", operator: "eq", value: false }] })).items.map((item) => item.id),
        [news.id],
      );
      assert.deepEqual(
        (await entries.query(blog.id, { filters: [{ field: "includeInSitemap", operator: "eq", value: true }] })).items.map((item) => item.id),
        [],
      );
      const orphanId = crypto.randomUUID();
      const now = new Date().toISOString();
      await database.prepare(
        "insert into cms_entry_blog (id, module_id, parent_entry_id, page_id, sort_order, status, revision, created_at, updated_at) values (?, ?, null, null, 0, 'active', 1, ?, ?)",
      ).bind(orphanId, blog.id, now, now).run();
      assert.deepEqual(
        (await entries.query(blog.id, { filters: [{ field: "pagePath", operator: "contains", value: `/blog/${orphanId}` }] })).items.map((item) => item.id),
        [orphanId],
      );
      const bare = await entries.create(blog.id, {
        page: { routeKey: "", templateKey: "blog.default", includeInSitemap: true },
      });
      assert.equal(bare.page?.routeKey, `/${bare.id}`);
      assert.equal(bare.page?.fullPath, `/blog/${bare.id}`);
      const named = await entries.update(bare.id, {
        expectedRevision: bare.revision,
        page: { routeKey: "/bare-path", templateKey: "blog.default", includeInSitemap: true },
      });
      assert.equal(named.page?.routeKey, "/bare-path");
      const cleared = await entries.update(named.id, {
        expectedRevision: named.revision,
        page: { routeKey: " ", templateKey: "blog.default", includeInSitemap: true },
      });
      assert.equal(cleared.page?.routeKey, `/${cleared.id}`);
      assert.equal(cleared.page?.fullPath, `/blog/${cleared.id}`);
      assert.equal((await entries.query(blog.id, { keyword: cleared.id.slice(0, 8) })).items.some((item) => item.id === cleared.id), true);
      const copiedBare = await entries.copy(cleared.id, {});
      assert.equal(copiedBare.page?.routeKey, `/${copiedBare.id}`);
      await assert.rejects(
        () => entries.create(blog.id, {
          page: { routeKey: "/news", templateKey: "blog.news", includeInSitemap: true },
        }),
        /page path already exists/,
      );
      await assert.rejects(
        () => entries.create(blog.id, {
          page: { routeKey: "/Hello", templateKey: "blog.default", includeInSitemap: true },
        }),
        /Invalid routeKey/,
      );
      const underscored = await entries.create(blog.id, {
        page: { routeKey: "/hello_world", templateKey: "blog.default", includeInSitemap: true },
      });
      assert.equal(underscored.page?.routeKey, "/hello_world");
      assert.equal(underscored.page?.fullPath, "/blog/hello_world");
      await assert.rejects(
        () => entries.create(blog.id, {
          page: { routeKey: "/hello_", templateKey: "blog.default", includeInSitemap: true },
        }),
        /Invalid routeKey/,
      );
      await assert.rejects(() => entries.create(blog.id, {}), /Page is required/);
      await assert.rejects(
        () => entries.update(news.id, {
          expectedRevision: 99,
          page: { routeKey: "/nope", templateKey: "blog.news", includeInSitemap: true },
        }),
        /revision/,
      );
      assert.equal((await entries.get(news.id))?.page?.routeKey, "/news");
      const noted = await entries.update(news.id, {
        expectedRevision: news.revision,
        page: { routeKey: "/news", templateKey: "blog.news", includeInSitemap: false, remark: "  News draft  " },
      });
      assert.equal(noted.page?.remark, "News draft");
      assert.equal((await entries.query(blog.id, {})).items.find((item) => item.id === noted.id)?.page?.remark, "News draft");
      assert.equal((await entries.query(blog.id, { keyword: "news draft" })).items.some((item) => item.id === noted.id), true);
      assert.equal((await entries.query(blog.id, { keyword: "missing remark" })).items.some((item) => item.id === noted.id), false);
      assert.equal((await entries.resolveEditor(site.id, { entries: [{ reference: "module.blog", id: noted.id }] }))[0]?.remark, "News draft");
      await assert.rejects(
        () => entries.update(noted.id, {
          expectedRevision: noted.revision,
          page: { routeKey: "/news", templateKey: "blog.news", includeInSitemap: false, remark: "x".repeat(501) },
        }),
        /Invalid remark/,
      );
      const updated = await entries.update(noted.id, {
        expectedRevision: noted.revision,
        page: { routeKey: "/notes", templateKey: "blog.notes" },
      });
      await createCmsSeoService(database).savePage(updated.page!.id, { includeInSitemap: true, noindex: false, content: null });
      const included = await entries.get(updated.id);
      assert.equal(included?.page?.fullPath, "/blog/notes");
      assert.equal(included?.page?.templateKey, "blog.notes");
      assert.equal(included?.page?.includeInSitemap, true);
      assert.equal(included?.page?.remark, "News draft");
      const statusOnly = await entries.update(updated.id, {
        expectedRevision: updated.revision,
        status: "inactive",
      });
      assert.equal(statusOnly.page?.routeKey, "/notes");
      assert.equal(statusOnly.page?.status, "inactive");
      assert.equal(statusOnly.page?.remark, "News draft");
      assert.equal(statusOnly.status, "inactive");
      const copied = await entries.copy(statusOnly.id, {});
      assert.notEqual(copied.page?.fullPath, statusOnly.page?.fullPath);
      assert.equal(copied.page?.templateKey, "blog.notes");
      assert.equal(copied.page?.includeInSitemap, true);
      assert.equal(copied.page?.remark, "News draft");
      const spacedRemark = await entries.update(copied.id, {
        expectedRevision: copied.revision,
        page: {
          routeKey: copied.page?.routeKey ?? "",
          templateKey: "blog.notes",
          includeInSitemap: true,
          remark: "News \t draft",
        },
      });
      assert.equal(spacedRemark.page?.remark, "News \t draft");
      assert.equal((await entries.query(blog.id, { keyword: "  news   draft  " })).items.some((item) => item.id === spacedRemark.id), true);
      const clearedRemark = await entries.update(spacedRemark.id, {
        expectedRevision: spacedRemark.revision,
        page: {
          routeKey: copied.page?.routeKey ?? "",
          templateKey: "blog.notes",
          includeInSitemap: true,
          remark: null,
        },
      });
      assert.equal(clearedRemark.page?.remark, null);
      assert.equal(copied.status, "inactive");
      const pageId = statusOnly.page?.id;
      await entries.delete(statusOnly.id, statusOnly.revision);
      assert.equal(await database.prepare("select id from cms_pages where id=?").bind(pageId).first(), null);
      const barePageEntryId = crypto.randomUUID();
      const bareNow = new Date().toISOString();
      await database.prepare(
        "insert into cms_entry_blog (id, module_id, parent_entry_id, page_id, sort_order, status, revision, created_at, updated_at) values (?, ?, null, null, 0, 'active', 1, ?, ?)",
      ).bind(barePageEntryId, blog.id, bareNow, bareNow).run();
      await assert.rejects(
        () => entries.update(barePageEntryId, {
          expectedRevision: 2,
          page: { routeKey: "/late", templateKey: "blog.default", includeInSitemap: true },
        }),
        /revision conflict/,
      );
      assert.equal(Number((await database.prepare("select count(*) as count from cms_pages where route_path='/blog/late'").first<{ count: number }>())?.count ?? 0), 0);
      const attached = await entries.update(barePageEntryId, {
        expectedRevision: 1,
        page: { routeKey: "/late", templateKey: "blog.default", includeInSitemap: true },
      });
      assert.equal(attached.page?.fullPath, "/blog/late");
      const model = await modules.create(site.id, { key: "tag", name: "Tag", type: "model" });
      await installEntityFixture(database, model.id, { key: model.key });
      const tag = await entries.create(model.id, {});
      assert.equal(tag.page, null);
      await assert.rejects(
        () => entries.create(model.id, {
          page: { routeKey: "/beta", templateKey: "tag.default", includeInSitemap: true },
        }),
        /cannot declare a page/,
      );
    } finally {
      await close();
    }
  });

  it("resolves module entry title, icon, and page path without translations", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh"],
        defaultCurrency: "usd",
      });
      const modules = createCmsModuleService(database);
      const blog = await modules.create(site.id, {
        key: "blog",
        name: "Blog",
        type: "page",
        routePrefix: "/blog",
        defaultTemplateKey: "blog.default",
      });
      const note = await modules.create(site.id, { key: "note", name: "Note", type: "model" });
      await installEntityFixture(database, note.id, { key: note.key });
      await installEntityFixture(database, blog.id, { key: blog.key, entryProperties: [
        { key: "title", type: "text", summary: "title", locale: true },
        { key: "cover", type: "image", summary: "image" },
        { key: "jump", type: "link" },
      ] });
      const now = new Date().toISOString();
      const sourceId = crypto.randomUUID();
      const imageId = crypto.randomUUID();
      const linkId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
      ).bind(sourceId, "local", "Local", "local", "local", "local", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', 'active', 1, ?, ?)",
      ).bind(imageId, sourceId, "cover-file", "Cover", now, now).run();
      const linkSourceId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 1, 'active', 1, ?, ?)",
      ).bind(linkSourceId, "site-link", "Link", "site-link", "site-link", "asset-virtual", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'link', 'active', 1, ?, ?)",
      ).bind(linkId, linkSourceId, "/docs", "Docs", now, now).run();
      const dictionary = memoryTranslation();
      let listed = false;
      const translation: Translation = {
        ...dictionary,
        async list(input) {
          listed = true;
          return dictionary.list(input);
        },
      };
      const entries = createCmsEntryService(database, { translation });
      const news = await entries.create(blog.id, {
        page: { routeKey: "news", templateKey: "blog.news", includeInSitemap: true },
      });
      await saveFixedEntryValues(database, { entryId: news.id, expectedRevision: news.revision, values: { title: "Hello", cover: { reference: "asset.image", id: imageId }, jump: { reference: "asset.link", id: linkId, target: "_self" } } });


      const modelEntry = await entries.create(note.id, {});
      const missingId = crypto.randomUUID();
      assert.deepEqual(await entries.resolveEditor(site.id, { entries: [{ id: missingId }] }), []);
      const resolved = await entries.resolveEditor(site.id, {
        entries: [
          { reference: "module.blog", id: news.id, target: "_blank" },
          { reference: "module.blog", id: news.id, target: "_self" },
          { reference: "module.missing", id: news.id },
          { reference: "module.blog", id: missingId },
          { reference: "module.note", id: modelEntry.id },
        ],
      });
      assert.equal(listed, false);
      assert.deepEqual(resolved, [
        {
          reference: "module.blog",
          id: news.id,
          title: "Hello",
          image: { assetId: imageId },
          href: "/blog/news",
          link: { target: "_self", reference: "asset.link", id: linkId },
        },
        { reference: "module.note", id: modelEntry.id },
      ]);
      const byId = await entries.resolveEditor(site.id, {
        entries: [{ id: news.id }, { id: missingId }, { id: modelEntry.id }],
      });
      assert.deepEqual(byId, [
        {
          reference: "module.blog",
          id: news.id,
          title: "Hello",
          image: { assetId: imageId },
          href: "/blog/news",
          link: { target: "_self", reference: "asset.link", id: linkId },
        },
        { reference: "module.note", id: modelEntry.id },
      ]);
      await assert.rejects(
        () => entries.resolveEditor(site.id, { entries: [{ reference: "link", id: news.id, target: "_self" }] }),
        /reference/,
      );
    } finally {
      await close();
    }
  });

  it("keeps array length when only some items contain translatable text", () => {
    const schema = {
      type: "array" as const,
      items: {
        type: "object" as const,
        key: "item",
        fields: [
          { type: "text" as const, key: "title" },
          { type: "code" as const, key: "snippet" },
        ],
      },
    };
    const source = [
      { title: "Hello", snippet: { language: "ts", content: "const n = 1" } },
      { snippet: { language: "ts", content: "only" } },
    ];
    assert.deepEqual(projectTranslatableValue("array", schema, source), [{ title: "Hello" }, {}]);
    assert.equal(projectTranslatableValue("array", schema, [source[1]]), undefined);
    assert.deepEqual(mergeTranslatableValue("array", schema, source, [{ title: "\u4f60\u597d" }, {}]), [
      { title: "\u4f60\u597d", snippet: { language: "ts", content: "const n = 1" } },
      { snippet: { language: "ts", content: "only" } },
    ]);
  });

  it("keeps private model entries out of the open query and still readable by the admin query", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const modules = createCmsModuleService(database);
      const article = await modules.create(site.id, { key: "article", name: "Article", type: "model" });
      await installEntityFixture(database, article.id, { key: article.key });
      assert.equal(article.visibility, "public");
      const secret = await modules.create(site.id, { key: "secret", name: "Secret", type: "model", visibility: "private" });
      await installEntityFixture(database, secret.id, { key: secret.key });
      assert.equal(secret.visibility, "private");
      const home = await modules.create(site.id, { key: "home", name: "Home", type: "page", routePrefix: "", visibility: "private" });
      await installEntityFixture(database, home.id, { key: home.key });
      assert.equal(home.type, "page");
      assert.equal(home.visibility, "public");
      const hidden = await modules.update(article.id, { expectedRevision: article.revision, visibility: "private" });
      assert.equal(hidden.visibility, "private");
      const renamed = await modules.update(hidden.id, { expectedRevision: hidden.revision, name: "Hidden" });
      assert.equal(renamed.visibility, "private");
      const published = await modules.update(secret.id, { expectedRevision: secret.revision, type: "page", routePrefix: "secret" });
      assert.equal(published.visibility, "public");
      assert.equal(published.routePrefix, "secret");
      const restored = await modules.update(published.id, { expectedRevision: published.revision, type: "model" });
      assert.equal(restored.type, "model");
      assert.equal(restored.visibility, "public");
      assert.equal(restored.routePrefix, "");
      await assert.rejects(
        () => modules.create(site.id, { key: "bad", name: "Bad", type: "model", visibility: "hidden" }),
        /visibility/,
      );
      const entries = createCmsEntryService(database);
      const row = await entries.create(renamed.id, {});
      assert.equal((await entries.query(renamed.id, {})).items.some((item) => item.id === row.id), true);
      const cited = await resolvePublicRefs({
        database,
        host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] },
        locale: "en",
        catalog: appCms.types,
        initial: [{ reference: "module.article", id: row.id }],
      });
      const citedRecord = cited.refs.module?.article?.[0] as { id?: string } | undefined;
      assert.equal(citedRecord?.id, row.id);
      const adminQuery = await entryQuery(entryRouteContext(database, { body: { moduleId: renamed.id } }));
      assert.equal(adminQuery.type, "json");
      if (adminQuery.type === "json") {
        const data = adminQuery.data as { items: { id: string }[] };
        assert.equal(data.items.some((item) => item.id === row.id), true);
      }
      const adminSchema = await entrySchema(entryRouteContext(database, { query: { moduleId: [renamed.id] } }));
      assert.equal(adminSchema.type, "json");
      await assert.rejects(
        () => publicEntryQuery(entryRouteContext(database, { body: { moduleId: renamed.id } })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "cms_entry_option_not_found" && error.message === "CMS module not found",
      );
      await assert.rejects(
        () => publicEntrySchema(entryRouteContext(database, { query: { moduleId: [renamed.id] } })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404 && error.code === "cms_entry_option_not_found",
      );
      const publicQuery = await publicEntryQuery(entryRouteContext(database, { body: { moduleId: restored.id } }));
      assert.equal(publicQuery.type, "json");
      const publicPage = await publicEntrySchema(entryRouteContext(database, { query: { moduleId: [home.id] } }));
      assert.equal(publicPage.type, "json");
      await assert.rejects(() => assertOpenCmsModule(database, renamed.id), /not found/);
      await assertOpenCmsModule(database, restored.id);
      await assertOpenCmsModule(database, home.id);
      const open = await modules.list(site.id, { offset: 0, limit: 20, openOnly: true });
      assert.equal(open.items.some((item) => item.id === renamed.id), false);
      assert.deepEqual(open.items.map((item) => item.key).sort(), ["home", "secret"]);
      const all = await modules.list(site.id, { offset: 0, limit: 20 });
      assert.equal(all.items.some((item) => item.id === renamed.id), true);
    } finally {
      await close();
    }
  });

  it("omits private meta fields from the open entry schema and query", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const article = await createCmsModuleService(database).create(site.id, { key: "article", name: "Article", type: "model" });
      await installEntityFixture(database, article.id, { key: article.key, entryProperties: [
        { key: "title", type: "text" },
        { key: "note", type: "text", visibility: "private" },
      ] });
      const entries = createCmsEntryService(database);
      const row = await entries.create(article.id, {});
      await saveFixedEntryValues(database, { entryId: row.id, expectedRevision: row.revision, values: { title: "hello", note: "needle" } });

      const adminSchema = await entries.schema(article.id);
      assert.deepEqual(adminSchema.fields.map((field) => field.key).sort(), ["note", "title"]);
      const openSchema = await entries.schema(article.id, { openOnly: true });
      assert.deepEqual(openSchema.fields.map((field) => field.key), ["title"]);
      const adminItem = (await entries.query(article.id, {})).items.find((item) => item.id === row.id);
      assert.equal(adminItem?.fields.note, "needle");
      assert.equal(adminItem?.fields.title, "hello");
      const openItem = (await entries.query(article.id, {}, { openOnly: true })).items.find((item) => item.id === row.id);
      assert.equal(openItem?.fields.note, undefined);
      assert.equal(openItem?.fields.title, "hello");
      await assert.rejects(
        () => entries.query(article.id, { filters: [{ field: "note", operator: "contains", value: "needle" }] }, { openOnly: true }),
        /Query filter is not allowed: note.contains/,
      );
      await assert.rejects(
        () => entries.query(article.id, { sort: { field: "note", direction: "asc" } }, { openOnly: true }),
        /Query sort is not allowed: note/,
      );
      assert.equal((await entries.query(article.id, { keyword: "needle" }, { openOnly: true })).total, 0);
      assert.equal((await entries.query(article.id, { keyword: "needle" })).total, 1);
      assert.equal((await entries.query(article.id, { keyword: "hello" }, { openOnly: true })).total, 1);
      const publicSchema = await publicEntrySchema(entryRouteContext(database, { query: { moduleId: [article.id] } }));
      assert.equal(publicSchema.type, "json");
      if (publicSchema.type === "json") {
        const data = publicSchema.data as { fields: { key: string }[] };
        assert.deepEqual(data.fields.map((field) => field.key), ["title"]);
      }
      const publicQuery = await publicEntryQuery(entryRouteContext(database, { body: { moduleId: article.id, keyword: "needle" } }));
      assert.equal(publicQuery.type, "json");
      if (publicQuery.type === "json") assert.equal((publicQuery.data as { total: number }).total, 0);
      const referenced = await readFields(database, [{
        moduleId: article.id,
        ownerId: row.id,
        scope: "entry",
      }]);
      assert.equal(referenced.some((field) => field.key === "note"), false);
      assert.equal(referenced.find((field) => field.key === "title")?.value, "hello");
    } finally {
      await close();
    }
  });

  it("resolves asset refs on the public entry query", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const article = await createCmsModuleService(database).create(site.id, { key: "article", name: "Article", type: "model" });
      const now = new Date().toISOString();
      const sourceId = crypto.randomUUID();
      const imageId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
      ).bind(sourceId, "remote", "Remote", "remote-url", "remote-file", "asset-virtual", "{}", now, now).run();
      await database.prepare(
        "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', 'active', 1, ?, ?)",
      ).bind(imageId, sourceId, "https://cdn.example/cover.png", "Cover", now, now).run();
      await installEntityFixture(database, article.id, { key: article.key, entryProperties: [
        { key: "cover", type: "image" },
      ] });
      const row = await createCmsEntryService(database).create(article.id, {});
      await saveFixedEntryValues(database, { entryId: row.id, expectedRevision: row.revision, values: { cover: { reference: "asset.image", id: imageId } } });
      const queried = await publicEntryQuery(entryRouteContext(database, { body: { moduleId: article.id, requireActive: true } }));
      assert.equal(queried.type, "json");
      if (queried.type !== "json") return;
      const data = queried.data as {
        items: { fields: { cover?: { reference?: string; id?: string; url?: string } } }[];
        refs?: { asset?: { image?: { id?: string; url?: string }[] } };
        discoveredRefs?: unknown;
      };
      assert.equal(data.items[0]?.fields.cover?.reference, "asset.image");
      assert.equal(data.items[0]?.fields.cover?.id, imageId);
      assert.equal(data.items[0]?.fields.cover?.url, undefined);
      assert.equal("discoveredRefs" in data, false);
      const image = data.refs?.asset?.image?.find((item) => item.id === imageId);
      assert.equal(image?.url, "https://cdn.example/cover.png");
    } finally {
      await close();
    }
  });

  it("does not resolve a reference stored only in a json field", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "zh"],
        defaultCurrency: "usd",
      });
      const article = await createCmsModuleService(database).create(site.id, { key: "article", name: "Article", type: "model" });
      const now = new Date().toISOString();
      const sourceId = crypto.randomUUID();
      const imageId = crypto.randomUUID();
      const hiddenId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_asset_sources (id, key, label, provider_key, resource_driver_key, directory_driver_key, config_json, sort_order, status, revision, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 'active', 1, ?, ?)",
      ).bind(sourceId, "remote", "Remote", "remote-url", "remote-file", "asset-virtual", "{}", now, now).run();
      const insertAsset = database.prepare(
        "insert into cms_asset_resource_extensions (id, source_id, resource_id, title, asset_type, status, revision, created_at, updated_at) values (?, ?, ?, ?, 'image', 'active', 1, ?, ?)",
      );
      await insertAsset.bind(imageId, sourceId, "https://cdn.example/cover.png", "Cover", now, now).run();
      await insertAsset.bind(hiddenId, sourceId, "https://cdn.example/hidden.png", "Hidden", now, now).run();
      await installEntityFixture(database, article.id, { key: article.key, entryProperties: [
        { key: "cover", type: "image" },
        { key: "payload", type: "json" },
      ] });
      const row = await createCmsEntryService(database).create(article.id, {});
      await saveFixedEntryValues(database, { entryId: row.id, expectedRevision: row.revision, values: {
        cover: { reference: "asset.image", id: imageId },
        payload: { reference: "asset.image", id: hiddenId },
      } });
      for (const locale of [undefined, "zh"]) {
        const queried = await publicEntryQuery(entryRouteContext(database, { body: { moduleId: article.id, requireActive: true, ...(locale ? { locale } : {}) } }));
        assert.equal(queried.type, "json");
        if (queried.type !== "json") return;
        const data = queried.data as { refs?: { asset?: { image?: { id?: string }[] } } };
        const images = data.refs?.asset?.image ?? [];
        assert.equal(images.some((item) => item.id === imageId), true);
        assert.equal(images.some((item) => item.id === hiddenId), false);
      }
    } finally {
      await close();
    }
  });

  it("returns the published survey definition in public query refs", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const now = new Date().toISOString();
      const formId = crypto.randomUUID();
      const closedId = crypto.randomUUID();
      const structure = JSON.stringify({
        questions: [{ key: "email", type: "email", required: true, width: 2, options: [] }],
      });
      const copy = JSON.stringify({
        title: "Contact",
        questions: { email: { label: "Business Email", placeholder: "Required" } },
      });
      await database.prepare(
        "insert into survey_collection_definitions (id,key,remark,status,identity_policy,duplicate_policy,notify_email,structure_json,copy_json,created_at,updated_at) values (?,?,?,?,?,?,null,?,?,?,?)",
      ).bind(formId, "contact", "Contact", "published", "any", "unlimited", structure, copy, now, now).run();
      await database.prepare(
        "insert into survey_collection_definitions (id,key,remark,status,identity_policy,duplicate_policy,notify_email,structure_json,copy_json,created_at,updated_at) values (?,?,?,?,?,?,null,?,?,?,?)",
      ).bind(closedId, "closed", "Closed", "closed", "any", "unlimited", structure, copy, now, now).run();
      const data = await resolvePublicRefs({
        database, host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] },
        locale: "en", catalog: appCms.types,
        initial: [{ reference: "survey", id: formId }, { reference: "survey", id: closedId }],
      });
      const surveys = data.refs.survey as { id: string; title: string; kind: string; identityPolicy: string; duplicatePolicy: string; questions: { key: string; type: string; label: string; required: boolean; placeholder: string }[] }[];
      const survey = surveys.find((item) => item.id === formId);
      assert.equal(survey?.title, "Contact");
      assert.equal(survey?.kind, "collection");
      assert.equal(survey?.identityPolicy, "any");
      assert.equal(survey?.duplicatePolicy, "unlimited");
      assert.equal(survey?.questions?.[0]?.key, "email");
      assert.equal(survey?.questions?.[0]?.type, "email");
      assert.equal(survey?.questions?.[0]?.label, "Business Email");
      assert.equal(survey?.questions?.[0]?.required, true);
      assert.equal(survey?.questions?.[0]?.placeholder, "Required");
      assert.equal(surveys.some((item) => item.id === closedId), false);
    } finally {
      await close();
    }
  });

  it("searches structured text when searchable is omitted", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        defaultCurrency: "usd",
      });
      const article = await createCmsModuleService(database).create(site.id, { key: "article", name: "Article", type: "model" });
      const entries = createCmsEntryService(database);
      const cases = [
        { type: "html", value: { content: "<p>alphahtml</p>", references: [] } },
        { type: "json", value: { note: "alphajson" } },
        { type: "object", value: { title: "alphaobject" }, validation: JSON.stringify({ type: "object", fields: [{ type: "text", key: "title" }] }) },
        { type: "array", value: ["alphaarray"], validation: JSON.stringify({ type: "array", items: { type: "text" } }) },
        { type: "tree", value: [{ id: "1", title: "alphatree", children: [] }], validation: JSON.stringify({ type: "tree", fields: [{ type: "text", key: "title" }] }) },
        { type: "table", value: [["alphatable"]], validation: JSON.stringify({ type: "table", columns: ["Name"] }) },
      ] as const;
      await installEntityFixture(database, article.id, { key: article.key, entryProperties: cases.map(item => ({
        key: item.type, type: item.type, ...("validation" in item ? JSON.parse(item.validation) : {}),
      })) });
      for (const item of cases) {
        const entry = await entries.create(article.id, {});
        await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { [item.type]: item.value } });
        const found = await entries.query(article.id, { keyword: `alpha${item.type}` });
        assert.equal(found.items.some((row) => row.id === entry.id), true, item.type);
      }
    } finally {
      await close();
    }
  });

  it("keeps admin localizable and searchable whitelists aligned with service metas", async () => {
    const { cmsLocalizableValueTypeNames } = await import("@service/features/cms/contract/localizable-types.ts");
    const {
      getFieldCapabilities,
      getFieldStorage,
      localizableFieldTypes,
      fieldQueryOperators,
      searchableFieldTypes,
    } = await import("@admin/features/cms/field/lib/field-definition.ts");
    const { surveyFieldTypes } = await import("@admin/features/survey/field-types.ts");
    const { publishAppForm } = await import("@admin/features/cms/form/publish-app-form.ts");
    const unused = () => {
      throw new Error("Unused form type");
    };
    const { parseCmsReference } = await import("@admin/features/cms/contract/resource-ref.ts");
    assert.equal(parseCmsReference("survey"), undefined);
    const formCatalog = {
      valueTypeNames: new Set(surveyFieldTypes.map((field) => field.type)),
      registrations: [{
        key: "survey",
        controls: { "cms-survey": unused },
        valueTypes: {
          names: surveyFieldTypes.map((field) => field.type),
          mappers: { survey: unused, surveys: unused },
          queryFields: { survey: () => [], surveys: () => [] },
          columnResourceLabels: { resource: "survey", resolve: async () => new Map() },
          fieldTypes: surveyFieldTypes,
        },
      }],
    };
    publishAppForm(formCatalog);
    assert.deepEqual(parseCmsReference("survey"), { kind: "resource", resource: "survey", reference: "survey" });
    const { cmsFieldQueryOperatorNames } = await import("@service/features/cms/contract/field-query.ts");
    const { cmsFieldType, cmsInstalledValueNames } = await import("@service/features/cms/type-registry.ts");
    assert.deepEqual([...fieldQueryOperators], [...cmsFieldQueryOperatorNames]);
    assert.deepEqual([...localizableFieldTypes], [...cmsLocalizableValueTypeNames]);
    const plainTextTypes = cmsInstalledValueNames().filter((type) => cmsFieldType(type).plainText).sort();
    assert.deepEqual([...searchableFieldTypes].sort(), plainTextTypes);
    for (const type of cmsInstalledValueNames()) {
      const provider = cmsFieldType(type);
      const capabilities = getFieldCapabilities(type);
      const storage = getFieldStorage(type);
      assert.deepEqual([...capabilities.queryOperators], [...provider.operators], type);
      assert.equal(capabilities.sortable, provider.sortable, type);
      assert.equal(capabilities.aggregatable, provider.aggregatable, type);
      assert.equal(capabilities.localizable, provider.localizable, type);
      assert.equal(capabilities.searchable, Boolean(provider.plainText), type);
      assert.ok(storage, type);
      assert.equal(storage?.storageType, provider.storage, type);
      assert.equal(storage?.repeatable, provider.many, type);
    }
    for (const type of cmsLocalizableValueTypeNames) {
      assert.equal(cmsFieldType(type).localizable, true);
      assert.ok(cmsFieldType(type).plainText);
    }
  });
});

function entryRouteContext(
  database: Database,
  input: { query?: Readonly<Record<string, readonly string[]>>; body?: unknown },
  translation = memoryTranslation(),
) {
  const headers = new Headers();
  const fail = (status: number, code: string, message: string, details?: unknown): never =>
    throwContextFailure("test", headers, status, code, message, details);
  return testDouble<RequestContext>({
    app: testDouble<RequestContext["app"]>({
      platform: { deployment: "standalone", mode: "development", environment: {}, appName: "cms-module-test" },
      configuration: { allowedOrigins: [] },
      async database() {
        return {
          names: [], db(name) { throw new Error(`Unknown database: ${name}`); },
          prepare: database.prepare.bind(database), batch: database.batch.bind(database),
        };
      },
      async translation() {
        return translation;
      },
      async cache() {
        return memoryCache();
      },
    }),
    query: input.query ?? {},
    body: input.body,
    parse: (schema, value, part) =>
      parseRequestPart(schema, value, part, fail),
    fail,
    json,
  });
}

function memoryCache(): Cache {
  const stored = new Map<string, string>();
  return {
    async get(key) { return stored.get(key) ?? null; },
    async put(key, value) { stored.set(key, value); },
    async delete(key) { stored.delete(key); },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    async list() { return [...stored.keys()]; },
  };
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-module-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...guestTables, ...memberTables, ...surveyTables, ...chatTables, ...storageTables, ...analyticsTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function memoryTranslation(): Translation & {
  submitted: { groupKey: string; key: string }[];
  copiedSources: { fromKey: string; toKey: string }[];
  enqueued: string[];
} {
  const records = new Map<string, TranslationRecord>();
  const sources = new Map<string, { version: number; raw: string; source: JsonValue; groupKey: string }>();
  const submitted: { groupKey: string; key: string }[] = [];
  const copiedSources: { fromKey: string; toKey: string }[] = [];
  const enqueued: string[] = [];
  return {
    submitted,
    copiedSources,
    enqueued,
    async get(key, locale) {
      return records.get(`${key}\0${locale}`);
    },
    async getMany(keys, locale) {
      return Promise.all(keys.map((key) => records.get(`${key}\0${locale}`)));
    },
    async readCachedCurrent(keys) {
      return keys.map(() => undefined);
    },
    async retry() { throw new Error("unused"); },
    async getManyWithSource(keys, locale) {
      return keys.map((key) => {
        const source = sources.get(key);
        return source ? { source: { key, groupKey: source.groupKey, sourceLocale: "en", source: source.source, checksum: "", version: source.version, updatedAt: "" }, record: records.get(`${key}\0${locale}`) } : undefined;
      });
    },
    async list(input) {
      const prefixes = input.keyPrefixes ?? (input.keyPrefix ? [input.keyPrefix] : []);
      const items = [...records.values()].filter((record) => {
        if (input.locale && record.locale !== input.locale) return false;
        if (input.key && record.key !== input.key) return false;
        return !prefixes.length || prefixes.some((prefix) => record.key.startsWith(prefix));
      });
      return { items, total: items.length, page: input.page, pageSize: input.pageSize, pageCount: items.length ? 1 : 0 };
    },
    async put(input) {
      const current = records.get(`${input.key}\0${input.locale}`);
      if (current && input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
        throw new Error("Translation revision is stale");
      }
      const record = {
        key: input.key,
        locale: input.locale,
        value: input.value,
        revision: (current?.revision ?? 0) + 1,
        sourceChecksum: input.sourceChecksum ?? null,
        sourceVersion: input.sourceVersion ?? null,
        origin: input.origin ?? null,
        createdAt: "",
        updatedAt: "",
      };
      records.set(`${input.key}\0${input.locale}`, record);
      return record;
    },
    async delete(key, locale) {
      return records.delete(`${key}\0${locale}`);
    },
    async deletePrefix(prefix) {
      const previous = records.size;
      for (const key of records.keys()) if (key.startsWith(prefix)) records.delete(key);
      return previous - records.size;
    },
    async submitGuarded() { throw new Error("unused"); },
    async submitIfMissing() { throw new Error("unused"); },
    async submit(groupKey, key, value, copies?: readonly { locale: string; value: JsonValue }[]) {
      submitted.push({ groupKey, key });
      const raw = JSON.stringify(value ?? null);
      const existing = sources.get(key);
      if (!existing || existing.raw !== raw) {
        sources.set(key, {
          version: (existing?.version ?? 0) + 1,
          raw,
          source: (value ?? null) as JsonValue,
          groupKey,
        });
      }
      const stored = sources.get(key);
      for (const copy of copies ?? []) {
        const matched = [...records.values()].find((record) => record.locale === copy.locale && JSON.stringify(record.value) === JSON.stringify(copy.value));
        records.set(`${key}\0${copy.locale}`, {
          key,
          locale: copy.locale,
          value: copy.value,
          revision: 1,
          sourceChecksum: matched?.sourceChecksum ?? null,
          sourceVersion: stored?.version ?? 1,
          origin: "translated",
          createdAt: "",
          updatedAt: "",
        });
      }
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
      const stored = sources.get(key);
      if (!stored) return undefined;
      return {
        key,
        groupKey: stored.groupKey,
        sourceLocale: "en",
        updatedAt: "",
        targets: 0,
        translated: 0,
        expired: 0,
        untranslated: 0,
        version: stored.version,
        source: stored.source,
        locales: [],
      };
    },
  };
}
