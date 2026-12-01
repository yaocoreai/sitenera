import { translationSourceIntentTable } from "@service/common/translation/source-intent-table.ts";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Translation, TranslationRecord } from "@service/common/translation/contracts.ts";
import { configTables } from "@service/common/config/tables.ts";
import { analyticsTables } from "@service/features/analytics/tables.ts";
import { chatTables } from "@service/features/chat/tables.ts";
import { cmsTables } from "@service/features/cms/tables.ts";
import { createCmsDomainService } from "@service/features/cms/domain/service.ts";
import { installSiteFieldsFixture, installResetFixture } from "./cms-entity-fixture.ts";
import { readSiteFields, saveSiteFields } from "@service/features/cms/site/fields.ts";
import { parseRequestPart, type RequestContext } from "@service/common/route/controller.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Cache } from "@platform/capability/contracts.ts";
import { localeRoutingCacheGenerationKey } from "@platform/http/cache-control.ts";
import { updateConsent } from "@service/features/cms/consent/controller.ts";
import { createCmsConsentService } from "@service/features/cms/consent/service.ts";
import { consentCacheKey, createPublicPageService, publicHostCacheKey } from "@service/features/cms/page/service.ts";
import { CmsConflictError } from "@service/features/cms/shared.ts";
import { siteValidator } from "@service/features/cms/site/validator.ts";
import { updateSite } from "@service/features/cms/site/controller.ts";
import { createCmsManifestService } from "@service/features/cms/manifest/service.ts";
import { cmsConfigFrom, cmsSiteConfigKey, cmsSiteConsentConfigKey, cmsSiteDomainsConfigKey, cmsSiteManifestConfigKey, siteTranslationGroup } from "@service/features/cms/site/document.ts";
import type { Config } from "@service/common/config/contracts.ts";
import {
  CmsSiteConflictError,
  createCmsSiteService,
  discardCmsSite,
  patchCmsSiteRecord,
  readFirstOperationalIndependentHost,
  resolveRequestSite,
} from "@service/features/cms/site/service.ts";

function consent(maxAgeDays = 30) {
  return {
    consentPolicy: { reference: "module.legal-pages", id: "privacy" },
    version: 4,
    maxAgeDays,
  };
}

function hideFirstRead(config: Config, hiddenKey: string): Config {
  let hidden = false;
  return {
    ...config,
    list: (input) => config.list(input),
    get: async (key) => {
      if (!hidden && key === hiddenKey) {
        hidden = true;
        return undefined;
      }
      return config.get(key);
    },
    getPublic: (key) => config.getPublic(key),
    prepareSet: (key, input, actor, version) => config.prepareSet(key, input, actor, version),
    set: (key, input, actor) => config.set(key, input, actor),
    prepareDelete: (key, actor, version) => config.prepareDelete(key, actor, version),
    prepareLiveGuard: (key) => config.prepareLiveGuard(key),
    delete: (key, actor) => config.delete(key, actor),
  };
}

function siteInput(host = "Example.COM.") {
  return {
    defaultLocale: "EN",
    supportedLocales: ["en", "zh-cn"],
    defaultCurrency: "USD",
    domains: [{ host, canonicalPolicy: "independent" as const, defaultLocale: "en" }],
    consent: consent(),
  };
}

function translation(items: readonly TranslationRecord[]): Translation {
  return {
    async list(query) {
      const matched = query.key ? items.filter((item) => item.key === query.key) : items;
      return { items: matched, total: matched.length, page: 1, pageSize: 100, pageCount: matched.length ? 1 : 0 };
    },
    async get() {
      return undefined;
    },
    async getMany(keys) {
      return keys.map(() => undefined);
    },
    async readCachedCurrent(keys) {
      return keys.map(() => undefined);
    },
    async put() {
      throw new Error("unused");
    },
    async delete() {
      return false;
    },
    async deletePrefix() {
      return 0;
    },
    async submitGuarded() { throw new Error("unused"); },
    async submitIfMissing() { throw new Error("unused"); },
    async submit() {},
    async retry() { throw new Error("unused"); },
    async getManyWithSource(keys) { return keys.map(() => undefined); },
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
    async readSource() {
      return undefined;
    },
  };
}

describe("cms site, domain, and meta", { concurrency: 1 }, () => {
  let database: ReturnType<typeof createSqliteDatabase>;

  beforeEach(async () => {
    const Sqlite = await loadSqliteConstructor();
    database = createSqliteDatabase(":memory:", Sqlite);
    database.execute(renderSqlSchema([...cmsTables, translationSourceIntentTable, ...configTables, ...analyticsTables, ...chatTables]));
    await installResetFixture(database);
  });

  afterEach(() => {
    database.close();
  });


  it("initializes payment currency with the site and removes it on installation rollback", async () => {
    const config = cmsConfigFrom(database);
    const sites = createCmsSiteService(database, undefined, config);
    await sites.create({ ...siteInput(), defaultCurrency: "cny" });
    assert.equal((await config.get("payment.currency"))?.value, "CNY");
    await discardCmsSite(database, undefined, { async clear() {} } as never);
    assert.equal(await config.get("payment.currency"), undefined);
    await config.set("payment.currency", { visibility: "private", value: "USD" });
    await assert.rejects(() => sites.create({ ...siteInput(), defaultCurrency: "CNY" }), /Payment currency cannot be changed/);
    assert.equal(await sites.get(), undefined);
    assert.equal((await config.get("payment.currency"))?.value, "USD");
  });

  it("drops leftover SEO and injection keys when the site is created again", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create(siteInput("leftover.example"));
    assert.equal((await cmsConfigFrom(database).get("payment.currency"))?.value, "USD");
    const now = "2026-10-26T20:46:01.576Z";
    await database.prepare(
      "insert into config_records (id, key, value_raw, encoding, visibility, version, created_at, created_by, updated_at, updated_by) values (?, ?, ?, 'json-row', 'private', 1, ?, 'test', ?, 'test')",
    ).bind("11111111-1111-4111-8111-111111111111", "cms.site.seo.35402623-2063-47b9-8ded-2cd801ff364d", "{}", now, now).run();
    await database.prepare(
      "insert into config_records (id, key, value_raw, encoding, visibility, version, created_at, created_by, updated_at, updated_by) values (?, ?, ?, 'json-row', 'private', 1, ?, 'test', ?, 'test')",
    ).bind("22222222-2222-4222-8222-222222222222", "cms.site.injection.696feef2-1540-444d-9fe3-d2a8353e8a1b", "{}", now, now).run();
    await database.prepare(
      "insert into config_records (id, key, value_raw, encoding, visibility, version, created_at, created_by, updated_at, updated_by) values (?, ?, ?, 'json-row', 'private', 1, ?, 'test', ?, 'test')",
    ).bind("33333333-3333-4333-8333-333333333333", "cms.site.seos", "{}", now, now).run();
    await database.prepare("delete from config_records where key = ?").bind("cms.site").run();
    const again = await sites.create(siteInput("rebuilt.example"));
    assert.equal(again.id, created.id);
    assert.equal(
      await database.prepare(
        "select key from config_records where deleted_at is null and (key like 'cms.site.seo.%' or key like 'cms.site.injection.%')",
      ).first(),
      null,
    );
    assert.deepEqual(
      await database.prepare("select key from config_records where key = ? and deleted_at is null").bind("cms.site.seos").first(),
      { key: "cms.site.seos" },
    );
    assert.equal((await sites.get())?.id, "site");
  });

  it("does not replace a site that appears before create commits", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create({ ...siteInput("kept.example"), remark: "kept" });
    const now = "2026-10-26T20:46:01.576Z";
    await database.prepare(
      "insert into config_records (id, key, value_raw, encoding, visibility, version, created_at, created_by, updated_at, updated_by) values (?, ?, ?, 'json-row', 'private', 1, ?, 'test', ?, 'test')",
    ).bind("44444444-4444-4444-8444-444444444444", "cms.site.seo.35402623-2063-47b9-8ded-2cd801ff364d", "{}", now, now).run();
    const hidden = createCmsSiteService(database, undefined, hideFirstRead(cmsConfigFrom(database), cmsSiteConfigKey));
    await assert.rejects(() => hidden.create(siteInput("other.example")), /CMS site already exists/);
    assert.equal((await sites.get())?.remark, created.remark);
    assert.deepEqual(
      await database.prepare("select key from config_records where key = ? and deleted_at is null").bind("cms.site.seo.35402623-2063-47b9-8ded-2cd801ff364d").first(),
      { key: "cms.site.seo.35402623-2063-47b9-8ded-2cd801ff364d" },
    );
  });

  it("does not replace a manifest that appears before create commits", async () => {
    await createCmsSiteService(database).create(siteInput("manifest.example"));
    const manifests = createCmsManifestService(database);
    const created = await manifests.create("site", { manifestJson: { name: "Kept" } });
    const hidden = createCmsManifestService(database, hideFirstRead(cmsConfigFrom(database), cmsSiteManifestConfigKey));
    await assert.rejects(() => hidden.create("site", { manifestJson: { name: "Lost" } }), /CMS Manifest template scope already exists/);
    assert.equal((await manifests.read())?.revision, created.revision);
    assert.deepEqual((await manifests.read())?.manifestJson, { name: "Kept" });
  });

  it("does not replace consent that appears before the first update commits", async () => {
    const records = translation([]);
    const sites = createCmsSiteService(database, async () => records);
    const created = await sites.create(siteInput("consent-race.example"));
    const consents = createCmsConsentService(database);
    const current = await consents.read(created.id);
    const hidden = createCmsConsentService(database, hideFirstRead(cmsConfigFrom(database), cmsSiteConsentConfigKey));
    await assert.rejects(
      () => hidden.update(created.id, { consent: { ...consent(), maxAgeDays: 90 } }),
      /CMS consent revision conflict/,
    );
    assert.equal((await consents.read(created.id))?.revision, current?.revision);
  });

  it("keeps an existing consent when ensure runs after the key appears", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create(siteInput("consent-ensure.example"));
    const hidden = createCmsSiteService(database, undefined, hideFirstRead(cmsConfigFrom(database), cmsSiteConsentConfigKey));
    await hidden.ensureConsent(created.id, consent(90));
    assert.equal(((await sites.get())?.consent as { maxAgeDays: number }).maxAgeDays, 30);
  });

  it("does not replace domains that appear before the first domain write commits", async () => {
    const created = await createCmsSiteService(database).create(siteInput("domains-race.example"));
    const domains = createCmsDomainService(database);
    const hidden = createCmsDomainService(database, hideFirstRead(cmsConfigFrom(database), cmsSiteDomainsConfigKey));
    await assert.rejects(
      () => hidden.create(created.id, { host: "other.example", canonicalPolicy: "independent" }),
      /CMS domain revision conflict/,
    );
    const listed = await domains.list(created.id, { offset: 0, limit: 20 });
    assert.equal(listed.items.some((item) => item.host === "domains-race.example"), true);
    assert.equal(listed.items.some((item) => item.host === "other.example"), false);
  });

  it("does not replace consent that appears before a site update commits", async () => {
    const records = translation([]);
    const sites = createCmsSiteService(database, async () => records);
    const created = await sites.create({ ...siteInput("site-consent-race.example"), remark: "kept" });
    const hidden = createCmsSiteService(database, async () => records, hideFirstRead(cmsConfigFrom(database), cmsSiteConsentConfigKey));
    await assert.rejects(
      () => hidden.update(created.id, { expectedRevision: created.revision, remark: "lost", consent: consent(90) }),
      /CMS config revision conflict/,
    );
    const current = await sites.get();
    assert.equal(current?.remark, "kept");
    assert.equal((current?.consent as { maxAgeDays: number }).maxAgeDays, 30);
  });

  it("loads the cms route modules", async () => {
    await import("@service/features/cms/site/route.ts");
    await import("@service/features/cms/consent/route.ts");
    await import("@service/features/cms/domain/route.ts");
    await import("@service/features/cms/redirect/route.ts");
    await import("@service/features/cms/file/route.ts");
    await import("@service/features/cms/field/route.ts");
    await import("@service/features/cms/seo/route.ts");
    await import("@service/features/cms/manifest/route.ts");
    await import("@service/features/cms/injection/route.ts");
    await import("@service/features/cms/asset/route.ts");
  });

  it("normalizes a site and rejects invalid domains and consent", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create(siteInput());
    assert.equal(created.defaultLocale, "en");
    assert.deepEqual(created.supportedLocales, ["en", "zh-cn"]);
    assert.equal(created.defaultCurrency, "usd");
    const sameCurrency = await sites.update(created.id, { expectedRevision: created.revision, defaultCurrency: "USD" });
    assert.ok(sameCurrency);
    assert.equal(sameCurrency.defaultCurrency, "usd");
    await assert.rejects(
      () => sites.update(sameCurrency.id, { expectedRevision: sameCurrency.revision, defaultCurrency: "eur" }),
      /default currency cannot be changed/,
    );
    const currencyKept = await sites.update(sameCurrency.id, { expectedRevision: sameCurrency.revision, remark: "kept currency" });
    assert.equal(currencyKept?.defaultCurrency, "usd");
    assert.equal(created.domains[0]?.host, "example.com");
    assert.equal((created.consent as { version: number }).version, 1);

    await assert.rejects(
      () =>
        sites.create({
          ...siteInput("alias.example"),
          domains: [{ host: "alias.example", canonicalPolicy: "alias", redirectTo: "not a url", redirectStatusCode: 301 }],
        }),
      /absolute/,
    );
    await assert.rejects(
      () =>
        sites.create({
          ...siteInput("dup.example"),
          domains: [
            { host: "dup.example", canonicalPolicy: "independent" },
            { host: "Dup.Example.", canonicalPolicy: "independent" },
          ],
        }),
      /Duplicate/,
    );
    await assert.rejects(
      () =>
        sites.create({
          ...siteInput("fr.example"),
          domains: [{ host: "fr.example", canonicalPolicy: "independent", defaultLocale: "fr" }],
        }),
      /supported/,
    );
  });

  it("keeps omitted domains and versions consent when the policy changes", async () => {
    const sites = createCmsSiteService(database, () => translation([]));
    const created = await sites.create(siteInput("keep.example"));
    const statusOnly = await sites.update(created.id, { expectedRevision: created.revision, status: "inactive" });
    assert.ok(statusOnly);
    assert.equal(statusOnly.status, "inactive");
    assert.equal(statusOnly.domains[0]?.host, "keep.example");
    assert.equal((statusOnly.consent as { version: number }).version, 1);

    await assert.rejects(
      () =>
        sites.update(created.id, {
          expectedRevision: statusOnly.revision,
          defaultLocale: "zh-cn",
          supportedLocales: ["en", "zh-cn"],
        }),
      /default locale/,
    );
    await assert.rejects(
      () =>
        sites.update(created.id, {
          expectedRevision: statusOnly.revision,
          supportedLocales: ["zh-cn"],
        }),
      /must contain defaultLocale/,
    );
    await assert.rejects(
      () =>
        sites.update(created.id, {
          expectedRevision: statusOnly.revision,
          supportedLocales: [],
        }),
      /Invalid supportedLocales/,
    );
    assert.deepEqual((await sites.get(created.id))?.supportedLocales, ["en", "zh-cn"]);
    const locales = await sites.update(created.id, {
      expectedRevision: statusOnly.revision,
      supportedLocales: ["en", "zh-cn"],
    });
    assert.ok(locales);
    assert.equal(locales.defaultLocale, "en");
    assert.deepEqual(locales.supportedLocales, ["en", "zh-cn"]);
    await assert.rejects(
      () =>
        sites.update(created.id, {
          expectedRevision: locales.revision,
          supportedLocales: Array.from({ length: 33 }, () => "en"),
        }),
      /Invalid supportedLocales/,
    );
    assert.deepEqual((await sites.get(created.id))?.supportedLocales, ["en", "zh-cn"]);

    const sameConsent = await sites.update(created.id, {
      expectedRevision: locales.revision,
      consent: consent(),
    });
    assert.ok(sameConsent);
    assert.equal((sameConsent.consent as { version: number }).version, 1);

    const changed = await sites.update(created.id, {
      expectedRevision: sameConsent.revision,
      consent: consent(90),
    });
    assert.ok(changed);
    assert.equal((changed.consent as { version: number }).version, 2);
    assert.equal((changed.consent as { maxAgeDays: number }).maxAgeDays, 90);
  });

  it("rejects a second site", async () => {
    const sites = createCmsSiteService(database);
    const survivor = await sites.create(siteInput("only.example"));
    await assert.rejects(() => sites.create(siteInput("second.example")), /already exists/);
    assert.equal((await sites.get())?.id, survivor.id);
  });

  it("applies recovery transitions, rename and invalidation to the complete domain list", async () => {
    const sites = createCmsSiteService(database);
    const redirectTo = "https://target.example/ja-jp${path}";
    const site = await sites.create({ ...siteInput(), domains: [
      { host: "target.example", canonicalPolicy: "independent" },
      { host: "old.example", canonicalPolicy: "alias", redirectTo, redirectStatusCode: 301 },
    ] });
    const [target, old] = site.domains;
    const recovering = { ...old, canonicalPolicy: "independent", redirectStatusCode: null, recoveryEnabled: true };
    await assert.rejects(() => sites.update(site.id, { expectedRevision: site.revision, domains: [target, { ...recovering, redirectTo: "https://unrelated.example" }] }), /retain/);
    await assert.rejects(() => sites.update(site.id, {
      expectedRevision: site.revision,
      domains: [target, { ...recovering, host: target.host }],
    }), /Duplicate/);
    const body = siteValidator.update.parse({ expectedRevision: site.revision, domains: [{ ...target, host: "renamed.example" }, recovering] });
    const renamed = await sites.update(site.id, body);
    assert.ok(renamed);
    assert.equal(renamed.domains[1].redirectTo, "https://renamed.example/ja-jp${path}");
    const removed = await sites.update(site.id, { expectedRevision: renamed.revision, domains: [renamed.domains[1]] });
    assert.equal(removed?.domains[0].recoveryEnabled, false);
    assert.equal(removed?.domains[0].redirectTo, null);
  });

  it("keeps the last independent domain", async () => {
    const sites = createCmsSiteService(database);
    const domains = createCmsDomainService(database);
    const site = await sites.create({
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "eur",
    });
    const first = await domains.create(site.id, { host: "one.example", canonicalPolicy: "independent" });
    await assert.rejects(
      () =>
        domains.update(first.id, {
          expectedRevision: first.revision,
          canonicalPolicy: "alias",
          redirectTo: "https://other.example",
          redirectStatusCode: 301,
        }),
      /last independent/,
    );
    await assert.rejects(() => domains.delete(first.id, first.revision), /last independent/);
    await assert.rejects(
      () =>
        sites.update(site.id, {
          expectedRevision: site.revision,
          domains: [{ host: "one.example", canonicalPolicy: "alias", redirectTo: "https://other.example", redirectStatusCode: 301 }],
        }),
      /converted to an alias/,
    );
    await assert.rejects(
      () => sites.update(site.id, { expectedRevision: site.revision, domains: [] }),
      /cannot be deleted/,
    );
    const second = await domains.create(site.id, { host: "two.example", canonicalPolicy: "independent" });
    const alias = await domains.update(first.id, {
      expectedRevision: first.revision,
      canonicalPolicy: "alias",
      redirectTo: "https://two.example",
      redirectStatusCode: 302,
    });
    assert.equal(alias.canonicalPolicy, "alias");
    assert.deepEqual(await domains.delete(alias.id, alias.revision), { id: alias.id, deleted: true });
    await assert.rejects(() => domains.delete(second.id, second.revision), /last independent/);
  });

  it("saves site fields by key and rejects undeclared keys and stale writes", async () => {
    await createCmsSiteService(database).create(siteInput());
    const config = await installSiteFieldsFixture(database, [{ key: "title", type: "text" }]);
    const saved = await saveSiteFields(database, { expectedRevision: config.version, values: { title: "Site" } });
    assert.deepEqual((await readSiteFields(database))?.snapshot.fields, { title: "Site" });
    await assert.rejects(() => saveSiteFields(database, { expectedRevision: config.version, values: { title: "Old" } }), /revision conflict/);
    await assert.rejects(() => saveSiteFields(database, { expectedRevision: saved.revision, values: { unknown: "X" } }), /Unknown/);
  });

  it("declares current targets on an explicit locale save and keeps removed translations", async () => {
    const groups: { groupKey: string; sourceLocale: string; locales: readonly string[] }[] = [];
    const cleared: unknown[] = [];
    const submitted: string[] = [];
    const dictionary = translation([]);
    dictionary.clear = async (input) => {
      cleared.push(input);
    };
    dictionary.submit = async (_groupKey, key: string) => {
      submitted.push(key);
    };
    dictionary.setGroupLocales = async (input) => {
      groups.push({ groupKey: input.groupKey, sourceLocale: input.sourceLocale, locales: input.locales });
      return { added: [], removed: [] };
    };
    const sites = createCmsSiteService(database, async () => dictionary);
    const created = await sites.create({
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
      domains: [{ host: "sync-group.example", canonicalPolicy: "independent" }],
      consent: consent(),
    });
    assert.deepEqual(submitted, []);
    assert.deepEqual(groups.at(-1), { groupKey: siteTranslationGroup, sourceLocale: "en", locales: [] });
    const added = await sites.update(created.id, {
      expectedRevision: created.revision,
      supportedLocales: ["en", "hi", "fr"],
    });
    assert.ok(added);
    assert.deepEqual(groups.at(-1), { groupKey: siteTranslationGroup, sourceLocale: "en", locales: ["hi", "fr"] });
    const declaredBeforeRemark = groups.length;
    const renamed = await sites.update(added.id, {
      expectedRevision: added.revision,
      remark: "still",
    });
    assert.ok(renamed);
    assert.equal(groups.length, declaredBeforeRemark);
    await sites.update(renamed.id, {
      expectedRevision: renamed.revision,
      supportedLocales: ["en", "fr", "hi"],
    });
    const narrowed = await sites.update(renamed.id, {
      expectedRevision: renamed.revision + 1,
      defaultLocale: "en",
      supportedLocales: ["en", "hi"],
    });
    assert.ok(narrowed);
    assert.deepEqual(groups.at(-2)?.locales, ["fr", "hi"]);
    assert.deepEqual(groups.at(-1), { groupKey: siteTranslationGroup, sourceLocale: "en", locales: ["hi"] });
    assert.deepEqual(cleared, []);
    submitted.length = 0;
    await sites.update(narrowed.id, {
      expectedRevision: narrowed.revision,
      consent: consent(90),
    });
    assert.deepEqual(submitted, []);
    await assert.rejects(
      () =>
        sites.update(narrowed.id, {
          expectedRevision: narrowed.revision + 1,
          defaultLocale: "hi",
          supportedLocales: ["en", "hi"],
        }),
      /default locale/,
    );
    assert.deepEqual(cleared, []);
  });

  it("publishes saved locales even when translation sync fails after commit", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create(siteInput("routing.example"));
    const stored = new Map([
      ["host:routing.example", "old host"],
      ["page-document:localhost/ja-jp http://localhost:3000", "old page"],
    ]);
    const cache: Cache = {
      get: async (key) => stored.get(key) ?? null,
      getMany: async (keys) => keys.map((key) => stored.get(key) ?? null),
      put: async (key, value) => { stored.set(key, value); },
      delete: async (key) => { stored.delete(key); },
      list: async () => [...stored.keys()],
    };
    const ctx = requestContext(database, cache, {
      expectedRevision: created.revision,
      supportedLocales: ["en", "ja-jp"],
    });
    const dictionary = translation([]);
    dictionary.setGroupLocales = async () => { throw new Error("Translation unavailable"); };
    await updateSite({ ...ctx, app: { ...ctx.app, translation: async () => dictionary } });
    assert.deepEqual((await sites.get())?.supportedLocales, ["en", "ja-jp"]);
    assert.equal(stored.has("host:routing.example"), false);
    assert.equal(stored.has("page-document:localhost/ja-jp http://localhost:3000"), false);
  });

  it("retries locale cache invalidation independently of the translation group", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create(siteInput("routing.example"));
    const stored = new Map([["host:routing.example", "old host"], ["route:routing.example", "old route"]]);
    let scans = 0;
    const cache: Cache = {
      get: async (key) => stored.get(key) ?? null,
      getMany: async (keys) => keys.map(key => stored.get(key) ?? null),
      put: async (key, value) => { stored.set(key, value); },
      delete: async (key) => { stored.delete(key); },
      list: async () => {
        if (++scans === 1) throw new Error("Locale cache unavailable");
        return [...stored.keys()];
      },
    };
    let declared: readonly string[] = [];
    const dictionary = translation([]);
    dictionary.setGroupLocales = async ({ locales }) => {
      declared = locales;
      return { added: locales, removed: [] };
    };
    const ctx = requestContext(database, cache, { expectedRevision: created.revision, supportedLocales: ["en", "ja"] });
    await updateSite({ ...ctx, app: { ...ctx.app, translation: async () => dictionary } });
    assert.deepEqual((await sites.get())?.supportedLocales, ["en", "ja"]);
    assert.deepEqual(declared, ["ja"]);
    assert.equal(stored.has("host:routing.example"), true);

    const { handlers } = await import("@service/features/cms/background.ts");
    const capabilities = { database, cache };
    const run = await handlers.get("schedule:cms.site-locale-cache.reconcile")!
      .create({ get: (name: keyof typeof capabilities) => capabilities[name] } as never);
    await run(undefined as never, {} as never);
    assert.equal(stored.has("host:routing.example"), false);
    assert.equal(stored.has("route:routing.example"), false);
    await run(undefined as never, {} as never);
    assert.equal(scans, 2);
  });

  it("returns the committed language change when publishing the configuration cache fails", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create(siteInput("config-cache.example"));
    const stored = new Map<string, string>();
    const configKey = "config:record:cms.site";
    let unavailable = false;
    const cache: Cache = {
      get: async key => stored.get(key) ?? null,
      getMany: async keys => keys.map(key => stored.get(key) ?? null),
      put: async (key, value) => {
        if (unavailable && key === configKey) throw new Error("Configuration cache unavailable");
        stored.set(key, value);
      },
      delete: async key => {
        if (unavailable && key === configKey) throw new Error("Configuration cache unavailable");
        stored.delete(key);
      },
      list: async () => [...stored.keys()],
    };
    const config = cmsConfigFrom(database, cache);
    const previous = await config.get(cmsSiteConfigKey);
    unavailable = true;
    let declared: readonly string[] = [];
    const dictionary = translation([]);
    dictionary.setGroupLocales = async ({ locales }) => {
      declared = locales;
      return { added: locales, removed: [] };
    };
    const ctx = requestContext(database, cache, { expectedRevision: created.revision, supportedLocales: ["en", "ja"] });
    const result = await updateSite({ ...ctx, app: { ...ctx.app, config: async () => config, translation: async () => dictionary } });
    assert.equal(result.status, 200);
    assert.deepEqual((result as { data?: { supportedLocales?: readonly string[] } }).data?.supportedLocales, ["en", "ja"]);
    assert.deepEqual((await sites.get())?.supportedLocales, ["en", "ja"]);
    assert.deepEqual(declared, ["ja"]);
    assert.deepEqual(await config.get(cmsSiteConfigKey), previous);

    unavailable = false;
    const { reconcileSiteLocaleCache } = await import("@service/features/cms/site/translation-sync.ts");
    await reconcileSiteLocaleCache(database, cache);
    assert.deepEqual((await createCmsSiteService(database, undefined, config).get())?.supportedLocales, ["en", "ja"]);
  });

  it("serves the new locale when an older public request refills the host cache after invalidation", async () => {
    const sites = createCmsSiteService(database);
    const host = "routing.example";
    const created = await sites.create(siteInput(host));
    const now = new Date().toISOString();
    await database.prepare("insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values ('theme', 'Theme', '{}', 1, ?, ?)")
      .bind(now, now).run();
    await patchCmsSiteRecord(database, { publishedThemeId: "theme" });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const stored = new Map<string, string>();
    let delayed = false;
    const cache: Cache = {
      get: async key => stored.get(key) ?? null,
      getMany: async keys => keys.map(key => stored.get(key) ?? null),
      async put(key, value) {
        if (key === publicHostCacheKey(host) && !delayed) {
          delayed = true;
          entered.resolve();
          await release.promise;
        }
        stored.set(key, value);
      },
      delete: async key => { stored.delete(key); },
      list: async () => [...stored.keys()],
    };
    const pages = createPublicPageService(database, cache);
    const old = pages.get({ host, path: "/robots.txt" });
    await Promise.race([entered.promise, old.then(() => { throw new Error("Expected old request to write host cache"); })]);
    try {
      await updateSite(requestContext(database, cache, { expectedRevision: created.revision + 1, supportedLocales: ["en", "ja"] }));
    } finally {
      release.resolve();
      await old;
    }
    const lateHost = JSON.parse(stored.get(publicHostCacheKey(host)) ?? "{}");
    assert.deepEqual(lateHost.supportedLocales, created.supportedLocales);
    const localized = await pages.get({ host, path: "/ja/example", reason: "pagination" });
    assert.equal(localized.kind, "error");
    assert.equal(localized.locale, "ja");
  });

  it("publishes a routing mode change through cache generations without redeclaring translation locales", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create(siteInput("routing.example"));
    const stored = new Map<string, string>([[localeRoutingCacheGenerationKey, "before"]]);
    let cacheUnavailable = false;
    const cache: Cache = {
      get: async key => stored.get(key) ?? null,
      getMany: async keys => keys.map(key => stored.get(key) ?? null),
      put: async (key, value) => { stored.set(key, value); },
      delete: async key => { stored.delete(key); },
      list: async () => {
        if (cacheUnavailable) throw new Error("Route cache unavailable");
        return [...stored.keys()];
      },
    };
    let declarations = 0;
    const dictionary = translation([]);
    dictionary.setGroupLocales = async () => {
      declarations++;
      return { added: [], removed: [] };
    };
    const ctx = requestContext(database, cache, { expectedRevision: created.revision, localeRouting: "host" });
    await updateSite({ ...ctx, app: { ...ctx.app, translation: async () => dictionary } });
    const byHost = await sites.get();
    assert.equal(byHost?.localeRouting, "host");
    const hostGeneration = stored.get(localeRoutingCacheGenerationKey);
    assert.notEqual(hostGeneration, "before");
    cacheUnavailable = true;
    const switched = requestContext(database, cache, { expectedRevision: byHost?.revision, localeRouting: "path" });
    await updateSite({ ...switched, app: { ...switched.app, translation: async () => dictionary } });
    assert.equal((await sites.get())?.localeRouting, "path");
    assert.equal(stored.get(localeRoutingCacheGenerationKey), hostGeneration);
    cacheUnavailable = false;
    const { reconcileSiteLocaleCache } = await import("@service/features/cms/site/translation-sync.ts");
    await reconcileSiteLocaleCache(database, cache);
    assert.notEqual(stored.get(localeRoutingCacheGenerationKey), hostGeneration);
    assert.equal(declarations, 0);
  });

  it("updates consent without changing the site revision", async () => {
    const submitted: { key: string }[] = [];
    const records = {
      ...translation([]),
      async submit(_groupKey: string, key: string) {
        submitted.push({ key });
      },
    };
    const sites = createCmsSiteService(database, async () => records);
    const created = await sites.create(siteInput("consent-only.example"));
    submitted.length = 0;
    const consents = createCmsConsentService(database);
    const saved = await consents.update(created.id, {
      expectedRevision: 1,
      consent: { ...consent(), maxAgeDays: 90 },
    });
    assert.equal(saved.revision, 2);
    assert.equal((saved.consent as { version: number }).version, 2);
    assert.equal((saved.consent as { maxAgeDays: number }).maxAgeDays, 90);
    const bumped = await consents.update(created.id, {
      expectedRevision: saved.revision,
      consent: { ...(saved.consent as { maxAgeDays: number }), version: 3 },
    });
    assert.equal((bumped.consent as { version: number }).version, 3);
    assert.equal((bumped.consent as { maxAgeDays: number }).maxAgeDays, 90);
    assert.ok(typeof bumped.revision === "number");
    const kept = await consents.update(created.id, {
      expectedRevision: bumped.revision,
      consent: { ...(bumped.consent as { maxAgeDays: number }), version: 9 },
    });
    assert.equal((kept.consent as { version: number }).version, 3);
    const reread = await sites.get(created.id);
    assert.equal(reread?.revision, created.revision);
    assert.equal((reread?.consent as { maxAgeDays: number }).maxAgeDays, 90);
    assert.deepEqual(submitted, []);
    await assert.rejects(
      () => consents.update(created.id, { expectedRevision: 1, consent: consent() }),
      (error: unknown) => error instanceof CmsConflictError && error.message === "CMS consent revision conflict",
    );
  });

  it("refreshes the published consent cache without touching an unrelated site update", async () => {
    const sites = createCmsSiteService(database, async () => translation([]));
    const created = await sites.create(siteInput("cache-consent.example"));
    const stored = new Map<string, string>();
    const cache: Cache = {
      get: async (key) => stored.get(key) ?? null,
      put: async (key, value) => { stored.set(key, value); },
      delete: async (key) => { stored.delete(key); return undefined; },
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
      list: async () => [...stored.keys()],
    };
    const ctx = (body: unknown) => requestContext(database, cache, body);
    stored.set(consentCacheKey(created.id), "{\"version\":1}");
    stored.set("page-document:cache-consent.example/", "page");
    stored.set("page-document:other.example/", "other");
    const saved = await updateConsent(ctx({
      siteId: created.id,
      expectedRevision: 1,
      consent: { ...consent(), maxAgeDays: 90 },
    }));
    assert.equal(saved.status, 200);
    assert.equal((saved.data as { revision: number }).revision, 2);
    const reread = await sites.get(created.id);
    assert.equal(reread?.revision, created.revision);
    assert.equal(JSON.parse(stored.get(consentCacheKey(created.id))!).maxAgeDays, 90);
    assert.equal(stored.has("page-document:cache-consent.example/"), false);
    assert.equal(stored.has("page-document:other.example/"), true);

    stored.set(consentCacheKey(created.id), "{\"version\":2}");
    stored.set("page-document:cache-consent.example/", "page");
    const remarked = await updateSite(ctx({
      expectedRevision: created.revision,
      remark: "cache",
    }));
    assert.equal(remarked.status, 200);
    assert.equal(stored.has(consentCacheKey(created.id)), true);
    assert.equal(stored.has("page-document:cache-consent.example/"), false);

    stored.set(consentCacheKey(created.id), "{\"version\":3}");
    stored.set("page-document:cache-consent.example/", "page");
    const removed = await updateConsent(ctx({
      siteId: created.id,
      expectedRevision: 2,
      consent: null,
    }));
    assert.equal((removed.data as { consent: unknown }).consent, null);
    assert.equal(stored.get(consentCacheKey(created.id)), "null");
    assert.equal(stored.has("page-document:cache-consent.example/"), false);
    const afterDelete = await sites.get(created.id);
    assert.equal(afterDelete?.consent, null);
    assert.equal(afterDelete?.revision, created.revision + 1);
  });

  it("keeps path and host routing with several domains", async () => {
    const sites = createCmsSiteService(database);
    const created = await sites.create({
      defaultLocale: "zh-cn",
      supportedLocales: ["zh-cn", "en-us"],
      defaultCurrency: "usd",
      localeRouting: "path",
      domains: [
        { host: "en.example", canonicalPolicy: "independent", defaultLocale: "en-us" },
        { host: "cn.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
      ],
    });
    assert.equal(created.localeRouting, "path");
    const domains = createCmsDomainService(database);
    await domains.create(created.id, { host: "www.example", canonicalPolicy: "independent", defaultLocale: "en-us" });
    const switched = await sites.update(created.id, { expectedRevision: created.revision, localeRouting: "host" });
    assert.equal(switched?.localeRouting, "host");
    const shared = (await domains.list(created.id, { offset: 0, limit: 20 })).items.find((domain) => domain.host === "www.example");
    assert.ok(shared);
    assert.equal(shared.defaultLocale, "en-us");
    const updated = await domains.update(shared.id, { expectedRevision: shared.revision, defaultLocale: "zh-cn" });
    assert.equal(updated.defaultLocale, "zh-cn");
    const saved = await sites.update(created.id, {
      expectedRevision: switched!.revision,
      localeRouting: "host",
      domains: [
        { host: "en.example", canonicalPolicy: "independent", defaultLocale: "en-us" },
        { host: "cn.example", canonicalPolicy: "independent", defaultLocale: "en-us" },
        { host: "www.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
      ],
    });
    assert.equal(saved?.localeRouting, "host");
    assert.deepEqual(
      (await domains.list(created.id, { offset: 0, limit: 20 })).items.map((domain) => [domain.host, domain.defaultLocale]),
      [["en.example", "en-us"], ["cn.example", "en-us"], ["www.example", "zh-cn"]],
    );
  });

  it("appends a domain and saves a dragged order", async () => {
    const created = await createCmsSiteService(database).create({
      defaultLocale: "en",
      supportedLocales: ["en", "zh-cn"],
      defaultCurrency: "usd",
      localeRouting: "path",
      domains: [{ host: "z.example", canonicalPolicy: "independent", defaultLocale: "en" }],
    });
    const domains = createCmsDomainService(database);
    await domains.create(created.id, { host: "a.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" });
    const listed = await domains.list(created.id, { offset: 0, limit: 20 });
    assert.deepEqual(listed.items.map((domain) => [domain.host, domain.sortOrder]), [["z.example", 0], ["a.example", 1]]);
    const reversed = await domains.reorder([listed.items[1]!.id, listed.items[0]!.id]);
    assert.deepEqual(reversed.items.map((domain) => [domain.host, domain.sortOrder]), [["a.example", 0], ["z.example", 1]]);
    const again = await domains.list(created.id, { offset: 0, limit: 20 });
    assert.deepEqual(again.items.map((domain) => domain.host), ["a.example", "z.example"]);
    const sites = createCmsSiteService(database);
    const kept = await sites.update(created.id, { expectedRevision: created.revision, remark: "order stays" });
    assert.deepEqual((await domains.list(created.id, { offset: 0, limit: 20 })).items.map((domain) => domain.host), ["a.example", "z.example"]);
    await sites.update(kept!.id, {
      expectedRevision: kept!.revision,
      domains: [
        { host: "z.example", canonicalPolicy: "independent", defaultLocale: "en" },
        { host: "a.example", canonicalPolicy: "independent", defaultLocale: "zh-cn" },
      ],
    });
    const reordered = (await domains.list(created.id, { offset: 0, limit: 20 })).items;
    assert.deepEqual(reordered.map(domain => [domain.host, domain.sortOrder]), [["z.example", 0], ["a.example", 1]]);
    for (const domain of reordered) {
      const before = again.items.find(row => row.id === domain.id)!;
      assert.equal(domain.revision, before.revision + 1);
      await assert.rejects(domains.update(domain.id, { expectedRevision: before.revision, defaultLocale: "en" }), /revision conflict/);
    }
  });

  it("reads the site and its domains in one batch when resolving the development host", async () => {
    assert.equal(await readFirstOperationalIndependentHost(database), undefined);
    const sites = createCmsSiteService(database);
    await sites.create({
      ...siteInput("first.example"),
      domains: [
        { host: "alias.example", canonicalPolicy: "alias", redirectTo: "https://first.example", redirectStatusCode: 301, defaultLocale: "en" },
        { host: "first.example", canonicalPolicy: "independent", defaultLocale: "en" },
      ],
    });
    const gets: string[] = [];
    const batches: string[][] = [];
    const stored = new Map<string, string>();
    const cache: Cache = {
      get: async (key) => {
        gets.push(key);
        return stored.get(key) ?? null;
      },
      getMany: async (keys) => {
        batches.push([...keys]);
        return keys.map((key) => stored.get(key) ?? null);
      },
      put: async (key, value) => { stored.set(key, value); },
      delete: async (key) => { stored.delete(key); },
      list: async () => [...stored.keys()],
    };
    assert.equal(await readFirstOperationalIndependentHost(database, cache), "first.example");
    assert.deepEqual(batches, [["config:record:cms.site", "config:record:cms.site.domains"]]);
    gets.length = 0;
    batches.length = 0;
    assert.equal(await readFirstOperationalIndependentHost(database, cache), "first.example");
    assert.deepEqual(gets, []);
    assert.deepEqual(batches, [["config:record:cms.site", "config:record:cms.site.domains"]]);
    await patchCmsSiteRecord(database, { status: "inactive" });
    assert.equal(await readFirstOperationalIndependentHost(database), undefined);
  });

  it("reads the site, domains, and consent once for a visitor request", async () => {
    const sites = createCmsSiteService(database);
    await sites.create({
      ...siteInput("first.example"),
      domains: [
        { host: "alias.example", canonicalPolicy: "alias", redirectTo: "https://first.example", redirectStatusCode: 301, defaultLocale: "en" },
        { host: "first.example", canonicalPolicy: "independent", defaultLocale: "en" },
      ],
    });
    const gets: string[] = [];
    const batches: string[][] = [];
    const stored = new Map<string, string>();
    const cache: Cache = {
      get: async (key) => {
        gets.push(key);
        return stored.get(key) ?? null;
      },
      getMany: async (keys) => {
        batches.push([...keys]);
        return keys.map((key) => stored.get(key) ?? null);
      },
      put: async (key, value) => { stored.set(key, value); },
      delete: async (key) => { stored.delete(key); },
      list: async () => [...stored.keys()],
    };
    const keys = ["config:record:cms.site", "config:record:cms.site.domains", "config:record:cms.site.consent"];
    const development = await resolveRequestSite(database, cache, { mode: "development", host: "localhost" });
    assert.equal(development?.host, "first.example");
    assert.deepEqual(development?.hosts, ["alias.example", "first.example"]);
    assert.equal(development?.consentEnabled, true);
    assert.equal(development?.consentVersion, 1);
    assert.deepEqual(batches, [keys]);
    gets.length = 0;
    batches.length = 0;
    const again = await resolveRequestSite(database, cache, { mode: "development", host: "localhost" });
    assert.equal(again?.host, "first.example");
    assert.deepEqual(gets, []);
    assert.deepEqual(batches, [keys]);
    assert.equal(await resolveRequestSite(database, cache, { host: "other.example" }), undefined);
    await patchCmsSiteRecord(database, { status: "inactive" });
    assert.equal(await resolveRequestSite(database, undefined, { host: "first.example" }), undefined);
  });
});

function requestContext(database: ReturnType<typeof createSqliteDatabase>, cache: Cache, body: unknown) {
  const fail: RequestContext["fail"] = (status, code, message, details) => {
    throw new ServiceFailure({ status, code, message, details });
  };
  return {
    app: {
      database: async () => database,
      config: async () => cmsConfigFrom(database),
      cache: async () => cache,
      translation: async () => translation([]),
      platform: { mode: "development" },
      configuration: { allowedOrigins: ["https://example.com"] },
    },
    body,
    parse: (schema: Parameters<RequestContext["parse"]>[0], value: unknown, part: Parameters<RequestContext["parse"]>[2]) =>
      parseRequestPart(schema, value, part, fail),
    fail,
    json: (data: unknown) => ({ type: "json" as const, status: 200, data }),
  } as unknown as RequestContext;
}
