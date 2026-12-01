import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import { reconcileCmsTranslationSources } from "@service/features/cms/translation-sources.ts";
import { defineSiteManifest, defineSiteManifestProperties, type ManifestProperty } from "@platform/theme/manifest.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { forgetConfigRecords } from "@service/common/config/service.ts";
import { configTables } from "@service/common/config/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { entryDocumentGenerationKey } from "@platform/http/cache-control.ts";
import { documentCacheKey } from "@platform/theme/document-cache.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import { createCmsSeoService } from "@service/features/cms/seo/service.ts";
import { guestTables } from "@service/features/guest/tables.ts";
import { memberTables } from "@service/features/member/tables.ts";
import { adminTables } from "@service/features/admin/tables.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { syncEntityEntryTranslation } from "@service/features/cms/entry/entity-translation-sync.ts";
import { createCmsSiteFileService } from "@service/features/cms/file/service.ts";
import { createCmsInjectionService } from "@service/features/cms/injection/service.ts";
import { createCmsRedirectService } from "@service/features/cms/redirect/service.ts";
import { installEntityFixture, installResetFixture } from "./cms-entity-fixture.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { cmsConfigFrom, cmsSiteOwnerId, cmsSyncCleanupConfigKey, siteTranslationGroup } from "@service/features/cms/site/document.ts";
import { ownerTranslationKey } from "@service/features/cms/field/owner-translation.ts";
import { createCmsSiteService, discardCmsSite } from "@service/features/cms/site/service.ts";
import { readSiteFields, saveSiteFields } from "@service/features/cms/site/fields.ts";
import { createCmsThemeService, ensureDefaultTemplates } from "@service/features/cms/theme/service.ts";
import { layoutDetailBase, pageDetailBase, templateDetailBase, templateTranslationPrefix } from "@service/features/cms/theme/details.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { translationTables } from "@service/common/translation/tables.ts";
import type { Translation } from "@service/common/translation/contracts.ts";
import { publicRoutePathSql } from "@service/features/cms/public-path.ts";
import { createPublicPageService, seoModuleCatalogKey } from "@service/features/cms/page/service.ts";
import { readPageRecord } from "@service/features/cms/page/record-cache.ts";
import { applyThemeInstall, assertInstallableTheme, ensureThemeHomePage, pruneThemeInstall, syncCmsTheme } from "@service/features/cms/sync/service.ts";
import { parseThemeInstallDefinition } from "@service/features/cms/sync/setting.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { InstallAlreadyConfigured, InstallValidationError } from "@service/features/install/errors.ts";
import { createInstall, ensureInstalledSiteRecords, installHomeModule, rollbackInstallSite } from "@service/features/install/service.ts";
import { installValidator } from "@service/features/install/validator.ts";
import manifest from "@theme/manifest.ts";

const themeManifest = parseThemeInstallDefinition({ ...manifest, templateSeeds: manifest.templates });
const resetTranslation = { async clear() {} } as unknown as Translation;

test("install baselines create site SEO, consent, manifest, files, injection, and sample redirects", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-baseline-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  try {
    await installResetFixture(database);
    const site = await createCmsSiteService(database).create({
      remark: "Blog",
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    await ensureInstalledSiteRecords(database, site.id);
    const firstFiles = await readInstalledFiles(database);
    const firstInjection = await readInstalledInjection(database, site.id);
    const firstRedirects = await readInstalledRedirects(database);
    await ensureInstalledSiteRecords(database, site.id);
    const seo = await database.prepare("select count(*) as count from config_records where key = 'cms.site.seo' and deleted_at is null").first<{ count: number }>();
    const consent = await database.prepare("select count(*) as count from config_records where key = 'cms.site.consent' and deleted_at is null").first<{ count: number }>();
    const manifest = await database.prepare("select count(*) as count from config_records where key = 'cms.site.manifest' and deleted_at is null").first<{ count: number }>();
    assert.equal(Number(seo?.count), 1);
    assert.equal(Number(consent?.count), 1);
    assert.equal(Number(manifest?.count), 1);
    const consentBody = await database.prepare("select value_raw from config_records where key = 'cms.site.consent' and deleted_at is null").first<{ value_raw: string }>();
    const installedConsent = JSON.parse(String(consentBody?.value_raw)) as { maxAgeDays?: number; messages?: unknown };
    assert.equal(installedConsent.maxAgeDays, 180);
    assert.equal(installedConsent.messages, undefined);
    const files = await readInstalledFiles(database);
    assert.deepEqual(files.map((file) => file.path), ["/llms.txt"]);
    assert.deepEqual(files.map((file) => file.id), firstFiles.map((file) => file.id));
    assert.deepEqual(files.map((file) => file.domain_id), [null]);
    assert.deepEqual(files.map((file) => file.content_type), ["text/plain; charset=utf-8"]);
    assert.equal(JSON.parse(files[0]?.content_json ?? "").text, "# Blog\n");
    const injection = await readInstalledInjection(database, site.id);
    assert.equal(injection.id, firstInjection.id);
    assert.equal(injection.domainId, null);
    assert.equal(injection.status, "active");
    assert.equal(injection.remark, "Blog");
    assert.deepEqual(injection.requiredConsent, []);
    assert.deepEqual(injection.subscriptions, []);
    assert.deepEqual(injection.snippets, [{ placement: "head-end", code: "<script></script>", sandbox: false }]);
    assert.equal(await countInjectionRecords(database), 1);
    const redirects = await readInstalledRedirects(database);
    assert.deepEqual(redirects.map((item) => item.id), firstRedirects.map((item) => item.id));
    assert.deepEqual(
      redirects.map((item) => ({ host: item.host, fromPath: item.fromPath, toPath: item.toPath, statusCode: item.statusCode, remark: item.remark })),
      [
        { host: null, fromPath: "/old", toPath: "/", statusCode: 302, remark: "Demo" },
      ],
    );
    await rollbackInstallSite(database, site.id, resetTranslation);
    assert.equal(await createCmsSiteService(database).get(site.id), undefined);
    assert.equal(Number((await database.prepare("select count(*) as count from config_records where key = 'cms.site.seo' and deleted_at is null").first<{ count: number }>())?.count), 0);
    assert.equal(Number((await database.prepare("select count(*) as count from config_records where key = 'cms.site.manifest' and deleted_at is null").first<{ count: number }>())?.count), 0);
    assert.equal(Number((await database.prepare("select count(*) as count from cms_files").first<{ count: number }>())?.count), 0);
    assert.equal(await countInjectionRecords(database), 0);
    assert.equal(await countRedirectRecords(database), 0);

    const named = await createCmsSiteService(database).create({
      remark: "Blog  name",
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
      domains: [
        { host: "a.example", canonicalPolicy: "alias", redirectTo: "https://z.example/", redirectStatusCode: 301 },
        { host: "z.example", canonicalPolicy: "independent" },
        { host: "m.example", canonicalPolicy: "independent" },
      ],
    });
    await ensureInstalledSiteRecords(database, named.id);
    const namedFiles = await readInstalledFiles(database);
    assert.equal(JSON.parse(namedFiles.find((file) => file.path === "/llms.txt")?.content_json ?? "").text, "# Blog name\n");
    const namedSeo = await database.prepare("select value_raw from config_records where key = 'cms.site.seo' and deleted_at is null").first<{ value_raw: string }>();
    const namedSeoDocument = JSON.parse(namedSeo?.value_raw ?? "") as { robotsTxt?: string; content?: { keywords?: string; icons?: unknown; jsonLd?: { "@type"?: string }[] } };
    assert.equal(namedSeoDocument.robotsTxt, "User-agent: *\nAllow: /\n");
    assert.equal(namedSeoDocument.content?.keywords, "{{ seo.fields.keywords | keywords }}");
    assert.equal(namedSeoDocument.content?.jsonLd?.[0]?.["@type"], "WebPage");
    assert.equal(namedSeoDocument.content?.icons, undefined);
    assert.equal((await readInstalledInjection(database, named.id)).remark, "Blog name");
    await rollbackInstallSite(database, named.id, resetTranslation);

    const custom = await createCmsSiteService(database).create({
      remark: "   ",
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    await createCmsSiteFileService(database).create(custom.id, {
      path: "/robots.txt",
      contentType: "text/plain",
      content: { type: "text", text: "custom\n" },
    });
    await createCmsInjectionService(database).create(custom.id, {
      remark: "Custom",
      snippets: [{ placement: "body-end", code: "<script>custom()</script>" }],
      requiredConsent: ["analytics"],
    });
    await createCmsRedirectService(database).create(custom.id, {
      fromPath: "/old",
      toPath: "/kept",
      statusCode: 302,
      remark: "Custom",
    });
    await ensureInstalledSiteRecords(database, custom.id);
    await ensureInstalledSiteRecords(database, custom.id);
    const customFiles = await readInstalledFiles(database);
    assert.equal(customFiles.length, 2);
    assert.equal(JSON.parse(customFiles.find((file) => file.path === "/robots.txt")?.content_json ?? "").text, "custom\n");
    assert.equal(JSON.parse(customFiles.find((file) => file.path === "/llms.txt")?.content_json ?? "").text, "# Site\n");
    const customInjection = await readInstalledInjection(database, custom.id);
    assert.equal(customInjection.remark, "Custom");
    assert.deepEqual(customInjection.snippets, [{ placement: "body-end", code: "<script>custom()</script>", sandbox: false }]);
    assert.deepEqual(customInjection.requiredConsent, ["analytics"]);
    assert.equal(await countInjectionRecords(database), 1);
    const customRedirects = await readInstalledRedirects(database);
    assert.deepEqual(
      customRedirects.map((item) => ({ fromPath: item.fromPath, toPath: item.toPath, statusCode: item.statusCode, remark: item.remark })),
      [
        { fromPath: "/old", toPath: "/kept", statusCode: 302, remark: "Custom" },
      ],
    );
    await rollbackInstallSite(database, custom.id, resetTranslation);
    assert.equal(Number((await database.prepare("select count(*) as count from cms_files").first<{ count: number }>())?.count), 0);
    assert.equal(await countInjectionRecords(database), 0);
    assert.equal(await countRedirectRecords(database), 0);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("theme manifest validates fields inside recursively nested array items", () => {
  const name = { key: "name", label: "Name", type: "text" };
  const property = (fields: typeof name[]) => ({ key: "groups", label: "Groups", type: "array", items: { type: "array", items: { type: "object", fields } } });
  const valid = [property([name])] satisfies readonly ManifestProperty[];
  assert.deepEqual(defineSiteManifestProperties(valid), valid);
  assert.throws(() => defineSiteManifestProperties([property([name, name])]), /duplicate property key: properties.groups.items.items.name/);
});

test("both manifest entry points resolve nested module references across all owners", () => {
  const field = { key: "groups", label: "Groups", type: "tree", fields: [
    { key: "links", label: "Links", type: "array", items: { type: "module", reference: "tag" } },
  ] };
  const target = { key: "tag", name: "Tag", kind: "model" as const };
  for (const owner of ["site", "moduleProperties", "entryProperties"] as const) {
    const article = { key: "article", name: "Article", kind: "model" as const, ...(owner === "site" ? {} : { [owner]: [field] }) };
    const manifest = {
      package: { key: "test", name: "Test", version: "1" },
      site: { properties: owner === "site" ? [field] : [] },
      modules: [article, target],
    };
    for (const validate of [defineSiteManifest, assertInstallableTheme]) {
      assert.doesNotThrow(() => validate(manifest));
      assert.throws(() => validate({ ...manifest, modules: [article] }), /(?:site|article)\.groups\.links\.items -> tag/);
    }
  }
});

test("theme install rejects a manifest the CMS cannot store", async () => {
  const database = {} as Database;
  await assert.rejects(
    () => applyThemeInstall(database, "site", {
      modules: [{ key: "notes", name: "Notes", routePrefix: "/en-us", templateKey: "notes" }],
    }),
    /Invalid route prefix: notes/,
  );
  await assert.rejects(
    () => applyThemeInstall(database, "site", {
      templates: [{ key: "page", instanceKey: "page", label: "Page" }],
      modules: [{ key: "page", name: "Page", routePrefix: "/pages", templateKey: "page" }],
    }),
    /page module route prefix stays empty/,
  );
  await assert.rejects(
    () => applyThemeInstall(database, "site", {
      modules: [{ key: "notes", name: "Notes", routePrefix: "", visibility: "private" }],
    }),
    /Page module visibility must be public: notes/,
  );
  await assert.rejects(
    () => applyThemeInstall(database, "site", {
      templates: [{ key: "notes", instanceKey: "notes", label: "Notes" }],
      modules: [{ key: "notes", name: "Notes", routePrefix: "/notes", templateKey: "notes", entryProperties: [{ key: "publishedAt", label: "Published", type: "datetime" }] }],
    }),
    /Invalid or duplicate property key: notes.publishedAt/,
  );
});

test("failed install rolls back the host and pagination SEO, and retry preserves subsequent SEO edits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-rollback-host-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...adminTables, ...translationTables, ...memberTables, ...guestTables, ...cmsTables, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  const stored = new Map<string, string>();
  stored.set("host:shop.example", "{\"siteId\":\"site\"}");
  stored.set("host:other.example", "keep");
  stored.set("page-document:shop.example/", "old");
  const cache = {
    get: async (key: string) => stored.get(key) ?? null,
    put: async (key: string, value: string) => { stored.set(key, value); },
    delete: async (key: string) => { stored.delete(key); },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    list: async () => [...stored.keys()],
  };
  const translation = createTranslationService({ database, cache });
  const app = {
    database: async () => database,
    config: async () => cmsConfigFrom(database),
    crypto: async () => ({ hashPassword: async () => "hash" }),
    translation: async () => translation,
    cache: async () => cache,
  } as never;
  try {
    await assert.rejects(() => createInstall(app, {
      ...installInput({ modules: [{ key: "page", name: "Page", kind: "page", routePrefix: "" }] }),
      siteHost: "shop.example",
      theme: {
        templates: [{ key: "page", instanceKey: "page", label: "Page" }],
        modules: [{ key: "page", name: "Page", kind: "page", routePrefix: "", templateKey: "page", visibility: "private" }],
      },
    }), /Page module visibility must be public/);
    assert.equal(stored.has("host:shop.example"), false);
    assert.equal(stored.has("page-document:shop.example/"), false);
    assert.equal(stored.get("host:other.example"), "keep");
    const key = "cms.seo.pagination";
    assert.equal(await translation.readSource(key), undefined);
    assert.equal(await cmsConfigFrom(database).get("cms.site.seo"), undefined);
    const input = { ...installInput({}), theme: undefined, defaultLocale: "ja-jp" };
    assert.equal((await createInstall(app, input)).installed, true);
    const seo = createCmsSeoService(database);
    const installed = await seo.readSite();
    const source = await translation.readSource(key);
    assert.ok(installed && source);
    assert.equal(source.sourceLocale, "ja-jp");
    assert.deepEqual(source.source, {
      title: "{{ pagination.heading }} · {{ pagination.number }}",
      description: "{{ pagination.heading }} · {{ pagination.number }} · {{ pagination.firstItemTitle }}",
    });
    assert.ok(installed.content && typeof installed.content === "object" && !Array.isArray(installed.content));
    assert.ok("pagination" in installed.content);
    assert.deepEqual(installed.content.pagination, source.source);
    const custom = { title: "\u7b2c {{ pagination.number }} \u9801", description: "{{ pagination.heading }} \u7b2c {{ pagination.number }} \u9801" };
    const edited = await seo.updateSite({ expectedRevision: installed.revision, content: { ...installed.content, pagination: custom } });
    await assert.rejects(() => createInstall(app, input), InstallAlreadyConfigured);
    await ensureInstalledSiteRecords(database, cmsSiteOwnerId);
    assert.deepEqual(await seo.readSite(), edited);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a failed initial translation declaration releases the site for installation retry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-translation-failure-"));
  const database = createSqliteDatabase(join(directory, "install.sqlite"), await loadSqliteConstructor());
  database.execute(renderSqlSchema([...adminTables, ...translationTables, ...memberTables, ...guestTables, ...cmsTables, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  const stored = new Map<string, string>();
  let failFinalCacheWrite = false;
  const cache = {
    get: async (key: string) => stored.get(key) ?? null,
    getMany: async (keys: readonly string[]) => keys.map(key => stored.get(key) ?? null),
    put: async (key: string, value: string) => {
      if (failFinalCacheWrite && key === "install") throw new Error("Installation cache unavailable");
      stored.set(key, value);
    },
    delete: async (key: string) => { stored.delete(key); },
    list: async () => [...stored.keys()],
  };
  const translation = createTranslationService({ database, cache });
  let failDeclaration = true;
  let failClear = true;
  const app = {
    database: async () => database,
    config: async () => cmsConfigFrom(database),
    crypto: async () => ({ hashPassword: async () => "hash" }),
    translation: async () => ({
      ...translation,
      async setGroupLocales(...args: Parameters<typeof translation.setGroupLocales>) {
        if (failDeclaration) throw new Error("Translation declaration unavailable");
        return translation.setGroupLocales(...args);
      },
      async clear(...args: Parameters<typeof translation.clear>) {
        if (failClear) throw new Error("Translation cleanup unavailable");
        return translation.clear(...args);
      },
    }),
    cache: async () => cache,
  } as never;
  try {
    const input = { ...installInput({}), theme: undefined };
    await assert.rejects(() => createInstall(app, input), /Translation cleanup unavailable/);
    assert.equal(await cmsConfigFrom(database).get("cms.site"), undefined);
    assert.equal(typeof (await cmsConfigFrom(database).get("cms.site.translation-reset"))?.value, "number");
    await assert.rejects(() => createInstall(app, input), /Translation cleanup unavailable/);
    failClear = false;
    await assert.rejects(() => createInstall(app, input), /Translation declaration unavailable/);
    assert.equal(await cmsConfigFrom(database).get("cms.site"), undefined);
    assert.equal(await cmsConfigFrom(database).get("cms.site.translation-reset"), undefined);
    failDeclaration = false;
    failFinalCacheWrite = true;
    await assert.rejects(() => createInstall(app, input), /Installation cache unavailable/);
    assert.equal(await cmsConfigFrom(database).get("cms.site"), undefined);
    failFinalCacheWrite = false;
    assert.equal((await createInstall(app, input)).installed, true);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("forgets site and currency config cache keys in one list", async () => {
  const stored = new Map<string, string>([
    ["config:record:cms.site", "site"],
    ["config:record:cms.site.fields", "fields"],
    ["config:public:payment.currency", "usd"],
    ["config:record:payment.currency.rate", "rate"],
    ["config:record:other", "keep"],
  ]);
  let lists = 0;
  const cache = {
    get: async (key: string) => stored.get(key) ?? null,
    put: async (key: string, value: string) => { stored.set(key, value); },
    delete: async (key: string) => { stored.delete(key); },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    list: async () => { lists += 1; return [...stored.keys()]; },
  };
  await forgetConfigRecords(cache, "cms.site", "payment.currency");
  assert.equal(lists, 1);
  assert.equal(stored.has("config:record:cms.site"), false);
  assert.equal(stored.has("config:record:cms.site.fields"), false);
  assert.equal(stored.has("config:public:payment.currency"), false);
  assert.equal(stored.has("config:record:payment.currency.rate"), false);
  assert.equal(stored.get("config:record:other"), "keep");
});

test("install requires the page module with an empty prefix and creates the home page there", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-home-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...adminTables, ...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  const blocked = {
    modules: [
      { key: "advertisement", name: "Advertisement", routePrefix: "" },
      { key: "page", name: "Page", kind: "page" as const, routePrefix: "/pages" },
    ],
  };
  const app = {
    database: async () => database,
    crypto: async () => {
      throw new Error("crypto reached");
    },
  } as never;
  try {
    for (const theme of [
      {},
      { modules: [{ key: "notes", name: "Notes", kind: "page" as const, routePrefix: "/notes" }] },
      blocked,
      { modules: [{ key: "page", name: "Page", kind: "model" as const }] },
      { modules: [{ key: "page", name: "Page", routePrefix: "" }] },
    ]) {
      await assert.rejects(
        () => createInstall(app, installInput(theme)),
        (error: unknown) => error instanceof InstallValidationError && /kind page and an empty route prefix/.test(error.message),
      );
    }
    assert.equal(await database.prepare("select id from admin_accounts").first(), null);
    const landing = { modules: [{ key: "landing", name: "Landing", kind: "page" as const, routePrefix: "" }] };
    assert.equal(installHomeModule(landing)?.key, "landing");
    await assert.rejects(() => createInstall(app, installInput(landing)), /crypto reached/);
    assert.equal(await database.prepare("select id from admin_accounts").first(), null);
    const now = new Date().toISOString();
    await database.prepare(
      "insert into admin_accounts (id, account, email, name, password_hash, status, last_login_at, created_at, updated_at) values (?, ?, null, ?, ?, 'active', null, ?, ?)",
    ).bind("admin", "owner", "Owner", "hash", now, now).run();
    await assert.rejects(() => createInstall(app, installInput(blocked)), (error: unknown) => error instanceof InstallAlreadyConfigured);

    const theme = {
      templates: [
        { key: "page", instanceKey: "page", label: "Page" },
        { key: "advertisement", instanceKey: "advertisement", label: "Advertisement" },
      ],
      modules: [
        { key: "page", name: "Page", kind: "page" as const, routePrefix: "", templateKey: "page" },
        { key: "advertisement", name: "Advertisement", kind: "page" as const, routePrefix: "", templateKey: "advertisement", sitemap: false },
      ],
    };
    assert.equal(installHomeModule(theme)?.key, "page");
    const site = await createCmsSiteService(database).create({
      remark: "Blog",
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    await createCmsThemeService(database).createInitial(site.id, site.remark ?? "");
    await applyThemeInstall(database, site.id, theme);
    await ensureDefaultTemplates(database, site.id, theme.templates);
    const modules = createCmsModuleService(database);
    const advertisement = (await modules.list(site.id, { offset: 0, limit: 20 })).items.find((item) => item.key === "advertisement");
    assert.equal(advertisement?.routePrefix, "");
    await createCmsEntryService(database).create(advertisement!.id, {
      page: { routeKey: "/", templateKey: advertisement!.defaultTemplateKey!, includeInSitemap: false },
    });
    await assert.rejects(() => ensureThemeHomePage(database, site.id, "page"), /must belong to module page/);
    const misplaced = await database.prepare("select m.key as module_key from cms_pages p join cms_modules m on m.id=p.module_id where p.route_path='/'").all<{ module_key: string }>();
    assert.deepEqual(misplaced.results.map((item) => item.module_key), ["advertisement"]);

    await discardCmsSite(database, site.id, resetTranslation);
    const next = await createCmsSiteService(database).create({
      remark: "Blog",
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    await createCmsThemeService(database).createInitial(next.id, next.remark ?? "");
    await applyThemeInstall(database, next.id, theme);
    await ensureDefaultTemplates(database, next.id, theme.templates);
    const homeKey = installHomeModule(theme)?.key;
    assert.equal(homeKey, "page");
    await ensureThemeHomePage(database, next.id, homeKey);
    await ensureThemeHomePage(database, next.id, homeKey);
    const homeRows = await database.prepare("select m.key as module_key, p.route_prefix, p.route_key, p.route_path, p.template_key from cms_pages p join cms_modules m on m.id=p.module_id").all<{ module_key: string; route_prefix: string; route_key: string; route_path: string; template_key: string }>();
    assert.equal(homeRows.results.length, 1);
    assert.equal(homeRows.results[0]?.module_key, "page");
    assert.equal(homeRows.results[0]?.route_prefix, "");
    assert.equal(homeRows.results[0]?.route_key, "/");
    assert.equal(homeRows.results[0]?.route_path, "/");
    assert.equal(homeRows.results[0]?.template_key, "page");
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("createInstall puts the home page on the first kind=page module with an empty route prefix", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-home-create-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...adminTables, ...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  const theme = {
    templates: [
      { key: "page", instanceKey: "page", label: "Page" },
      { key: "advertisement", instanceKey: "advertisement", label: "Advertisement" },
    ],
    modules: [
      { key: "page", name: "Page", kind: "page" as const, routePrefix: "", templateKey: "page" },
      { key: "advertisement", name: "Advertisement", kind: "page" as const, routePrefix: "", templateKey: "advertisement", sitemap: false },
    ],
  };
  const app = {
    database: async () => database,
    config: async () => cmsConfigFrom(database),
    crypto: async () => ({ hashPassword: async () => "hash" }),
    translation: async () => ({ setGroupLocales: async () => undefined, clear: async () => undefined, readSource: async () => undefined, submit: async () => undefined }),
    cache: async () => ({ put: async () => undefined, delete: async () => undefined, get: async () => null, getMany: async (keys: readonly string[]) => keys.map(() => null), list: async () => [] }),
  } as never;
  try {
    assert.equal(installHomeModule(theme)?.key, "page");
    assert.equal(installHomeModule(themeManifest)?.kind, "page");
    assert.equal(installHomeModule(themeManifest)?.routePrefix, "");
    const created = await createInstall(app, installInput(theme));
    assert.equal(created.installed, true);
    const homeRows = await database.prepare("select m.key as module_key, m.type as module_type, p.route_prefix, p.route_path, p.template_key from cms_pages p join cms_modules m on m.id=p.module_id").all<{ module_key: string; module_type: string; route_prefix: string; route_path: string; template_key: string }>();
    assert.equal(homeRows.results.length, 1);
    assert.equal(homeRows.results[0]?.module_key, "page");
    assert.equal(homeRows.results[0]?.module_type, "page");
    assert.equal(homeRows.results[0]?.route_prefix, "");
    assert.equal(homeRows.results[0]?.route_path, "/");
    assert.equal(homeRows.results[0]?.template_key, "page");
    assert.equal(created.account, "owner");
    const files = await database.prepare("select path, content_json from cms_files order by path").all<{ path: string; content_json: string }>();
    assert.deepEqual(files.results.map((file) => file.path), ["/llms.txt"]);
    assert.equal(JSON.parse(files.results[0]?.content_json ?? "").text, "# Primary\n");
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("createInstall keeps a structured theme property and still puts the home page on the first empty-prefix page module", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-migrate-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...adminTables, ...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  const applications = { key: "applications", label: "Applications", type: "array", items: { type: "object", fields: [{ key: "label", label: "Label", type: "text" }] } };
  const definition = {
    ...themeManifest,
    modules: [...(themeManifest.modules ?? []), { key: "product", name: "Product", kind: "model", entryProperties: [applications] }],
  };
  const parsed = installValidator.setup.parse({
    ...installInput({}),
    theme: JSON.parse(JSON.stringify(definition)),
  });
  const app = {
    database: async () => database,
    config: async () => cmsConfigFrom(database),
    crypto: async () => ({ hashPassword: async () => "hash" }),
    translation: async () => ({ setGroupLocales: async () => undefined, clear: async () => undefined, readSource: async () => undefined, submit: async () => undefined }),
    cache: async () => ({ put: async () => undefined, delete: async () => undefined, get: async () => null, getMany: async (keys: readonly string[]) => keys.map(() => null), list: async () => [] }),
  } as never;
  try {
    const read = parseThemeInstallDefinition({ ...definition, templateSeeds: definition.templates });
    const applicationsField = read.modules?.find((module) => module.key === "product")?.entryProperties?.find((property) => property.key === "applications");
    assert.equal(applicationsField?.type, "array");
    assert.equal(applicationsField?.items?.fields?.[0]?.key, "label");
    assert.equal(installHomeModule(read)?.key, "page");
    assert.equal(installHomeModule(parsed.theme!)?.key, "page");
    const created = await createInstall(app, parsed);
    assert.equal(created.installed, true);
    const home = await database.prepare("select m.key as module_key from cms_pages p join cms_modules m on m.id=p.module_id where p.route_path='/'").first<{ module_key: string }>();
    assert.equal(home?.module_key, "page");
    const model = await database.prepare("select fixed_schema_json from cms_modules where key='product'").first<{ fixed_schema_json: string }>();
    const schema = JSON.parse(model!.fixed_schema_json).entryProperties.find((field: ManifestProperty) => field.key === "applications");
    assert.equal(schema.type, "array");
    assert.equal(schema.items?.type, "object");
    assert.equal(schema.items?.fields?.[0]?.key, "label");
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

function countRedirectRecords(database: Database) {
  return database.prepare("select count(*) as count from cms_route_redirects").first<{ count: number }>().then((row) => Number(row?.count));
}

function readInstalledRedirects(database: Database) {
  return database.prepare(
    "select id, host, from_path, to_path, status_code, remark from cms_route_redirects order by from_path",
  ).all<{ id: string; host: string | null; from_path: string; to_path: string; status_code: number; remark: string | null }>().then((rows) => rows.results.map((row) => ({
    id: row.id,
    host: row.host,
    fromPath: row.from_path,
    toPath: row.to_path,
    statusCode: row.status_code,
    remark: row.remark,
  })));
}

function countInjectionRecords(database: Database) {
  return database.prepare("select count(*) as count from config_records where key like 'cms.site.injection.%' and deleted_at is null").first<{ count: number }>().then((row) => Number(row?.count));
}

async function readInstalledInjection(database: Database, siteId: string) {
  const listed = await createCmsInjectionService(database).list(siteId);
  assert.equal(listed.length, 1);
  const injection = await createCmsInjectionService(database).get(listed[0]!.id);
  assert.ok(injection);
  return injection;
}

function readInstalledFiles(database: Database) {
  return database.prepare(
    "select id, path, domain_id, content_json, content_type from cms_files order by path",
  ).all<{ id: string; path: string; domain_id: string | null; content_json: string; content_type: string | null }>().then((rows) => rows.results);
}

function installInput(theme: { modules?: readonly { key: string; name: string; kind?: "page" | "model"; routePrefix?: string; sitemap?: boolean }[] }) {
  return {
    account: "owner",
    name: "Owner",
    password: "owner-password1",
    siteName: "Primary",
    defaultLocale: "en",
    defaultCurrency: "usd",
    theme,
  };
}

test("theme install creates modules and properties, then syncs them again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-theme-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  try {
    const site = await createCmsSiteService(database).create({
      remark: "Blog",
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    const theme = await createCmsThemeService(database).createInitial(site.id, site.remark ?? "");
    const first = await applyThemeInstall(database, site.id, themeManifest);
    await ensureDefaultTemplates(database, site.id, themeManifest.templates ?? []);
    await ensureDefaultTemplates(database, site.id, themeManifest.templates ?? []);
    await ensureThemeHomePage(database, site.id);
    await ensureThemeHomePage(database, site.id);
    const homeRows = await database.prepare("select m.key as module_key, p.route_prefix, p.route_key, p.route_path, p.template_key, coalesce(seo.include_in_sitemap, 1) as include_in_sitemap, p.status from cms_pages p join cms_modules m on m.id=p.module_id join cms_entry_page e on e.page_id=p.id left join cms_seo_pages seo on seo.page_id=p.id where e.status='active'").all<{ module_key: string; route_prefix: string; route_key: string; route_path: string; template_key: string; include_in_sitemap: number; status: string }>();
    assert.equal(homeRows.results.length, 1);
    assert.equal(homeRows.results[0]?.module_key, "page");
    assert.equal(homeRows.results[0]?.route_prefix, "");
    assert.equal(homeRows.results[0]?.route_key, "/");
    assert.equal(homeRows.results[0]?.route_path, "/");
    assert.equal(homeRows.results[0]?.template_key, "page.default");
    assert.equal(Number(homeRows.results[0]?.include_in_sitemap), 1);
    assert.equal(homeRows.results[0]?.status, "active");
    const routed = await database.prepare(`select page.id from cms_pages page join cms_modules module on module.id=page.module_id join cms_entry_page entry on entry.page_id=page.id where ${publicRoutePathSql("module.route_prefix", "page.route_key")}=?`).bind("/").first<{ id: string }>();
    assert.ok(routed?.id);
    assert.equal(first.modules, manifest.modules.length);
    assert.ok(first.properties > 0);
    const modules = createCmsModuleService(database);
    const installedModules = (await modules.list(site.id, { offset: 0, limit: 20 })).items;
    await applyThemeInstall(database, site.id, {
      ...themeManifest, modules: [...(themeManifest.modules ?? []), { key: "secret", name: "Secret", kind: "model", visibility: "private" }],
    });
    assert.equal((await modules.list(site.id, { offset: 0, limit: 100 })).total, manifest.modules.length + 1);
    assert.ok(await database.prepare("select 1 from sqlite_master where type='table' and name='cms_entry_secret'").first());
    const templateKeys = await database.prepare("select key from cms_theme_templates where theme_id=? order by key").bind(theme.id).all<{ key: string }>();
    assert.deepEqual(templateKeys.results.map((item) => item.key), ["error", "page.default"]);
    const themes = createCmsThemeService(database);
    const home = await database.prepare("select p.id as page_id, p.module_id as module_id, e.id as entry_id, e.revision from cms_pages p join cms_entry_page e on e.page_id=p.id where p.route_path='/'").first<{ page_id: string; module_id: string; entry_id: string; revision: number }>();
    const savedPage = await themes.updatePageDocument({ pageId: home!.page_id, entryId: home!.entry_id, expectedRevision: Number(home!.revision), contentJson: "{\"slots\":{\"content\":[]}}" });
    assert.equal(savedPage.revision, Number(home!.revision) + 1);
    assert.equal(JSON.parse(savedPage.contentJson).slots.content.length, 0);
    const defaults = await themes.listTemplates(theme.id, 0, 20);
    const pageTemplate = defaults.items.find((item) => item.key === "page.default");
    const errorTemplate = defaults.items.find((item) => item.key === "error");
    assert.equal(errorTemplate?.name, "HTTP Error");
    await assert.rejects(() => themes.removeTemplate(errorTemplate!.id, errorTemplate!.revision), /The error template cannot be removed/);
    await assert.rejects(() => themes.removeTemplate(pageTemplate!.id, pageTemplate!.revision), /Base templates cannot be removed/);
    const updatedTemplate = await themes.updateTemplate(pageTemplate!.id, { expectedRevision: pageTemplate!.revision, contentJson: "{\"settings\":{},\"slots\":{\"main\":[]}}" });
    assert.equal(updatedTemplate.revision, pageTemplate!.revision + 1);
    const landing = await themes.createTemplate({
      themeId: theme.id, baseTemplateKey: "page.default", name: "Landing Page", sourceTemplateId: updatedTemplate.id,
    });
    assert.match(landing.key, /^page\.default\.[a-z2-7]{6}$/);
    assert.equal(landing.contentJson, updatedTemplate.contentJson);
    const secondLanding = await themes.createTemplate({
      themeId: theme.id, baseTemplateKey: "page.default", name: "Landing Page", sourceTemplateId: landing.id,
    });
    assert.notEqual(secondLanding.key, landing.key);
    const pageModule = installedModules.find((item) => item.key === "page")!;
    const entries = createCmsEntryService(database);
    await entries.create(pageModule.id, { page: { routeKey: "/template-reference", templateKey: landing.key } });
    await assert.rejects(() => themes.removeTemplate(landing.id, landing.revision), /CMS template is used by a page/);
    await database.prepare("update cms_modules set default_template_key=? where id=?").bind(secondLanding.key, pageModule.id).run();
    await assert.rejects(() => themes.removeTemplate(secondLanding.id, secondLanding.revision), /CMS template is used as a module default/);
    await database.prepare("update cms_modules set default_template_key=? where id=?").bind(pageModule.defaultTemplateKey, pageModule.id).run();
    assert.equal((await themes.removeTemplate(secondLanding.id, secondLanding.revision)).deleted, true);
    const tree = { messages: { "notice.preview": "Preview" } };
    const translating = createCmsThemeService(database);
    const themeDetail = await translating.read(theme.id);
    await translating.update(theme.id, { expectedRevision: themeDetail.revision, contentJson: themeDetail.contentJson });
    const sameTheme = await translating.update(theme.id, {
      expectedRevision: themeDetail.revision,
      contentJson: themeDetail.contentJson,
      translationJson: JSON.stringify(tree),
    });
    assert.equal(sameTheme.revision, themeDetail.revision);
    const samePage = await translating.updatePageDocument({
      pageId: home!.page_id,
      entryId: home!.entry_id,
      expectedRevision: savedPage.revision,
      contentJson: savedPage.contentJson,
      translationJson: JSON.stringify(tree),
    });
    assert.equal(samePage.revision, savedPage.revision);
    const sameTemplate = await translating.updateTemplate(pageTemplate!.id, {
      expectedRevision: updatedTemplate.revision,
      contentJson: updatedTemplate.contentJson,
      translationJson: JSON.stringify(tree),
    });
    assert.equal(sameTemplate.revision, updatedTemplate.revision);
    for (const key of [
      layoutDetailBase(site.id, theme.id),
      pageDetailBase(site.id, home!.module_id, home!.entry_id),
      templateDetailBase(site.id, theme.id, pageTemplate!.id),
    ]) {
      const saved = await database.prepare("select state, source_json from translation_source_intents where key=?")
        .bind(key).first<{ state: string; source_json: string }>();
      assert.equal(saved?.state, "pending");
      assert.deepEqual(JSON.parse(saved!.source_json), tree);
    }
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("theme sync preserves entities and resumes translation cleanup after fields are replaced", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-structure-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, ...configTables, ...storageTables, ...analyticsTables, ...chatTables, ...translationTables]));
  const gallery = { key: "gallery", label: "Gallery", type: "array", items: { type: "object", fields: [{ key: "image", label: "Image", type: "image" }] } };
  const pageModule = { key: "page", name: "Page", kind: "page" as const, routePrefix: "", templateKey: "page", entryProperties: [{ key: "title", label: "Title", type: "text", locale: true }, gallery] };
  const theme = {
    templates: [{ key: "page", instanceKey: "page", label: "Page" }],
    site: { properties: [{ key: "tagline", label: "Tagline", type: "text", locale: true }] },
    modules: [pageModule],
  };
  const stored = new Map<string, string>();
  const cache = {
    get: async (key: string) => stored.get(key) ?? null,
    put: async (key: string, value: string) => { stored.set(key, value); },
    delete: async (key: string) => { stored.delete(key); },
    async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
    list: async () => [...stored.keys()],
  };
  const translation = createTranslationService({
    cache: { async get() { return null; }, async getMany(keys) { return keys.map(() => null); }, async put() {}, async delete() {}, async list() { return []; } },
    database,
  });
  const resources = { translation, cache };
  const keptTemplate = "cms.template.site.keep";
  const sourceCount = (key: string) => database.prepare("select count(*) as count from translation_sources where key=?").bind(key).first<{ count: number }>().then((row) => row?.count ?? 0);
  const workCount = (key: string) => database.prepare("select count(*) as count from translation_work where key=?").bind(key).first<{ count: number }>().then((row) => row?.count ?? 0);
  const ownerRefs = (ownerType: string, ownerId: string) => database.prepare("select count(*) as count from cms_index_references where owner_type=? and owner_id=?").bind(ownerType, ownerId).first<{ count: number }>().then((row) => row?.count ?? 0);
  try {
    const site = await createCmsSiteService(database).create({
      remark: "Blog",
      defaultLocale: "en",
      supportedLocales: ["en", "zh"],
      defaultCurrency: "usd",
      domains: [{ host: "blog.example", canonicalPolicy: "independent" }],
    });
    await translation.setGroupLocales({ groupKey: siteTranslationGroup, sourceLocale: site.defaultLocale, locales: ["zh"] });
    await applyThemeInstall(database, site.id, theme, resources);
    const siteFields = await readSiteFields(database);
    assert.ok(siteFields);
    await saveSiteFields(database, { expectedRevision: siteFields.revision, values: { tagline: "Hello" } });
    const moduleId = (await database.prepare("select id from cms_modules where key='page'").first<{ id: string }>())?.id;
    assert.ok(moduleId);
    const now = new Date().toISOString();
    await database.prepare("insert into cms_pages (id, module_id, route_prefix, route_key, route_path, template_key, content_json, status, created_at, updated_at) values (?, ?, '', 'hello', '/hello', 'page', '{}', 'active', ?, ?)").bind("page-1", moduleId, now, now).run();
    await database.prepare("insert into cms_page_locales (page_id, locale, content_json, revision) values ('page-1', 'zh', '{}', 1)").run();
    await database.prepare("insert into cms_seo_pages (page_id, include_in_sitemap, noindex) values ('page-1', 1, 0)").run();
    await database.prepare("insert into cms_entry_page (id, module_id, page_id, sort_order, status, revision, created_at, updated_at, field_title) values (?, ?, 'page-1', 0, 'active', 1, ?, ?, ?)").bind("entry-1", moduleId, now, now, "Hello").run();
    await database.prepare("insert into cms_seo_locale_work (page_id, locale, attempt_id, state, attempt_count, next_attempt_at, updated_at) values ('page-1', 'zh', 'attempt-1', 'queued', 1, ?, ?)").bind(now, now).run();
    await database.prepare("insert into cms_index_search (owner_id, locale, field_key, position, search_text) values ('entry-1', 'en', 'title', 0, 'Hello')").run();
    await database.prepare("insert into cms_index_references (owner_type, owner_id, field_key, locale, path, resource_type, resource_id) values ('siteModuleEntry', 'entry-1', 'title', 'en', 'title', 'asset', 'asset-1')").run();
    await database.prepare("insert into cms_index_references (owner_type, owner_id, field_key, locale, path, resource_type, resource_id) values ('siteModuleEntry', 'other-1', 'title', 'en', 'title', 'module', 'entry-1')").run();
    await database.prepare("insert into cms_index_references (owner_type, owner_id, field_key, locale, path, resource_type, resource_id) values ('siteModuleEntry', 'other-1', 'cover', 'en', 'cover', 'asset', 'asset-keep')").run();
    await database.prepare("insert into cms_index_references (owner_type, owner_id, field_key, locale, path, resource_type, resource_id) values ('siteModule', ?, 'title', 'en', 'title', 'asset', 'asset-mod')").bind(moduleId).run();
    await database.prepare("insert into cms_index_references (owner_type, owner_id, field_key, locale, path, resource_type, resource_id) values ('site', 'site', 'tagline', 'en', 'tagline', 'asset', 'asset-site')").run();
    const siteKey = ownerTranslationKey("site", cmsSiteOwnerId);
    const moduleKey = ownerTranslationKey("siteModule", moduleId);
    const entryKey = ownerTranslationKey("siteModuleEntry", "entry-1");
    const pageKey = pageDetailBase(cmsSiteOwnerId, moduleId, "entry-1");
    await translation.submit(siteTranslationGroup, siteKey, { tagline: "Hello" });
    await translation.submit(siteTranslationGroup, moduleKey, { title: "Page" });
    await translation.submit(siteTranslationGroup, entryKey, { title: "Hello" });
    await translation.put({ key: entryKey, locale: "zh", value: { title: "Hello in Chinese" } });
    await translation.submit(siteTranslationGroup, pageKey, { content: "Hello" });
    await translation.submit(siteTranslationGroup, keptTemplate, { content: "Keep" });
    for (const key of ["entry:entry-1", "entry-page:page-1", "page-locale:page-1:en", "seo-page:page-1", "seo-locale:page-1:en", "seo-noindex:page-1", "link:entry-1", "asset:file-1", "template:keep", "route:blog.example/", "page-document:blog.example/", "page-document:other.example/"]) stored.set(key, "stale");
    await applyThemeInstall(database, site.id, theme, resources);
    const entityTable = () => database.prepare("select rootpage, sql from sqlite_master where type='table' and name='cms_entry_page'").first();
    const originalTable = await entityTable();
    const tree = { ...theme, modules: [{ ...pageModule, view: "tree" as const }] };
    await applyThemeInstall(database, site.id, tree, resources);
    const moduleDefinition = () => database.prepare("select fixed_schema_json, revision from cms_modules where key='page'").first<{ fixed_schema_json: string; revision: number }>();
    const view = await moduleDefinition();
    assert.equal(JSON.parse(view!.fixed_schema_json).view, "tree");
    await applyThemeInstall(database, site.id, tree, resources);
    assert.deepEqual(await moduleDefinition(), view);
    assert.deepEqual(await entityTable(), originalTable);
    const indexColumns = await database.prepare("select name, desc from pragma_index_xinfo('cms_entry_page_tree_order') where key=1 order by seqno")
      .all<{ name: string; desc: number }>();
    assert.deepEqual(indexColumns.results.map(row => [row.name, row.desc]), [
      ["parent_entry_id", 0], ["sort_order", 1], ["created_at", 0], ["id", 0],
    ]);
    const plan = await database.prepare("explain query plan select id from cms_entry_page where module_id=? and parent_entry_id is null order by sort_order desc, created_at asc, id asc limit 20").bind(moduleId).all<{ detail: string }>();
    assert.ok(plan.results.some(row => row.detail.includes("cms_entry_page_tree_order")));
    assert.ok(plan.results.every(row => !row.detail.includes("TEMP B-TREE")));
    const descendingTree = { ...theme, modules: [{ ...pageModule, view: "tree" as const, listCreatedAt: "desc" as const }] };
    await applyThemeInstall(database, site.id, descendingTree, resources);
    const descendingDefinition = await moduleDefinition();
    await database.prepare("drop index cms_entry_page_tree_status_order_desc").run();
    await applyThemeInstall(database, site.id, descendingTree, resources);
    assert.deepEqual(await moduleDefinition(), descendingDefinition);
    assert.deepEqual(await entityTable(), originalTable);
    const descendingPlan = () => database.prepare("explain query plan select id from cms_entry_page where module_id=? and parent_entry_id is null order by sort_order desc, created_at desc, id desc limit 20").bind(moduleId).all<{ detail: string }>();
    const statusPlan = await database.prepare("explain query plan select id from cms_entry_page where module_id=? and parent_entry_id is null and status=? order by sort_order desc, created_at desc, id desc limit 20").bind(moduleId, "active").all<{ detail: string }>();
    assert.ok(statusPlan.results.some(row => row.detail.includes("cms_entry_page_tree_status_order_desc") && row.detail.includes("parent_entry_id=? AND status=?")));
    assert.ok(statusPlan.results.every(row => !row.detail.includes("TEMP B-TREE")));
    assert.ok((await descendingPlan()).results.some(row => row.detail.includes("cms_entry_page_tree_order_desc")));
    await database.prepare("drop index cms_entry_page_tree_order_desc").run();
    await applyThemeInstall(database, site.id, descendingTree, resources);
    await applyThemeInstall(database, site.id, descendingTree, resources);
    assert.ok((await descendingPlan()).results.some(row => row.detail.includes("cms_entry_page_tree_order_desc")));
    assert.ok((await descendingPlan()).results.every(row => !row.detail.includes("TEMP B-TREE")));
    assert.deepEqual(await entityTable(), originalTable);
    assert.equal((await database.prepare("select id from cms_entry_page").first<{ id: string }>())?.id, "entry-1");
    const described = {
      ...theme,
      site: { properties: [{ ...theme.site.properties[0]!, description: "Site tagline" }] },
      modules: [{
        ...pageModule,
        entryProperties: [
          { key: "title", label: "Title", type: "text", locale: true, description: "Page title" },
          { ...gallery, items: { ...gallery.items, fields: [{ ...gallery.items.fields[0]!, description: "Use a square image." }] } },
        ],
      }],
    };
    await applyThemeInstall(database, site.id, described, resources);
    const currentSiteFields = await readSiteFields(database, cache);
    assert.equal(currentSiteFields?.snapshot.fields.tagline, "Hello");
    assert.equal(currentSiteFields?.snapshot.schema.fields[0]?.definition.description, "Site tagline");
    const currentModule = await database.prepare("select fixed_schema_json from cms_modules where key='page'").first<{ fixed_schema_json: string }>();
    assert.match(currentModule?.fixed_schema_json ?? "", /Use a square image\./);
    assert.equal((await database.prepare("select count(*) as count from cms_pages where id='page-1'").first<{ count: number }>())?.count, 1);
    assert.equal((await database.prepare("select count(*) as count from cms_entry_page").first<{ count: number }>())?.count, 1);
    assert.equal(await sourceCount(entryKey), 1);
    assert.equal(await ownerRefs("site", cmsSiteOwnerId), 1);
    assert.equal(stored.has("entry:entry-1"), true);
    const additive = { ...described, modules: [{ ...described.modules[0]!, entryProperties: [
      ...described.modules[0]!.entryProperties,
      { key: "published_date", label: "Publication date", type: "date" },
      { key: "weight", label: "Weight", type: "number" },
    ] }] };
    await database.prepare('alter table cms_entry_page add column field_published_date text null').run();
    await applyThemeInstall(database, site.id, additive, resources);
    await applyThemeInstall(database, site.id, additive, resources);
    const added = await database.prepare("select name,type from pragma_table_info('cms_entry_page') where name in ('field_published_date','field_weight') order by name").all<{ name: string; type: string }>();
    assert.deepEqual(added.results.map(column => [column.name, column.type]), [["field_published_date", "TEXT"], ["field_weight", "REAL"]]);
    assert.equal((await database.prepare("select field_title from cms_entry_page where id='entry-1'").first<{ field_title: string }>())?.field_title, "Hello");
    assert.equal((await database.prepare("select count(*) as count from cms_pages where id='page-1'").first<{ count: number }>())?.count, 1);
    assert.equal(await sourceCount(entryKey), 1);
    assert.equal(await ownerRefs("siteModuleEntry", "entry-1"), 1);
    const changed = { ...described, modules: [{ ...pageModule, entryProperties: [{ key: "body", label: "Body", type: "text" }] }] };
    const addOnly = { ...changed, modules: [{ ...changed.modules[0]!, name: "Renamed" }] };
    await applyThemeInstall(database, site.id, addOnly, resources, "add");
    assert.equal((await createCmsModuleService(database).get(moduleId))?.name, "Page");
    assert.equal((await database.prepare("select field_title from cms_entry_page where id='entry-1'").first<{ field_title: string }>())?.field_title, "Hello");
    await assert.rejects(
      applyThemeInstall(database, site.id, changed, {
        cache,
        translation: { ...translation, async clear() {
          await database.prepare("delete from translation_sources where key=?").bind(entryKey).run();
          throw new Error("translation unavailable");
        } },
      }),
      /translation unavailable/,
    );
    assert.equal(await sourceCount(entryKey), 0);
    assert.equal((await translation.list({ key: entryKey, page: 1, pageSize: 1 })).items.length, 1);
    await syncEntityEntryTranslation(database, translation, "page", "entry-1");
    await applyThemeInstall(database, site.id, changed, resources);
    assert.equal((await translation.list({ key: entryKey, page: 1, pageSize: 1 })).items.length, 0);
    const columns = await database.prepare("select name from pragma_table_info('cms_entry_page')").all<{ name: string }>();
    assert.equal(columns.results.some((column) => column.name === "field_title"), false);
    assert.equal(columns.results.some((column) => column.name === "field_body"), true);
    assert.equal((await database.prepare("select count(*) as count from cms_entry_page where id='entry-1' and page_id='page-1'").first<{ count: number }>())?.count, 1);
    for (const table of ["cms_pages", "cms_page_locales", "cms_seo_pages", "cms_seo_locale_work"]) {
      assert.equal((await database.prepare(`select count(*) as count from ${table}`).first<{ count: number }>())?.count, 1);
    }
    assert.equal((await database.prepare("select count(*) as count from cms_index_search where owner_id='entry-1'").first<{ count: number }>())?.count, 0);
    assert.equal(await ownerRefs("siteModuleEntry", "entry-1"), 0);
    assert.equal(await ownerRefs("siteModuleEntry", "other-1"), 2);
    assert.equal(await ownerRefs("site", cmsSiteOwnerId), 1);
    assert.equal(await sourceCount(siteKey), 1);
    assert.equal(await sourceCount(moduleKey), 1);
    assert.equal(await sourceCount(entryKey), 0);
    assert.equal(await sourceCount(pageKey), 1);
    assert.equal(await sourceCount(keptTemplate), 1);
    assert.equal(await workCount(entryKey), 0);
    for (const key of ["entry:entry-1", "entry-page:page-1", "page-locale:page-1:en", "seo-page:page-1", "seo-locale:page-1:en", "seo-noindex:page-1", "link:entry-1", "asset:file-1", "route:blog.example/", "page-document:blog.example/"]) assert.equal(stored.has(key), false, key);
    assert.equal(stored.has("template:keep"), true);
    assert.equal(stored.has("page-document:other.example/"), true);
    stored.set("config:record:cms.site.fields", "stale");
    stored.set("config:public:cms.site.fields", "stale");
    const siteChanged = { ...changed, site: { properties: [{ key: "motto", label: "Motto", type: "text" }] } };
    await applyThemeInstall(database, site.id, siteChanged, resources);
    assert.equal(await sourceCount(siteKey), 0);
    assert.equal(await ownerRefs("site", cmsSiteOwnerId), 0);
    assert.equal(await ownerRefs("siteModuleEntry", "other-1"), 2);
    assert.equal(await sourceCount(keptTemplate), 1);
    assert.equal(stored.has("config:record:cms.site.fields"), false);
    assert.equal(stored.has("config:public:cms.site.fields"), false);
    assert.equal(stored.has("template:keep"), true);
    const note = { key: "note", name: "Note", kind: "page" as const, routePrefix: "/note", templateKey: "page", entryProperties: [{ key: "title", label: "Title", type: "text", locale: true }] };
    await applyThemeInstall(database, site.id, { ...siteChanged, modules: [...siteChanged.modules, note] }, resources);
    const noteId = (await database.prepare("select id from cms_modules where key='note'").first<{ id: string }>())?.id;
    assert.ok(noteId);
    await database.prepare("insert into cms_entry_note (id, module_id, sort_order, status, revision, created_at, updated_at, field_title) values (?, ?, 0, 'active', 1, ?, ?, ?)").bind("note-1", noteId, now, now, "Note").run();
    await database.prepare("insert into cms_index_references (owner_type, owner_id, field_key, locale, path, resource_type, resource_id) values ('siteModuleEntry', 'other-1', 'note', 'en', 'note', 'module', 'note-1')").run();
    await database.prepare("insert into cms_index_search (owner_id, locale, field_key, position, search_text) values ('note-1', 'en', 'title', 0, 'Note')").run();
    const noteKey = ownerTranslationKey("siteModuleEntry", "note-1");
    await translation.submit(siteTranslationGroup, noteKey, { title: "Note" });
    await translation.submit(siteTranslationGroup, ownerTranslationKey("siteModule", noteId), { title: "Note" });
    stored.set("entry:note-1", "stale");
    stored.set("template:keep", "stale");
    await assert.rejects(pruneThemeInstall(database, site.id, siteChanged, {
      cache,
      translation: { ...translation, async clear() { throw new Error("translation unavailable"); } },
    }), /translation unavailable/);
    assert.equal(await sourceCount(noteKey), 1);
    const modules = createCmsModuleService(database);
    await assert.rejects(modules.create(site.id, { key: "note", name: "New note", type: "model" }), /cleanup is pending/);
    await pruneThemeInstall(database, site.id, siteChanged, resources);
    assert.equal(await database.prepare("select 1 from cms_modules where key='note'").first(), null);
    assert.equal(await database.prepare("select 1 from sqlite_master where type='table' and name='cms_entry_note'").first(), null);
    assert.equal((await database.prepare("select count(*) as count from cms_index_references where resource_type='module' and resource_id='note-1'").first<{ count: number }>())?.count, 0);
    assert.equal((await database.prepare("select count(*) as count from cms_index_search where owner_id='note-1'").first<{ count: number }>())?.count, 0);
    assert.equal(await ownerRefs("siteModuleEntry", "other-1"), 2);
    assert.equal(await sourceCount(noteKey), 0);
    assert.equal(await sourceCount(ownerTranslationKey("siteModule", noteId)), 0);
    assert.equal(await sourceCount(keptTemplate), 1);
    assert.equal(stored.has("entry:note-1"), false);
    assert.equal(stored.has("template:keep"), true);
    const siteWithLegacy = {
      ...siteChanged,
      site: { properties: [...siteChanged.site.properties, { key: "legacy", type: "text", label: "Legacy", locale: true }] },
    };
    await applyThemeInstall(database, site.id, siteWithLegacy, resources);
    await translation.submit(siteTranslationGroup, siteKey, { legacy: "Old" });
    await assert.rejects(applyThemeInstall(database, site.id, siteChanged, {
      cache,
      translation: { ...translation, async clear() { throw new Error("translation unavailable"); } },
    }), /translation unavailable/);
    assert.ok(await cmsConfigFrom(database).get(cmsSyncCleanupConfigKey));
    await discardCmsSite(database, site.id, translation);
    assert.equal(await cmsConfigFrom(database).get(cmsSyncCleanupConfigKey), undefined);
    assert.equal(await createCmsSiteService(database).get(site.id), undefined);
    assert.equal(await database.prepare("select 1 from sqlite_master where type='table' and name='cms_entry_page'").first(), null);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("field cleanup remains retryable when its empty module is deleted", async () => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  database.execute(renderSqlSchema([...cmsTables, ...configTables, ...storageTables, ...analyticsTables, ...chatTables, ...translationTables]));
  const cache = {
    async get() { return null; }, async getMany(keys: readonly string[]) { return keys.map(() => null); },
    async put() {}, async delete() {}, async list() { return []; },
  };
  const translation = createTranslationService({ database, cache });
  try {
    const site = await createCmsSiteService(database).create({
      defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd",
    });
    await translation.setGroupLocales({ groupKey: siteTranslationGroup, sourceLocale: "en", locales: ["zh"] });
    const page = { key: "page", name: "Page", routePrefix: "", templateKey: "page" };
    const model = { key: "notes", name: "Notes", kind: "model" as const,
      moduleProperties: [{ key: "legacy", label: "Legacy", type: "text", locale: true }] };
    const theme = { templates: [{ key: "page", instanceKey: "page", label: "Page" }], modules: [page, model] };
    await applyThemeInstall(database, site.id, theme);
    const modules = createCmsModuleService(database);
    const before = (await modules.list(site.id, {})).items.find(item => item.key === model.key)!;
    const key = ownerTranslationKey("siteModule", before.id);
    await translation.submit(siteTranslationGroup, key, { legacy: "Saved" });
    const changed = { ...theme, modules: [page, { ...model, moduleProperties: [] }] };
    await assert.rejects(applyThemeInstall(database, site.id, changed, {
      translation: { ...translation, async clear() { throw new Error("translation unavailable"); } },
    }), /translation unavailable/);
    await assert.rejects(applyThemeInstall(database, site.id, changed), /translation service is required/);
    assert.ok(await cmsConfigFrom(database).get(cmsSyncCleanupConfigKey));
    const pending = (await modules.get(before.id))!;
    await assert.rejects(modules.delete(pending.id, pending.revision), /cleanup is pending/);
    await database.prepare("delete from cms_modules where id=?").bind(before.id).run();
    await applyThemeInstall(database, site.id, { ...theme, modules: [page] }, { translation });
    assert.equal(await cmsConfigFrom(database).get(cmsSyncCleanupConfigKey), undefined);
    assert.equal(await translation.readSource(key), undefined);
    assert.equal(await database.prepare("select name from sqlite_master where name='cms_entry_notes'").first(), null);
    const replacement = await modules.create(site.id, { key: model.key, name: "Replacement", type: "model" });
    assert.notEqual(replacement.id, before.id);
  } finally { database.close(); }
});

test("first site fields publish after retrying a committed cache failure", async () => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  database.execute(renderSqlSchema([...cmsTables, ...configTables, ...storageTables, ...analyticsTables, ...chatTables, ...translationTables]));
  const values = new Map<string, string>();
  let rejectSiteRecord = false;
  const cache = {
    async get(key: string) { return values.get(key) ?? null; },
    async getMany(keys: readonly string[]) { return keys.map(key => values.get(key) ?? null); },
    async put(key: string, value: string) {
      if (rejectSiteRecord && key === "config:record:cms.site.fields") throw new Error("site record cache offline");
      values.set(key, value);
    },
    async delete(key: string) { values.delete(key); },
    async list() { return [...values.keys()]; },
  };
  try {
    const site = await createCmsSiteService(database).create({
      defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
    });
    await applyThemeInstall(database, site.id, {});
    await cmsConfigFrom(database, cache).delete("cms.site.fields");
    const theme = { site: { properties: [{ key: "name", type: "text", label: "Name" }] } };
    rejectSiteRecord = true;
    await assert.rejects(applyThemeInstall(database, site.id, theme, { cache }, "add"), /site record cache offline/);
    assert.equal((await readSiteFields(database))?.snapshot.schema.fields[0]?.key, "name");
    assert.equal(await readSiteFields(database, cache), undefined);
    rejectSiteRecord = false;
    await applyThemeInstall(database, site.id, theme, { cache }, "add");
    assert.equal((await readSiteFields(database, cache))?.snapshot.schema.fields[0]?.key, "name");
  } finally { database.close(); }
});

test("add sync retries module schema and sitemap initialization together", async () => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  database.execute(renderSqlSchema([...cmsTables, ...configTables, ...storageTables, ...analyticsTables, ...chatTables, ...translationTables]));
  try {
    const site = await createCmsSiteService(database).create({
      defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
    });
    const theme = {
      templates: [{ key: "page", instanceKey: "page", label: "Page" }],
      modules: [{ key: "page", name: "Page", routePrefix: "", templateKey: "page", sitemap: false, view: "tree" as const }],
    };
    database.execute("create trigger reject_seo before insert on cms_seo_modules begin select raise(abort, 'SEO offline'); end;");
    await assert.rejects(applyThemeInstall(database, site.id, theme, undefined, "add"), /SEO offline/);
    const schema = () => database.prepare("select fixed_schema_json from cms_modules where key='page'").first<{ fixed_schema_json: string }>();
    assert.equal((await schema())?.fixed_schema_json, "{}");
    database.execute("drop trigger reject_seo; drop index cms_entry_page_page; drop index cms_entry_page_tree_order;");
    await applyThemeInstall(database, site.id, theme, undefined, "add");
    assert.equal((await createCmsSeoService(database).listModules())[0]?.includeInSitemap, false);
    assert.equal(JSON.parse((await schema())!.fixed_schema_json).view, "tree");
    const repaired = await database.prepare("select name from sqlite_master where type='index' and name in ('cms_entry_page_page','cms_entry_page_tree_order')").all();
    assert.equal(repaired.results.length, 2);
    await applyThemeInstall(database, site.id, { ...theme, modules: [{ ...theme.modules[0]!, sitemap: true }] }, undefined, "add");
    assert.equal((await createCmsSeoService(database).listModules())[0]?.includeInSitemap, false);
  } finally { database.close(); }
});

test("replace rejects conflicting module changes before deleting a field from another module", async () => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  database.execute(renderSqlSchema([...cmsTables, ...configTables, ...storageTables, ...analyticsTables, ...chatTables, ...translationTables]));
  try {
    const site = await createCmsSiteService(database).create({
      defaultLocale: "en", supportedLocales: ["en", "fil"], defaultCurrency: "usd",
    });
    const page = { key: "page", name: "Page", routePrefix: "", templateKey: "page",
      entryProperties: [{ key: "legacy", label: "Legacy", type: "text" }] };
    const docs = { key: "docs", name: "Docs", parentKey: "news", routePrefix: "/docs", templateKey: "page" };
    const news = { key: "news", name: "News", routePrefix: "/news", templateKey: "page" };
    const theme = { templates: [{ key: "page", instanceKey: "page", label: "Page" }], modules: [page, docs, news] };
    await applyThemeInstall(database, site.id, theme);
    const modules = new Map((await createCmsModuleService(database).list(site.id, {})).items.map(module => [module.key, module.id]));
    const entries = createCmsEntryService(database);
    const parent = await entries.create(modules.get("news")!, { page: { routeKey: "/story", templateKey: "page" } });
    await entries.create(modules.get("docs")!, { parentEntryId: parent.id, page: { routeKey: "/story", templateKey: "page" } });
    await createCmsEntryService(database).create(modules.get("page")!, { page: { routeKey: "/", templateKey: "page" } });
    await database.prepare("update cms_entry_page set field_legacy='Saved'").run();
    const nextPage = { ...page, entryProperties: [] };
    await assert.rejects(applyThemeInstall(database, site.id, { ...theme, modules: [nextPage, { ...docs, routePrefix: "/news" }, news] }),
      /CMS page path already exists/);
    assert.deepEqual(await database.prepare("select field_legacy from cms_entry_page").first(), { field_legacy: "Saved" });
    await assert.rejects(applyThemeInstall(database, site.id, { ...theme, modules: [nextPage, { ...docs, routePrefix: "/fil" }, news] }),
      /Invalid routePrefix/);
    assert.deepEqual(await database.prepare("select field_legacy from cms_entry_page").first(), { field_legacy: "Saved" });
    await assert.rejects(applyThemeInstall(database, site.id, { ...theme, modules: [nextPage, { key: docs.key, name: docs.name, parentKey: news.key, kind: "model" }, news] }),
      /Module with CMS pages cannot become a model/);
    assert.deepEqual(await database.prepare("select field_legacy from cms_entry_page").first(), { field_legacy: "Saved" });
    await assert.rejects(applyThemeInstall(database, site.id, { ...theme, modules: [nextPage, { ...docs, parentKey: null }, news] }),
      /Existing entry parents do not match the new parent module/);
    assert.deepEqual(await database.prepare("select field_legacy from cms_entry_page").first(), { field_legacy: "Saved" });
  } finally { database.close(); }
});

test("theme sync invalidates rendered pages and isolates late writes from the previous generation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-install-theme-sync-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  try {
    const site = await createCmsSiteService(database).create({
      remark: "Blog",
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
      domains: [{ host: "blog.example", canonicalPolicy: "independent" }],
    });
    await createCmsThemeService(database).createInitial(site.id, site.remark ?? "");
    const stored = new Map<string, string>();
    let blockedPageKey: string | undefined;
    const cache = {
      get: async (key: string) => stored.get(key) ?? null,
      put: async (key: string, value: string) => { stored.set(key, value); },
      delete: async (key: string) => {
        if (key === blockedPageKey) throw new Error("page cache unavailable");
        stored.delete(key);
      },
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
      list: async () => [...stored.keys()],
    };
    const path = "/product/label";
    const oldGeneration = "before-theme-sync";
    const previousDocument = documentCacheKey("blog.example", path + " " + oldGeneration);
    stored.set(entryDocumentGenerationKey, oldGeneration);
    stored.set(previousDocument, "old");
    stored.set("page-document:other.example/", "other");
    stored.set(seoModuleCatalogKey(), "stale");
    await syncCmsTheme({
      database: async () => database,
      cache: async () => cache,
    } as never, { siteId: site.id, theme: themeManifest });
    assert.equal(stored.has(previousDocument), false);
    assert.equal(stored.has("page-document:other.example/"), true);
    assert.ok(Array.isArray(JSON.parse(stored.get(seoModuleCatalogKey())!)));
    const themes = createCmsThemeService(database);
    const [current] = (await themes.list(site.id)).items;
    const base = (await themes.listTemplates(current!.id, 0, 20)).items.find((item) => item.key === "page.default")!;
    const custom = await themes.createTemplate({
      themeId: current!.id, baseTemplateKey: base.key, name: "Seasonal", sourceTemplateId: base.id,
    });
    const page = (await createCmsModuleService(database).list(site.id, {})).items.find(module => module.key === "page")!;
    const entries = createCmsEntryService(database);
    const entry = await entries.create(page.id, { page: { routeKey: "/seasonal", templateKey: custom.key } });
    const pageId = entry.page!.id;
    const pageRow = () => database.prepare("select status,route_prefix,route_key,route_path,remark,content_json from cms_pages where id=?").bind(pageId).first();
    await database.prepare("update cms_pages set status='inactive', remark='Saved', content_json=? where id=?")
      .bind(JSON.stringify({ slots: { "page.main": [] } }), pageId).run();
    const before = await pageRow();
    assert.equal((await readPageRecord(database, cache, pageId))?.templateKey, custom.key);
    const oldPageCache = stored.get("page:" + pageId)!;
    const app = { database: async () => database, cache: async () => cache } as never;
    const generation = stored.get(entryDocumentGenerationKey);
    assert.ok(generation);
    assert.notEqual(generation, oldGeneration);
    stored.set(previousDocument, "late old render");
    assert.equal(stored.get(documentCacheKey("blog.example", path + " " + generation)), undefined);
    await syncCmsTheme(app, { siteId: site.id, theme: themeManifest, mode: "add" });
    assert.notEqual(stored.get(entryDocumentGenerationKey), generation);
    assert.equal(stored.has(previousDocument), false);
    assert.ok((await themes.listTemplates(current!.id, 0, 100)).items.some(item => item.id === custom.id));
    blockedPageKey = "page:" + pageId;
    await assert.rejects(syncCmsTheme(app, { siteId: site.id, theme: themeManifest, mode: "replace" }), /page cache unavailable/);
    assert.deepEqual(await pageRow(), before);
    assert.equal((await readPageRecord(database, cache, pageId))?.templateKey, custom.key);
    await assert.rejects(applyThemeInstall(database, site.id, themeManifest), /cleanup cache is required/);
    assert.ok(await cmsConfigFrom(database).get(cmsSyncCleanupConfigKey));
    blockedPageKey = undefined;
    await syncCmsTheme(app, { siteId: site.id, theme: themeManifest, mode: "replace" });
    assert.equal((await themes.listTemplates(current!.id, 0, 100)).items.some(item => item.id === custom.id), false);
    assert.deepEqual(await pageRow(), before);
    assert.equal((await entries.get(entry.id))?.page?.templateKey, "page.default");
    assert.equal((await readPageRecord(database, cache, pageId))?.templateKey, "page.default");
    stored.set("page:" + pageId, oldPageCache);
    await syncCmsTheme(app, { siteId: site.id, theme: themeManifest, mode: "replace" });
    assert.equal((await readPageRecord(database, cache, pageId))?.templateKey, "page.default");
    assert.equal((await createCmsModuleService(database).list(site.id, {})).items.length, manifest.modules.length);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("page content without slots or messages can be saved", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-page-content-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "page.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  try {
    const site = await createCmsSiteService(database).create({
      remark: "Blog",
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    const module = await createCmsModuleService(database).create(site.id, {
      key: "page",
      name: "Page",
      type: "page",
      routePrefix: "",
    });
    await installEntityFixture(database, module.id, { key: module.key });
    const entry = await createCmsEntryService(database).create(module.id, {
      page: { routeKey: "/", templateKey: "page.default", includeInSitemap: false },
    });
    const themes = createCmsThemeService(database);
    const pageId = entry.page?.id;
    if (!pageId) throw new Error("Page is missing");
    const emptyPage = await themes.updatePageDocument({
      pageId,
      entryId: entry.id,
      expectedRevision: entry.revision,
      contentJson: "{}",
    });
    assert.equal(emptyPage.revision, entry.revision);
    assert.equal(emptyPage.contentJson, "{}");
    const pageParameters = await themes.updatePageDocument({
      pageId,
      entryId: entry.id,
      expectedRevision: entry.revision,
      contentJson: "{\"settings\":{\"showStatus\":true}}",
    });
    assert.equal(pageParameters.revision, entry.revision + 1);
    assert.deepEqual(JSON.parse(pageParameters.contentJson), { settings: { showStatus: true } });
    for (const document of [
      { setting: { showStatus: true } },
      { slots: { main: ["heading"] } },
      { slots: { main: [{ key: "heading", settings: {} }] } },
      { slots: { main: [{ id: "a", key: "heading", setting: {} }] } },
      { slots: { main: [{ id: "a", key: "heading" }, { id: "a", key: "heading" }] } },
      { slots: { main: [{ id: "abc", key: "heading" }], aside: [{ id: "abc", key: "note" }] } },
    ]) {
      await assert.rejects(() => themes.updatePageDocument({
        pageId, entryId: entry.id, expectedRevision: pageParameters.revision, contentJson: JSON.stringify(document),
      }), /Invalid theme/);
    }
    await assert.rejects(
      () => themes.updatePageDocument({
        pageId,
        entryId: entry.id,
        expectedRevision: pageParameters.revision,
        contentJson: "{\"slots\":[]}",
      }),
      /Invalid contentJson/,
    );
    const current = await themes.updatePageDocument({
      pageId, entryId: entry.id, expectedRevision: pageParameters.revision,
      contentJson: JSON.stringify({ slots: { main: [{ id: "abc", key: "heading" }] } }),
    });
    await assert.rejects(() => themes.updatePageDocument({
      pageId, entryId: entry.id, expectedRevision: current.revision,
      contentJson: JSON.stringify({ slots: { main: [{ id: "1", key: "heading" }] } }),
    }), /Component IDs changed/);
    assert.equal((await themes.readPageDocument(pageId)).contentJson, current.contentJson);
    const emptied = await themes.updatePageDocument({
      pageId, entryId: entry.id, expectedRevision: current.revision,
      contentJson: JSON.stringify({ slots: { main: [] } }),
    });
    await assert.rejects(() => themes.updatePageDocument({
      pageId, entryId: entry.id, expectedRevision: emptied.revision,
      contentJson: JSON.stringify({ slots: { main: [{ id: "1", key: "heading" }] } }),
    }), /Component IDs changed/);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("publishing a draft missing a live page template leaves the published theme in place", async () => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  try {
    const site = await createCmsSiteService(database).create({
      remark: "Blog", defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
      domains: [{ host: "blog.example", canonicalPolicy: "independent" }],
    });
    const themes = createCmsThemeService(database);
    const original = await themes.createInitial(site.id, "Original");
    const manifest = {
      templates: [{ key: "page", instanceKey: "page", label: "Page" }],
      modules: [{ key: "page", kind: "page" as const, name: "Page", routePrefix: "", templateKey: "page" }],
    };
    const cache = { async get() { return null; }, async getMany(keys: readonly string[]) { return keys.map(() => null); }, async put() {}, async delete() {}, async list() { return []; } };
    const app = { database: async () => database, cache: async () => cache } as never;
    await syncCmsTheme(app, { siteId: site.id, theme: manifest });
    const draft = await themes.copy(original.id);
    const base = (await themes.listTemplates(original.id, 0, 20)).items.find(item => item.key === "page")!;
    const variant = await themes.createTemplate({ themeId: original.id, baseTemplateKey: base.key, sourceTemplateId: base.id, name: "Seasonal" });
    const module = (await createCmsModuleService(database).list(site.id, {})).items.find(item => item.key === "page")!;
    const entries = createCmsEntryService(database);
    const seasonal = await entries.create(module.id, {
      status: "active",
      page: { routeKey: "/seasonal", templateKey: variant.key },
    });
    await syncCmsTheme(app, { siteId: site.id, theme: manifest, mode: "add" });
    await assert.rejects(themes.publish(draft.id), error =>
      error instanceof Error && error.message.includes("/seasonal") && error.message.includes(variant.key),
    );
    assert.equal((await createCmsSiteService(database).get(site.id))?.publishedThemeId, original.id);
    assert.equal((await createPublicPageService(database).get({ host: "blog.example", path: "/seasonal" })).status, 200);
    const currentCopy = await themes.copy(original.id);
    assert.equal((await themes.publish(currentCopy.id)).id, currentCopy.id);
    assert.equal((await createPublicPageService(database).get({ host: "blog.example", path: "/seasonal" })).status, 200);
    await entries.update(seasonal.id, { expectedRevision: seasonal.revision, status: "inactive" });
    assert.equal((await themes.publish(draft.id)).id, draft.id);
  } finally {
    database.close();
  }
});

test("replace sync rejects a theme copy using a retired template snapshot", async () => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...storageTables, ...analyticsTables, ...chatTables]));
  try {
    const site = await createCmsSiteService(database).create({
      remark: "Blog", defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd",
    });
    const themes = createCmsThemeService(database);
    const original = await themes.createInitial(site.id, "Original");
    const manifest = {
      templates: [{ key: "page", instanceKey: "page", label: "Page" }],
      modules: [{ key: "page", kind: "page" as const, name: "Page", routePrefix: "", templateKey: "page" }],
    };
    const cache = { async get() { return null; }, async getMany(keys: readonly string[]) { return keys.map(() => null); }, async put() {}, async delete() {}, async list() { return []; } };
    const app = { database: async () => database, cache: async () => cache } as never;
    await syncCmsTheme(app, { siteId: site.id, theme: manifest });
    await themes.ensureInstance({ themeId: original.id, instanceKey: "retired", name: "Retired seed" });
    const base = (await themes.listTemplates(original.id, 0, 20)).items.find(item => item.key === "page")!;
    const custom = await themes.createTemplate({ themeId: original.id, baseTemplateKey: base.key, sourceTemplateId: base.id, name: "Seasonal" });
    const draft = await themes.copy(original.id);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let held = false;
    const copying = createCmsThemeService({
      ...database,
      async batch(statements) {
        if (!held) {
          held = true;
          entered.resolve();
          await resume.promise;
        }
        return database.batch(statements);
      },
    }).copy(original.id);
    const rejected = assert.rejects(copying, /Theme or templates changed while copying/);
    await entered.promise;
    try {
      await syncCmsTheme(app, { siteId: site.id, theme: manifest, mode: "replace" });
    } finally {
      resume.resolve();
    }
    await rejected;
    assert.equal((await themes.list(site.id)).total, 2);
    for (const theme of [original, draft, await themes.copy(original.id)]) {
      const keys = (await themes.listTemplates(theme.id, 0, 20)).items.map(item => item.key);
      assert.ok(keys.includes("page"));
      assert.ok(!keys.includes("retired") && !keys.includes(custom.key));
    }
  } finally {
    database.close();
  }
});

test("copying a theme keeps layout and template translations, and deletion clears only those keys", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-theme-translation-copy-"));
  const Sqlite = await loadSqliteConstructor();
  const database = createSqliteDatabase(join(directory, "install.sqlite"), Sqlite);
  database.execute(renderSqlSchema([...cmsTables, ...configTables, ...storageTables, ...analyticsTables, ...chatTables, ...translationTables]));
  const translation = createTranslationService({
    cache: { async get() { return null; }, async getMany(keys) { return keys.map(() => null); }, async put() {}, async delete() {}, async list() { return []; } },
    database,
  });
  try {
    const site = await createCmsSiteService(database).create({
      remark: "Blog",
      defaultLocale: "en",
      supportedLocales: ["en", "zh"],
      defaultCurrency: "usd",
    });
    await translation.setGroupLocales({ groupKey: "site", sourceLocale: site.defaultLocale, locales: ["zh"] });
    const themes = createCmsThemeService(database, { translation });
    const theme = await themes.createInitial(site.id, site.remark ?? "");
    await createCmsModuleService(database).create(site.id, { key: "page", name: "Page", type: "page", routePrefix: "" });
    await themes.ensureInstance({ themeId: theme.id, instanceKey: "page.default", name: "Default" });
    const template = (await themes.listTemplates(theme.id, 0, 20)).items.find(item => item.key === "page.default")!;
    const layoutKey = layoutDetailBase(site.id, theme.id);
    const templateKey = templateDetailBase(site.id, theme.id, template.id);
    const pageKey = pageDetailBase(site.id, "module", "entry");
    const catalog = async () => ({
      layout: { settings: [{ type: "text", id: "brandName", locale: true }], messages: {} },
      templates: [{ key: "page.default", settings: [], messages: { title: "Hello" } }],
      sections: [{ key: "heading", settings: [], messages: {} }],
    });
    await themes.update(theme.id, { expectedRevision: theme.revision, contentJson: JSON.stringify({ settings: { brandName: "Studio" } }) });
    await reconcileCmsTranslationSources(database, translation, catalog);
    await translation.submit("site", pageKey, { slots: { "page.main": { main: { messages: { open: "Open" } } } } });
    await translation.put({ key: layoutKey, locale: "zh", value: { settings: { brandName: "\u5de5\u4f5c\u5ba4" } }, origin: "translated" });
    await translation.put({ key: templateKey, locale: "zh", value: { messages: { title: "\u4f60\u597d" } }, origin: "translated" });
    await translation.put({ key: pageKey, locale: "zh", value: { slots: { "page.main": { main: { messages: { open: "\u6253\u5f00" } } } } }, origin: "translated" });
    const pageModule = (await createCmsModuleService(database).list(site.id, { offset: 0, limit: 20 })).items.find((item) => item.key === "page");
    assert.ok(pageModule);
    await installEntityFixture(database, pageModule.id, { key: pageModule.key });
    const entries = createCmsEntryService(database, { translation });
    const entry = await entries.create(pageModule.id, {
      page: { routeKey: "/note", templateKey: "page.default", includeInSitemap: false },
    });
    const entryPageKey = pageDetailBase(site.id, pageModule.id, entry.id);
    const pageSource = { slots: { "page.main": { abc: { messages: { open: "Open" } } } } };
    const pageTranslation = { slots: { "page.main": { abc: { messages: { open: "\u6253\u5f00" } } } } };
    const savedPage = await themes.updatePageDocument({
      pageId: entry.page!.id, entryId: entry.id, expectedRevision: entry.revision,
      contentJson: JSON.stringify({ slots: { "page.main": [{ id: "abc", key: "heading", messages: { open: "Open" } }] } }),
      translationJson: JSON.stringify(pageSource),
    });
    await reconcileCmsTranslationSources(database, translation, catalog);
    await translation.put({ key: entryPageKey, locale: "zh", value: pageTranslation, origin: "translated" });
    const copiedEntry = await entries.copy(entry.id, {});
    await reconcileCmsTranslationSources(database, translation, catalog);
    const copiedPageKey = pageDetailBase(site.id, pageModule.id, copiedEntry.id);
    assert.notEqual(copiedPageKey, entryPageKey);
    assert.deepEqual((await translation.get(copiedPageKey, "zh"))?.value, pageTranslation);
    assert.deepEqual((await translation.get(layoutKey, "zh"))?.value, { settings: { brandName: "\u5de5\u4f5c\u5ba4" } });
    await entries.delete(copiedEntry.id, copiedEntry.revision);
    await reconcileCmsTranslationSources(database, translation, catalog);
    assert.equal(await translation.get(copiedPageKey, "zh"), undefined);
    assert.deepEqual((await translation.get(entryPageKey, "zh"))?.value, pageTranslation);
    const duplicated = await themes.createTemplate({
      themeId: theme.id,
      baseTemplateKey: "page.default",
      name: "Landing",
      contentJson: template.contentJson,
      sourceTemplateId: template.id,
    });
    assert.notEqual(duplicated.id, template.id);
    await reconcileCmsTranslationSources(database, translation, catalog);
    assert.deepEqual((await translation.get(templateDetailBase(site.id, theme.id, duplicated.id), "zh"))?.value, { messages: { title: "\u4f60\u597d" } });
    assert.deepEqual((await translation.get(pageKey, "zh"))?.value, { slots: { "page.main": { main: { messages: { open: "\u6253\u5f00" } } } } });
    const copy = await themes.copy(theme.id);
    const interrupted = await reconcileCmsTranslationSources(database, {
      ...translation,
      async readSource(key) {
        if (key === templateKey) throw new Error("Translation read interrupted");
        return translation.readSource(key);
      },
    }, catalog);
    assert.equal(interrupted.failed, 1);
    await reconcileCmsTranslationSources(database, translation, catalog);
    const copiedTemplate = (await themes.listTemplates(copy.id, 0, 20)).items.find((item) => item.key === template.key);
    assert.ok(copiedTemplate);
    const copiedLayoutKey = layoutDetailBase(site.id, copy.id);
    const copiedTemplateKey = templateDetailBase(site.id, copy.id, copiedTemplate.id);
    assert.notEqual(copiedLayoutKey, layoutKey);
    assert.notEqual(copiedTemplateKey, templateKey);
    assert.equal(copiedTemplateKey.startsWith(templateTranslationPrefix(site.id, copy.id)), true);
    assert.deepEqual((await translation.get(copiedLayoutKey, "zh"))?.value, { settings: { brandName: "\u5de5\u4f5c\u5ba4" } });
    assert.deepEqual((await translation.get(copiedTemplateKey, "zh"))?.value, { messages: { title: "\u4f60\u597d" } });
    assert.deepEqual((await translation.get(layoutKey, "zh"))?.value, { settings: { brandName: "\u5de5\u4f5c\u5ba4" } });
    assert.deepEqual((await translation.get(pageKey, "zh"))?.value, { slots: { "page.main": { main: { messages: { open: "\u6253\u5f00" } } } } });
    await entries.delete(entry.id, savedPage.revision);
    await reconcileCmsTranslationSources(database, translation, catalog);
    assert.equal(await translation.get(entryPageKey, "zh"), undefined);
    assert.deepEqual((await translation.get(templateKey, "zh"))?.value, { messages: { title: "\u4f60\u597d" } });
    const copiedVariant = (await themes.listTemplates(copy.id, 0, 20)).items.find((item) => item.key === duplicated.key)!;
    const copiedVariantKey = templateDetailBase(site.id, copy.id, copiedVariant.id);
    assert.ok(await translation.get(copiedVariantKey, "zh"));
    await themes.removeTemplate(copiedVariant.id, copiedVariant.revision);
    await reconcileCmsTranslationSources(database, translation, catalog);
    assert.equal(await translation.get(copiedVariantKey, "zh"), undefined);
    assert.deepEqual((await translation.get(copiedLayoutKey, "zh"))?.value, { settings: { brandName: "\u5de5\u4f5c\u5ba4" } });
    assert.deepEqual((await translation.get(templateKey, "zh"))?.value, { messages: { title: "\u4f60\u597d" } });
    const copiedTheme = await themes.read(copy.id);
    await themes.remove(copy.id, copiedTheme.revision);
    await reconcileCmsTranslationSources(database, translation, catalog);
    assert.equal(await translation.get(copiedLayoutKey, "zh"), undefined);
    assert.deepEqual((await translation.get(layoutKey, "zh"))?.value, { settings: { brandName: "\u5de5\u4f5c\u5ba4" } });
    assert.deepEqual((await translation.get(pageKey, "zh"))?.value, { slots: { "page.main": { main: { messages: { open: "\u6253\u5f00" } } } } });
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});
