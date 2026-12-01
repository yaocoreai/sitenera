import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import { cmsConfigFrom, merchantConfigKey } from "@service/features/cms/site/document.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { merchantXml } from "@service/features/cms/contract/merchant-xml.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { adaptPublicPayload } from "@platform/theme/adapt.ts";
import { renderPayload } from "@platform/theme/visitor.ts";
import { configTables } from "@service/common/config/tables.ts";
import { json, parseRequestPart, throwContextFailure, type RequestContext } from "@service/common/route/controller.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { saveMerchantTemplate } from "@service/features/cms/merchant/controller.ts";
import { createCmsMerchantService } from "@service/features/cms/merchant/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createPublicPageService, merchantFeedCacheKey } from "@service/features/cms/page/service.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { CmsValidationError } from "@service/features/cms/shared.ts";
import { createCmsSiteService, patchCmsSiteRecord } from "@service/features/cms/site/service.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";

function feedTemplate(availability: string, title = "Widget", id = "{{ entry.id }}") {
  return {
    id,
    title,
    description: "A widget",
    link: "{{ route.canonical }}",
    image_link: "https://cdn.example/widget.jpg",
    price: "12.5",
    availability,
  };
}

async function openDatabase() {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-merchant-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...analyticsTables, ...chatTables]));
  return {
    database,
    async close() {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

describe("merchant feed", () => {
  it("renders more than 100 pages within D1's parameter limit", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], localeRouting: "path", defaultCurrency: "usd", domains: [{ host: "shop.example", canonicalPolicy: "independent" }] });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)").bind(themeId, "Shop", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      const product = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "page", routePrefix: "" });
      await installEntityFixture(database, product.id, { key: "product" });
      const entries = createCmsEntryService(database);
      for (let index = 0; index < 105; index += 1) await entries.create(product.id, { page: { routeKey: `item-${index}`, templateKey: "home" } });
      await createCmsMerchantService(database).save(product.id, feedTemplate("in_stock"));
      const result = await createPublicPageService(withD1ParameterLimit(database)).get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(result.kind, "merchant");
      if (result.kind === "merchant") assert.equal(result.document.items.length, 105);
    } finally { await close(); }
  });
  it("stores merchant templates in private per-module config and removes them with their owners", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], localeRouting: "path", defaultCurrency: "usd", domains: [{ host: "shop.example", canonicalPolicy: "independent" }] });
      const modules = createCmsModuleService(database);
      const first = await modules.create(site.id, { key: "first", name: "First", type: "page", routePrefix: "" });
      const second = await modules.create(site.id, { key: "second", name: "Second", type: "page", routePrefix: "second" });
      const config = cmsConfigFrom(database);
      const merchant = createCmsMerchantService(database, config);
      for (const module of [first, second]) {
        await merchant.save(module.id, feedTemplate("in_stock", module.name));
      }
      assert.equal((await merchant.list()).length, 2);
      for (const module of [first, second]) {
        assert.equal((await config.get(merchantConfigKey(module.id)))?.visibility, "private");
        assert.deepEqual((await merchant.read(module.id))?.content, feedTemplate("in_stock", module.name));
        assert.equal(await config.getPublic(merchantConfigKey(module.id)), undefined);
      }
      const domains = await createCmsDomainService(database).list(site.id, { offset: 0, limit: 10 });
      const file = await merchant.export({ moduleId: first.id, domainId: domains.items[0]!.id, locale: "en" });
      assert.equal(file.filename, "merchant-first.xml");
      await modules.delete(second.id, second.revision);
      assert.equal(await config.get(merchantConfigKey(second.id)), undefined);
      assert.equal((await merchant.list()).length, 1);
      await merchant.delete(first.id);
      assert.deepEqual(await merchant.list(), []);
    } finally { await close(); }
  });

  it("escapes item text", () => {
    const xml = merchantXml({
      channel: { title: "Products", link: "https://shop.example/", description: "Products" },
      items: [{ title: ["A & B <C>\u0001"], id: ["sku"] }],
    });
    assert.match(xml, /<g:title>A &amp; B &lt;C&gt;<\/g:title>/);
    assert.equal(xml.includes("\u0001"), false);
  });

  it("publishes one item per sitemap-eligible entry and keeps the requested language", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en", "de"],
        localeRouting: "path",
        defaultCurrency: "usd",
        domains: [{ host: "shop.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare(
        "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
      ).bind(themeId, "Shop", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      const modules = createCmsModuleService(database);
      const product = await modules.create(site.id, { key: "product", name: "Products", type: "page", routePrefix: "" });
      await installEntityFixture(database, product.id, { key: "product" });
      const entries = createCmsEntryService(database);
      const widget = await entries.create(product.id, { page: { routeKey: "widget", templateKey: "home" } });
      const extra = await entries.create(product.id, { page: { routeKey: "extra", templateKey: "home" } });
      const hidden = await entries.create(product.id, { page: { routeKey: "secret", templateKey: "home" } });
      await createCmsSeoService(database).savePage(hidden.page!.id, { includeInSitemap: false, noindex: false, content: null });
      const pages = createPublicPageService(database);
      const merchant = createCmsMerchantService(database);
      const missing = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(missing.kind, "error");
      if (missing.kind === "error") assert.equal(missing.reason, "merchant-module");

      await merchant.save(product.id, feedTemplate("sold_out"));
      const dropped = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(dropped.kind, "merchant");
      if (dropped.kind === "merchant") assert.deepEqual(dropped.document.items, []);

      await merchant.save(product.id, feedTemplate("in_stock"));
      const english = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(english.kind, "merchant");
      if (english.kind !== "merchant") return;
      assert.equal(english.document.channel.title, "Products");
      assert.equal(english.document.channel.link, "https://shop.example/");
      assert.equal(english.document.items.length, 2);
      const englishWidget = english.document.items.find((item) => item.link?.[0] === "https://shop.example/widget");
      assert.ok(englishWidget);
      assert.equal(englishWidget.id?.[0], widget.id);
      assert.equal(englishWidget.price?.[0], "12.50 USD");
      assert.equal(englishWidget.availability?.[0], "in_stock");
      assert.equal(english.document.items.some((item) => item.link?.[0]?.endsWith("/secret")), false);

      const german = await pages.get({ host: "shop.example", path: "/de/merchant-product.xml" });
      assert.equal(german.kind, "error");
      if (german.kind === "error") {
        assert.equal(german.reason, "no-page");
        assert.equal(german.locale, "de");
      }
      const sourcePrefix = await pages.get({ host: "shop.example", path: "/en/merchant-product.xml" });
      assert.equal(sourcePrefix.kind, "redirect");
      if (sourcePrefix.kind === "redirect") assert.equal(sourcePrefix.location, "/merchant-product.xml");

      await merchant.save(product.id, feedTemplate("in_stock", "A & B <C>", "same"));
      const shared = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(shared.kind, "merchant");
      if (shared.kind === "merchant") {
        assert.equal(shared.document.items.length, 1);
        assert.equal(shared.document.items[0]?.id?.[0], "same");
        assert.equal(shared.document.items[0]?.link?.[0], "https://shop.example/extra");
      }
      const adapted = adaptPublicPayload(shared, new URL("https://shop.example/merchant-product.xml"));
      const response = await renderPayload(new Request("https://shop.example/merchant-product.xml"), {}, adapted);
      assert.ok(response instanceof Response);
      assert.equal(response.headers.get("content-type"), "application/xml; charset=utf-8");
      assert.match(await response.text(), /<g:title>A &amp; B &lt;C&gt;<\/g:title>/);

      const listed = await createCmsDomainService(database).list(site.id, { offset: 0, limit: 10 });
      const domain = listed.items.find((item) => item.host === "shop.example");
      assert.ok(domain);
      const file = await merchant.export({ moduleId: product.id, domainId: domain.id, locale: "de" });
      assert.equal(file.filename, "merchant-product.xml");
      assert.match(file.body, /https:\/\/shop\.example\/de\/extra/);

      await patchCmsSiteRecord(database, { localeRouting: "host" });
      const prefixed = await pages.get({ host: "shop.example", path: "/de/merchant-product.xml" });
      assert.equal(prefixed.kind, "error");
      const unprefixed = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(unprefixed.kind, "merchant");
      await assert.rejects(() => merchant.export({ moduleId: product.id, domainId: domain.id, locale: "de" }), CmsValidationError);
      await merchant.save(product.id, {
        ...feedTemplate("{{ entry.fields.availability }}"),
        price: "{{ entry.fields.price }}",
      });
      const missingFields = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(missingFields.kind, "merchant");
      if (missingFields.kind === "merchant") assert.deepEqual(missingFields.document.items, []);
    } finally {
      await close();
    }
  });

  it("drops the rendered merchant document after the template is saved", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        localeRouting: "path",
        defaultCurrency: "usd",
        domains: [{ host: "shop.example", canonicalPolicy: "independent" }],
      });
      const product = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "page", routePrefix: "" });
      await installEntityFixture(database, product.id, { key: "product" });
      const stored = new Map<string, string>();
      const cache = {
        async get(key: string) { return stored.get(key) ?? null; },
        async put(key: string, value: string) { stored.set(key, value); },
        async delete(key: string) { stored.delete(key); },
        async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
        async list() { return [...stored.keys()]; },
      };
      stored.set("page-document:shop.example/merchant-product.xml", "old");
      stored.set("page-document:other.example/merchant-product.xml", "other");
      stored.set("sitemap-scan:site", "{}");
      stored.set("merchant-feed:site:en:product:https://shop.example", "null");
      const headers = new Headers();
      const fail = (status: number, code: string, message: string, details?: unknown): never =>
        throwContextFailure("test", headers, status, code, message, details);
      await saveMerchantTemplate({
        app: {
          async database() { return database; },
          async cache() { return cache; },
          async config() { return cmsConfigFrom(database, cache); },
        },
        body: { moduleId: product.id, content: feedTemplate("in_stock") },
        query: {},
        parse: ((schema, value, part) => parseRequestPart(schema, value, part, fail)) satisfies RequestContext["parse"],
        fail,
        json,
      } as unknown as RequestContext);
      assert.equal(stored.has("page-document:shop.example/merchant-product.xml"), false);
      assert.equal(stored.has("page-document:other.example/merchant-product.xml"), true);
      assert.equal(stored.has("sitemap-scan:site"), false);
      assert.equal(stored.has("merchant-feed:site:en:product:https://shop.example"), false);
    } finally {
      await close();
    }
  });

  it("reuses a 60 second merchant document until that cache expires", async () => {
    const { database, close } = await openDatabase();
    try {
      const site = await createCmsSiteService(database).create({
        defaultLocale: "en",
        supportedLocales: ["en"],
        localeRouting: "path",
        defaultCurrency: "usd",
        domains: [{ host: "shop.example", canonicalPolicy: "independent" }],
      });
      const now = new Date().toISOString();
      const themeId = crypto.randomUUID();
      await database.prepare("insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)").bind(themeId, "Shop", "{}", now, now).run();
      await patchCmsSiteRecord(database, { publishedThemeId: themeId });
      const product = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "page", routePrefix: "" });
      await installEntityFixture(database, product.id, { key: "product" });
      await createCmsEntryService(database).create(product.id, { page: { routeKey: "widget", templateKey: "home" } });
      let scans = 0;
      const watched = {
        prepare(query: string) {
          if (query.includes("module.fixed_schema_json as fixed_schema_json")) scans += 1;
          return database.prepare(query);
        },
        batch(statements: Parameters<typeof database.batch>[0]) { return database.batch(statements); },
      };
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
      const pages = createPublicPageService(watched, cache);
      const [first, second] = await Promise.all([
        pages.get({ host: "shop.example", path: "/merchant-product.xml" }),
        pages.get({ host: "shop.example", path: "/merchant-product.xml" }),
      ]);
      assert.equal(first.kind, "error");
      assert.equal(second.kind, "error");
      if (first.kind !== "error") return;
      assert.equal(first.reason, "merchant-module");
      assert.ok(first.siteId);
      assert.ok(first.locale);
      const key = merchantFeedCacheKey(first.siteId, first.locale, "product", "https://shop.example");
      assert.equal(scans, 1);
      assert.equal(stored.get(key), "null");
      assert.equal(ttls.get(key), 60);
      const merchant = createCmsMerchantService(database);
      await merchant.save(product.id, feedTemplate("in_stock", "Widget"));
      const held = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(held.kind, "error");
      assert.equal(scans, 1);
      const listed = await createCmsDomainService(database).list(site.id, { offset: 0, limit: 10 });
      const domain = listed.items.find((item) => item.host === "shop.example");
      assert.ok(domain);
      const exported = await merchant.export({ moduleId: product.id, domainId: domain.id, locale: "en" });
      assert.match(exported.body, /<g:title>Widget<\/g:title>/);
      const headers = new Headers();
      const fail = (status: number, code: string, message: string, details?: unknown): never =>
        throwContextFailure("test", headers, status, code, message, details);
      const settings = {
        app: {
          async database() { return database; },
          async cache() { return cache; },
          async config() { return cmsConfigFrom(database, cache); },
        },
        query: {},
        parse: ((schema, value, part) => parseRequestPart(schema, value, part, fail)) satisfies RequestContext["parse"],
        fail,
        json,
      } as unknown as RequestContext;
      await saveMerchantTemplate({ ...settings, body: { moduleId: product.id, content: feedTemplate("in_stock", "Widget") } });
      assert.equal(stored.has(key), false);
      const opened = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      assert.equal(opened.kind, "merchant");
      if (opened.kind === "merchant") assert.equal(opened.document.items[0]?.title?.[0], "Widget");
      await merchant.save(product.id, feedTemplate("in_stock", "Fresh"));
      const stale = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      if (stale.kind === "merchant") assert.equal(stale.document.items[0]?.title?.[0], "Widget");
      await saveMerchantTemplate({ ...settings, body: { moduleId: product.id, content: feedTemplate("in_stock", "Fresh") } });
      assert.equal(stored.has(key), false);
      const published = await pages.get({ host: "shop.example", path: "/merchant-product.xml" });
      if (published.kind === "merchant") assert.equal(published.document.items[0]?.title?.[0], "Fresh");
      const refreshed = await merchant.export({ moduleId: product.id, domainId: domain.id, locale: "en" });
      assert.match(refreshed.body, /<g:title>Fresh<\/g:title>/);
    } finally {
      await close();
    }
  });
});
