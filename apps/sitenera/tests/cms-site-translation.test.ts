import { reconcileCmsTranslationSources, readCmsTranslationStates } from "@service/features/cms/translation-sources.ts";
import { translatePageDocuments, translatedDocument } from "@service/features/cms/page/fields.ts";
import { createPublicPageService } from "@service/features/cms/page/service.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { reconcileEntityTranslations } from "@service/features/cms/entry/entity-translation-sync.ts";
import { installEntityFixture, installSiteFieldsFixture } from "./cms-entity-fixture.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { openCache } from "@platform/cache/standalone.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createTranslationService, prepareTranslationSourceRetirement, readTranslationSource } from "@service/common/translation/service.ts";
import type { TranslationTranslateKeyPayload } from "@service/common/translation/jobs.ts";
import { runSyncGroup, runTranslateKey } from "@service/common/translation/run.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { siteTranslationGroup, cmsSiteOwnerId } from "@service/features/cms/site/document.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { localizedPageContent } from "@service/features/cms/theme/localized-page.ts";
import { mergeTranslatableValue, ownerTranslationKey, parseOwnerTranslationKey } from "@service/features/cms/field/owner-translation.ts";
import { layoutDetailBase, pageDetailBase, templateDetailBase } from "@service/features/cms/theme/details.ts";
import { mergeThemeTranslation, type ThemeTranslationCatalog } from "@service/features/cms/theme/content-translation.ts";
import type { Queue } from "@service/common/queue/model/contracts.ts";
import { reconcileSiteTranslations } from "@service/features/cms/site/translation-sync.ts";
import { registerMissingOwnerSources, registerMissingThemeSources } from "@service/features/cms/theme/missing-sources.ts";
import { createCmsThemeService } from "@service/features/cms/theme/service.ts";
import { readSiteFields, saveSiteFields, syncSiteFieldsTranslation } from "@service/features/cms/site/fields.ts";
import { readFixedOwnerValues } from "@service/features/cms/entry/fixed-owner-service.ts";
import { compileFixedSchemas } from "@service/features/cms/entry/fixed-schema.ts";
import { readFixedTranslations } from "@service/features/cms/entry/fixed-translation-read.ts";
import { createQueryMemo, withQueryMemo } from "@platform/service/query-memo.ts";
import { readRenderTranslationRows, readRenderTranslations } from "@service/features/cms/field/render-translations.ts";

test("document intents and fixed translations share one read-only render query", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-render-translation-"));
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const group = "cms.render";
    const ready = "cms.render.ready";
    const retired = "cms.render.retired";
    const fixed = "cms.render.fixed";
    const missing = "cms.render.missing";
    const statements: string[] = [];
    const observed = {
      ...database,
      prepare(sql: string) {
        statements.push(sql);
        return database.prepare(sql);
      },
    };
    const translation = createTranslationService({ database: observed, cache });
    await translation.setGroupLocales({ groupKey: group, sourceLocale: "en", locales: ["fr"] });
    for (const key of [ready, fixed]) {
      await translation.submit(group, key, { title: "Source" });
      const source = await readTranslationSource(database, key);
      assert.ok(source);
      await translation.put({ key, locale: "fr", value: { title: "Traduit" }, sourceVersion: source.version, sourceChecksum: source.checksum });
    }
    await prepareTranslationSourceRetirement(database, group, retired, 1).run();
    statements.length = 0;
    const memo = createQueryMemo();
    const [documents, fields, heads] = await withQueryMemo(memo, () => Promise.all([
      translatePageDocuments(database, translation, { siteId: "site", defaultLocale: "en", supportedLocales: ["en", "fr"] }, "fr", [ready, retired]),
      readRenderTranslations(translation, [fixed, missing], "fr", { readOnly: true }),
      readRenderTranslationRows(translation, [ready], "fr", { readOnly: true, includeSourceValue: false }),
    ]));
    assert.equal(documents.complete, true);
    assert.deepEqual(documents.value(ready), { title: "Traduit" });
    assert.equal(documents.value(retired), undefined);
    assert.deepEqual(fields[0]?.record?.value, { title: "Traduit" });
    assert.deepEqual(fields[0]?.source.source, { title: "Source" });
    assert.equal(fields[1], undefined);
    assert.equal(heads[0]?.translation?.source.source, null);
    assert.equal(statements.length, 1);
    assert.match(statements[0]!, /as render_intent_state/);
    const [full] = await withQueryMemo(memo, () => readRenderTranslations(translation, [ready], "fr", { readOnly: true }));
    assert.deepEqual(full?.source.source, { title: "Source" });
    assert.equal(statements.length, 2);
    const [matched, mismatched] = await translation.getManyForRender!([ready, fixed], "fr", {
      sourceChecksums: new Map([[ready, full!.source.checksum], [fixed, "0".repeat(64)]]),
    });
    assert.equal(matched?.translation?.source.source, null);
    assert.deepEqual(matched?.translation?.record?.value, { title: "Traduit" });
    assert.deepEqual(mismatched?.translation?.source.source, { title: "Source" });
    statements.length = 0;
    const [first, second] = await withQueryMemo(createQueryMemo(), () => Promise.all([full!.source.checksum, "0".repeat(64)].map(checksum =>
      readRenderTranslations(translation, [ready], "fr", { readOnly: true, sourceChecksums: new Map([[ready, checksum]]) }))));
    assert.deepEqual(first?.[0]?.source.source, { title: "Source" });
    assert.deepEqual(second?.[0]?.source.source, { title: "Source" });
    assert.equal(statements.length, 1);
  } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
});

test("field translations accept only current owner keys", () => {
  for (const ownerType of ["site", "siteModule", "siteModuleEntry"] as const) {
    assert.deepEqual(parseOwnerTranslationKey(ownerTranslationKey(ownerType, "record")), { ownerType, ownerId: "record" });
  }
  assert.equal(parseOwnerTranslationKey("cms.meta.owner.site.record"), undefined);
  assert.equal(parseOwnerTranslationKey("cms.field.owner.unknown.record"), undefined);
  assert.equal(parseOwnerTranslationKey("cms.field.owner.site."), undefined);
});

test("fixed translation source matching ignores object key order and preserves array order", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-fixed-translation-source-"));
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
    const translation = createTranslationService({ database, cache });
    const schema = compileFixedSchemas([{ key: "product", entryProperties: [{
      key: "cards", type: "array", locale: true, items: { type: "object", fields: [
        { key: "title", type: "text" }, { key: "caption", type: "text" },
      ] },
    }] }])[0]!.entry;
    const key = ownerTranslationKey("siteModuleEntry", "entry");
    const cards = [{ title: "First", caption: "One" }, { title: "Second", caption: "Two" }];
    await translation.setGroupLocales({ groupKey: "cms.test", sourceLocale: "en", locales: ["fr"] });
    await translation.submit("cms.test", key, { cards });
    const source = await translation.readSource(key);
    assert.ok(source);
    const translated = [{ caption: "Un", title: "Premier" }, { caption: "Deux", title: "Deuxième" }];
    await translation.put({ key, locale: "fr", value: { cards: translated }, sourceVersion: source.version, sourceChecksum: source.checksum });
    const read = (values: typeof cards) => readFixedTranslations(translation, schema, "siteModuleEntry",
      new Map([["entry", { cards: values }]]), "fr", { publicOnly: true });
    assert.deepEqual((await read(cards)).items.get("entry"), { cards: translated });
    const reordered = [...cards].reverse();
    const stale = await read(reordered);
    assert.deepEqual(stale.items.get("entry"), { cards: reordered });
    assert.deepEqual(stale.states.get("entry"), { stale: true, complete: false, usable: false });
  } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
});

test("site fields save translations by attribute key and invalidate stale versions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-site-fields-translation-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const translation = createTranslationService({ database, cache, queue: { async enqueue() {} } as unknown as Queue });
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database, () => translation).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const config = await installSiteFieldsFixture(database, [{ key: "title", type: "text", locale: true }]);
    await saveSiteFields(database, { expectedRevision: config.version, values: { title: "Widget shop" } });
    await syncSiteFieldsTranslation(database, translation);
    const key = ownerTranslationKey("site", site.id);
    const source = await translation.readSource(key);
    assert.ok(source);
    await translation.put({ key, locale: "zh", value: { title: "\u80f6\u5e26\u5e97" }, origin: "translated", sourceVersion: source.version });
    assert.equal((await readFixedOwnerValues(database, { ownerType: "site", ownerId: site.id, locale: "zh" }, translation)).fields.title, "\u80f6\u5e26\u5e97");
    const updatedSource = await translation.readSource(key);
    const updatedRecord = await translation.get(key, "zh");
    assert.deepEqual(updatedSource?.source, { title: "Widget shop" });
    assert.deepEqual(updatedRecord?.value, { title: "\u80f6\u5e26\u5e97" });
    assert.equal(updatedRecord?.sourceVersion, updatedSource?.version);
    const fields = await readSiteFields(database);
    assert.ok(fields);
    await saveSiteFields(database, { expectedRevision: fields.revision, values: { title: "New title" } });
    await syncSiteFieldsTranslation(database, translation);
    assert.equal((await readFixedOwnerValues(database, { ownerType: "site", ownerId: site.id, locale: "zh" }, translation)).fields.title, "New title");
  } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
});

test("a late site translation cannot match a recreated source that reuses its version", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-site-recreated-translation-"));
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const queued: TranslationTranslateKeyPayload[] = [];
  const queue = { async enqueue(input: { job: { key: string }; payload: TranslationTranslateKeyPayload }) {
    if (input.job.key === "translation.translate-key") queued.push(input.payload);
  } } as unknown as Queue;
  const translation = createTranslationService({ database, cache, queue });
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database, () => translation).create({
      defaultLocale: "en", supportedLocales: ["en", "fr"], defaultCurrency: "usd",
    });
    const key = ownerTranslationKey("site", site.id);
    const fields = await installSiteFieldsFixture(database, [{ key: "title", type: "text", locale: true }]);
    const original = await saveSiteFields(database, { expectedRevision: fields.version, values: { title: "Old title" } });
    await syncSiteFieldsTranslation(database, translation);
    const old = await readTranslationSource(database, key);
    assert.ok(old);
    const cleared = await saveSiteFields(database, { expectedRevision: original.revision, values: { title: null } });
    await syncSiteFieldsTranslation(database, translation);
    assert.equal(await readTranslationSource(database, key), undefined);
    await saveSiteFields(database, { expectedRevision: cleared.revision, values: { title: "New title" } });
    await syncSiteFieldsTranslation(database, translation);
    const current = await readTranslationSource(database, key);
    assert.ok(current);
    assert.equal(current.version, old.version);
    assert.notEqual(current.checksum, old.checksum);

    await translation.put({
      key, locale: "fr", value: { title: "Ancien" }, origin: "translated",
      sourceVersion: old.version, sourceChecksum: old.checksum,
    });
    assert.deepEqual(await translation.readCachedCurrent([key], "fr"), [undefined]);
    const owner = { ownerType: "site" as const, ownerId: site.id, locale: "fr" };
    assert.equal((await readFixedOwnerValues(database, owner, translation)).fields.title, "New title");
    const rendered = await translatePageDocuments(database, translation, { ...site, siteId: site.id }, "fr", [key]);
    assert.equal(rendered.value(key), undefined);
    assert.equal(rendered.complete, false);
    assert.equal((await translation.readSource(key))?.locales[0]?.status, "expired");

    await translation.retry({ key, locale: "fr" });
    const work = queued.findLast(job => job.key === key && job.locale === "fr");
    assert.ok(work);
    await runTranslateKey({
      database, cache, queue, translation,
      ai: { async run() {
        return { text: "{}", json: { title: "Nouveau" }, model: "test", finishReason: "stop", steps: [], usage: {} };
      } },
    }, work);
    assert.equal((await readFixedOwnerValues(database, owner, translation)).fields.title, "Nouveau");
  } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
});

test("saves structured localized site fields and indexes their references", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-site-structured-migration-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const translation = createTranslationService({ database, cache, queue: { async enqueue() {} } as unknown as Queue });
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database, () => translation).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Product", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key });
    const entries = createCmsEntryService(database);
    const entry = await entries.create(module.id, {});
    const fields = [{ key: "label", label: "Label", type: "text", locale: true }, { key: "product", label: "Product", type: "module", reference: "product" }];
    const config = await installSiteFieldsFixture(database, [{ key: "hero", type: "object", locale: true, fields }]);
    await saveSiteFields(database, { expectedRevision: config.version, values: { hero: { label: "Widget", product: { reference: "module.product", id: entry.id } } } });
    await syncSiteFieldsTranslation(database, translation);
    const key = ownerTranslationKey("site", site.id);
    const source = await translation.readSource(key);
    assert.ok(source);
    await translation.put({ key, locale: "zh", value: { hero: { label: "\u80f6\u5e26" } }, origin: "translated", sourceVersion: source.version });
    await syncSiteFieldsTranslation(database, translation);
    const localized = await readFixedOwnerValues(database, { ownerType: "site", ownerId: site.id, locale: "zh" }, translation);
    assert.deepEqual(localized.fields.hero, { label: "\u80f6\u5e26", product: { reference: "module.product", id: entry.id } });
    await assert.rejects(() => entries.delete(entry.id, entry.revision), /references/);
  } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
});

test("registers page translation sources from active entity entries", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-entity-page-translation-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const queue = { async enqueue() {} } as unknown as Queue;
  const translation = createTranslationService({ database, cache, queue });
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database, () => translation).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: "page" });
    const entry = await createCmsEntryService(database).create(module.id, { page: { routeKey: "/entity", templateKey: "page" } });
    await database.prepare("update cms_pages set content_json=? where id=?").bind(JSON.stringify({ slots: { main: [{ key: "heading", settings: { text: "Entity heading" } }] } }), entry.page!.id).run();
    const catalog: ThemeTranslationCatalog = { layout: { settings: [], messages: {} }, templates: [], sections: [{ key: "heading", settings: [{ type: "text", id: "text", locale: true }], messages: {} }] };
    await registerMissingThemeSources(database, translation, async () => catalog);
    assert.match(JSON.stringify((await translation.readSource(pageDetailBase(cmsSiteOwnerId, module.id, entry.id)))?.source), /Entity heading/);
  } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
});

test("site locale saves keep removed translations and a claimed attempt still commits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-site-translation-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const jobs: { payload: { groupKey?: string; locale?: string; attemptId?: string; version?: number; key?: string; cursor?: string } }[] = [];
  let failQueue = false;
  const queue = {
    async enqueue(input: { payload: { groupKey?: string; locale?: string; attemptId?: string; version?: number; key?: string } }) {
      if (failQueue) throw new Error("Queue unavailable");
      jobs.push(input);
    },
  } as unknown as Queue;
  const translation = createTranslationService({ database, cache, queue });
  const sites = createCmsSiteService(database, () => translation);
  const key = "cms.site.locale-test";
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const created = await sites.create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    await translation.submit(siteTranslationGroup, key, { title: "Menu" });
    assert.equal((await translation.readSource(key))?.targets, 0);

    const added = await sites.update(created.id, { expectedRevision: created.revision, supportedLocales: ["en", "fr", "de"] });
    assert.ok(added);
    assert.deepEqual((await translation.readSource(key))?.locales.map((item) => item.locale), ["de", "fr"]);
    assert.deepEqual(jobs.at(-1)?.payload, { groupKey: siteTranslationGroup });
    await runSyncGroup({ database, queue }, { groupKey: siteTranslationGroup });
    await translation.put({ key, locale: "fr", value: { title: "Menu FR" }, origin: "translated" });

    const removed = await sites.update(created.id, { expectedRevision: added.revision, supportedLocales: ["en"] });
    assert.ok(removed);
    assert.equal((await translation.readSource(key))?.targets, 0);
    assert.deepEqual((await translation.readSource(key))?.locales, []);
    assert.equal((await translation.progress()).declared.targets, 0);
    assert.deepEqual((await translation.get(key, "fr"))?.value, { title: "Menu FR" });

    failQueue = true;
    const saved = await sites.update(created.id, { expectedRevision: removed.revision, supportedLocales: ["en", "de"] });
    assert.ok(saved);
    assert.deepEqual(saved.supportedLocales, ["en", "de"]);
    failQueue = false;
    await database.prepare("delete from translation_work where key = ?").bind(key).run();
    const queued = jobs.length;
    await translation.retry({ key });
    assert.equal(jobs.length > queued, true);
    assert.equal(jobs.at(-1)?.payload.locale, "de");

    await translation.submit(siteTranslationGroup, key, { title: "Updated menu" });
    const dependencies = { database, cache, translation, queue, ai: { async run() { throw new Error("Removed locale called AI"); } } };
    await runTranslateKey(dependencies, { groupKey: siteTranslationGroup, key, version: 2, locale: "fr", attemptId: "00000000-0000-4000-8000-000000000099" });
    await runSyncGroup({ database, queue }, { groupKey: siteTranslationGroup });
    assert.deepEqual((await translation.get(key, "fr"))?.value, { title: "Menu FR" });

    const current = [...jobs].reverse().find((job) => job.payload.locale === "de" && job.payload.attemptId && job.payload.version === 2);
    assert.ok(current?.payload.attemptId);
    let calls = 0;
    await runTranslateKey({ ...dependencies, ai: { async run() {
      calls += 1;
      const currentSite = await sites.get();
      assert.ok(currentSite);
      await sites.update(created.id, { expectedRevision: currentSite.revision, supportedLocales: ["en"] });
      return { text: "{}", json: { title: "Menü" }, model: "test", finishReason: "stop", steps: [], usage: {} };
    } } }, {
      groupKey: siteTranslationGroup,
      key,
      version: current.payload.version ?? 2,
      locale: "de",
      attemptId: current.payload.attemptId,
    });
    assert.equal(calls, 1);
    assert.deepEqual((await translation.get(key, "de"))?.value, { title: "Menü" });
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("CMS recovers a missed group declaration and ignores a delayed older site save", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-site-translation-recovery-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const jobs: { job: { key: string }; payload: { key?: string; groupKey?: string; locale?: string } }[] = [];
  const queue = {
    async enqueue(input: (typeof jobs)[number]) { jobs.push(input); },
  } as unknown as Queue;
  const translation = createTranslationService({ database, cache, queue });
  const sites = createCmsSiteService(database, () => translation);
  const key = "cms.site.recovery-test";
  const loadCatalog = async () => { throw new Error("No theme catalog should be needed"); };
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const created = await sites.create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    await translation.submit(siteTranslationGroup, key, { title: "Menu" });
    const unavailable = createCmsSiteService(database, () => { throw new Error("Translation unavailable"); });
    const committed = await unavailable.update(created.id, {
      expectedRevision: created.revision, supportedLocales: ["en", "fr"],
    });
    assert.ok(committed);
    assert.deepEqual(committed.supportedLocales, ["en", "fr"]);
    assert.deepEqual((await translation.readSource(key))?.locales, []);

    const { handlers } = await import("@service/features/cms/background.ts");
    const capabilities = { database, translation, cache, serviceConfiguration: { allowedOrigins: [] }, themeKey: undefined };
    const reconcile = await handlers.get("schedule:cms.site-translation.reconcile")!
      .create({ get: (name: keyof typeof capabilities) => capabilities[name] } as never);
    await reconcile(undefined as never, {} as never);
    assert.deepEqual((await translation.readSource(key))?.locales.map(item => item.locale), ["fr"]);
    assert.ok(jobs.some(job => job.job.key === "translation.sync-group" && job.payload.groupKey === siteTranslationGroup));
    await runSyncGroup({ database, queue }, { groupKey: siteTranslationGroup });
    assert.ok(jobs.some(job => job.job.key === "translation.translate-key" && job.payload.key === key && job.payload.locale === "fr"));

    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const slowSites = createCmsSiteService(database, () => ({
      ...translation,
      async setGroupLocales(input) {
        entered.resolve();
        await resume.promise;
        return translation.setGroupLocales(input);
      },
    }));
    const slowSave = slowSites.update(created.id, {
      expectedRevision: committed.revision, supportedLocales: ["en", "fr", "de"],
    });
    await Promise.race([entered.promise, slowSave.then(() => { throw new Error("Older declaration was not attempted"); })]);
    try {
      const newest = await sites.update(created.id, {
        expectedRevision: committed.revision + 1, supportedLocales: ["en", "fr", "ja"],
      });
      assert.deepEqual(newest?.supportedLocales, ["en", "fr", "ja"]);
    } finally {
      resume.resolve();
      await slowSave;
    }
    assert.deepEqual((await translation.readSource(key))?.locales.map(item => item.locale), ["fr", "ja"]);
    await reconcileSiteTranslations(database, translation, loadCatalog);
    assert.deepEqual((await translation.readSource(key))?.locales.map(item => item.locale), ["fr", "ja"]);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("CMS independently retries registering historical theme and page sources after a locale save", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-site-migrated-translation-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const jobs: { payload: { groupKey?: string; locale?: string; key?: string } }[] = [];
  const queue = {
    async enqueue(input: { payload: { groupKey?: string; locale?: string; key?: string } }) {
      jobs.push(input);
    },
  } as unknown as Queue;
  const translation = createTranslationService({ database, cache, queue });
  const catalog: ThemeTranslationCatalog = {
    layout: {
      settings: [{ type: "text", id: "brandName", locale: true }],
      messages: { "notice.preview": "Preview copy" },
      slots: [{ key: "header", scope: "layout" }, { key: "footer", scope: "layout" }],
    },
    templates: [{
      key: "plan-a",
      settings: [],
      messages: {},
      slots: [
        { key: "page.top", scope: "template" },
        { key: "page.main", scope: "page" },
        { key: "page.bottom", scope: "template" },
      ],
    }],
    sections: [
      {
        key: "heading",
        settings: [
          { type: "textarea", id: "text", locale: true },
          { type: "array", id: "buttons", items: { type: "object", fields: [{ type: "text", id: "label", locale: true }] } },
        ],
        messages: {},
      },
      {
        key: "banner",
        settings: [{
          type: "array",
          id: "images",
          items: { type: "object", fields: [{ type: "array", id: "texts", items: { type: "object", fields: [{ type: "textarea", id: "text", locale: true }] } }] },
        }],
        messages: {},
      },
      { key: "html", settings: [{ type: "rich", id: "content", locale: true }], messages: {} },
      { key: "header", settings: [{ type: "text", id: "label", locale: true }], messages: {} },
    ],
  };
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const created = await createCmsSiteService(database, () => translation).create({
      defaultLocale: "en",
      supportedLocales: ["en"],
      defaultCurrency: "usd",
    });
    const module = await createCmsModuleService(database).create(created.id, {
      key: "page",
      name: "Pages",
      type: "page",
      routePrefix: "",
    });
    await installEntityFixture(database, module.id, { key: module.key, entryProperties: [{ key: "title", type: "text", locale: true }] });
    const entry = await createCmsEntryService(database).create(module.id, {
      page: { routeKey: "/widget", templateKey: "plan-a.page" },
    });
    assert.ok(entry.page);
    const now = new Date().toISOString();
    const themeId = "theme-1";
    const templateId = "template-1";
    const pageContent: JsonValue = {
      slots: {
        "page.main": [
          { key: "heading", settings: { text: "Page heading", buttons: [{ label: "Read more" }] } },
          { key: "html", settings: { content: { content: [{ type: "text", text: "Rich body" }] } } },
          { key: "banner", settings: { images: [{ texts: [{ text: "Slide line" }] }] } },
        ],
        header: [{ key: "header", settings: { label: "Not page copy" } }],
      },
      settings: { brandName: "Not page brand" },
    };
    const layoutContent = {
      slots: { header: [{ key: "header", settings: { label: "Header label" } }] },
      settings: { brandName: "Example Company" },
    };
    const templateContent = {
      slots: {
        "page.top": [{ key: "heading", settings: { text: "Top heading" } }],
        "page.main": [{ key: "heading", settings: { text: "Not template copy" } }],
      },
      settings: {},
    };
    await database.prepare("update cms_pages set content_json = ? where id = ?").bind(JSON.stringify(pageContent), entry.page.id).run();
    await database.prepare(
      "insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)",
    ).bind(themeId, "Theme", JSON.stringify(layoutContent), now, now).run();
    await database.prepare(
      "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
    ).bind(templateId, themeId, "plan-a.page", "Page", JSON.stringify(templateContent), now, now).run();
    await database.prepare(
      "insert into cms_theme_templates (id, theme_id, key, name, content_json, revision, created_at, updated_at) values (?, ?, ?, ?, ?, 1, ?, ?)",
    ).bind("template-empty", themeId, "plan-a.advertisement", "Ad", JSON.stringify({ slots: {} }), now, now).run();
    await database.prepare("update cms_entry_page set field_title=?,translation_generation=1 where id=?").bind("Hello entry", entry.id).run();
    const pageKey = pageDetailBase(cmsSiteOwnerId, module.id, entry.id);
    const entryKey = ownerTranslationKey("siteModuleEntry", entry.id);
    const layoutKey = layoutDetailBase(cmsSiteOwnerId, themeId);
    const templateKey = templateDetailBase(cmsSiteOwnerId, themeId, templateId);
    const emptyKey = templateDetailBase(cmsSiteOwnerId, themeId, "template-empty");
    assert.equal(await translation.readSource(pageKey), undefined);
    assert.equal(await translation.readSource(entryKey), undefined);

    let catalogLoads = 0;
    const sites = createCmsSiteService(database, () => translation, undefined, () => queue);
    const added = await sites.update(created.id, { expectedRevision: created.revision, supportedLocales: ["en", "fr"] });
    assert.ok(added);
    assert.equal(await translation.readSource(pageKey), undefined);
    const loadCatalog = async () => {
      catalogLoads += 1;
      if (catalogLoads === 1) throw new Error("Theme settings unavailable");
      return catalog;
    };
    await assert.rejects(reconcileSiteTranslations(database, translation, loadCatalog), /Theme settings unavailable/);
    assert.deepEqual((await sites.get())?.supportedLocales, ["en", "fr"]);
    await reconcileSiteTranslations(database, translation, loadCatalog);
    assert.equal(catalogLoads, 2);
    const pageSource = (await translation.readSource(pageKey))?.source;
    const pageJson = JSON.stringify(pageSource);
    assert.equal(pageJson.includes("Page heading"), true);
    assert.equal(pageJson.includes("Read more"), true);
    assert.equal(pageJson.includes("Rich body"), true);
    assert.equal(pageJson.includes("Slide line"), true);
    assert.equal(pageJson.includes("Not page copy"), false);
    assert.equal(pageJson.includes("Not page brand"), false);
    const translated = JSON.parse(pageJson.replaceAll("Page heading", "Titre").replaceAll("Rich body", "Corps").replaceAll("Slide line", "Diapo").replaceAll("Read more", "Lire"));
    const merged = mergeThemeTranslation(pageContent, translated);
    assert.equal(readPath(merged, ["slots", "page.main", 0, "settings", "text"]), "Titre");
    assert.equal(readPath(merged, ["slots", "page.main", 0, "settings", "buttons", 0, "label"]), "Lire");
    assert.equal(readPath(merged, ["slots", "page.main", 1, "settings", "content", "content", 0, "text"]), "Corps");
    assert.equal(readPath(merged, ["slots", "page.main", 2, "settings", "images", 0, "texts", 0, "text"]), "Diapo");
    assert.deepEqual(await reconcileEntityTranslations(database, translation), { processed: 1, failed: 0 });
    assert.deepEqual((await translation.readSource(entryKey))?.source, { title: "Hello entry" });
    const layoutJson = JSON.stringify((await translation.readSource(layoutKey))?.source);
    assert.equal(layoutJson.includes("Example Company"), true);
    assert.equal(layoutJson.includes("Header label"), true);
    assert.equal(layoutJson.includes("Preview copy"), true);
    const templateJson = JSON.stringify((await translation.readSource(templateKey))?.source);
    assert.equal(templateJson.includes("Top heading"), true);
    assert.equal(templateJson.includes("Not template copy"), false);
    assert.equal(await translation.readSource(emptyKey), undefined);
    const noted = await sites.update(added.id, { expectedRevision: added.revision, remark: "kept" });
    assert.ok(noted);
    await reconcileSiteTranslations(database, translation, loadCatalog);
    assert.equal(catalogLoads, 2);
    await runSyncGroup({ database, queue }, { groupKey: siteTranslationGroup });
    const locales = jobs.filter((job) => job.payload.locale === "fr").map((job) => job.payload.key);
    assert.equal(locales.includes(pageKey), true);
    assert.equal(locales.includes(entryKey), true);
    assert.equal(locales.includes(layoutKey), true);
    assert.equal(locales.includes(templateKey), true);
    assert.equal(locales.includes(emptyKey), false);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

function readPath(value: unknown, path: readonly (string | number)[]) {
  let current = value;
  for (const part of path) {
    if (typeof part === "number") {
      if (!Array.isArray(current)) return undefined;
      current = current[part];
      continue;
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = Reflect.get(current, part);
  }
  return current;
}

test("partial translations preserve source copy and independent page composition", () => {
  const settings = { title: "Title", description: "Description" };
  const section = { id: "hero", key: "banner", settings, messages: { more: "More" } };
  const source = { slots: { main: [section, { ...section, id: "removed" }], footer: [section] } };
  for (const blank of ["", "   ", null]) {
    const translated = { title: "\u65e5\u672c\u8a9e", description: blank };
    const expected = { ...settings, title: "\u65e5\u672c\u8a9e" };
    const patch = { slots: { main: { hero: { settings: translated } } } };
    assert.deepEqual(readPath(mergeThemeTranslation(source, patch), ["slots", "main", 0, "settings"]), expected);
    const schema = { type: "object", key: "copy", fields: Object.keys(settings).map(key => ({ key, type: "text" })) };
    assert.deepEqual(mergeTranslatableValue("object", schema, settings, translated), expected);
    const local = { slots: { main: [{ ...section, id: "new" }, { id: "hero", key: "banner", settings: translated }], footer: [] } };
    assert.deepEqual(localizedPageContent(source, local), {
      slots: { main: [local.slots.main[0]!, { ...section, settings: expected }], footer: [] },
    });
  }
});

test("historical theme backfill preserves newer sources and continues past an individual failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-theme-backfill-race-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const translation = createTranslationService({ database, cache });
  const key = (id: string) => layoutDetailBase(cmsSiteOwnerId, id);
  const loadCatalog = async (): Promise<ThemeTranslationCatalog> => ({
    layout: { settings: [{ id: "heading", type: "text", locale: true }], messages: {}, slots: [] },
    templates: [],
    sections: [],
  });
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    await createCmsSiteService(database, () => translation).create({
      defaultLocale: "en", supportedLocales: ["en", "fr"], defaultCurrency: "usd",
    });
    for (const id of ["failed", "updated", "independent"]) {
      const now = new Date().toISOString();
      await database.prepare("insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, ?, ?, 1, ?, ?)")
        .bind(id, id, JSON.stringify({ settings: { heading: "Historical text" } }), now, now).run();
    }
    await assert.rejects(registerMissingThemeSources(database, {
      ...translation,
      async submitIfMissing(groupKey, sourceKey, value, guard) {
        if (sourceKey === key("failed")) throw new Error("Temporary submission failure");
        if (sourceKey === key("updated")) await translation.submit(groupKey, sourceKey, { settings: { heading: "Newer text" } });
        return translation.submitIfMissing(groupKey, sourceKey, value, guard);
      },
    }, loadCatalog), /Temporary submission failure/);
    const newer = await translation.readSource(key("updated"));
    assert.deepEqual(newer?.source, { settings: { heading: "Newer text" } });
    assert.equal(newer?.version, 1);
    assert.deepEqual((await translation.readSource(key("independent")))?.source, { settings: { heading: "Historical text" } });
    assert.equal(await translation.readSource(key("failed")), undefined);
    await registerMissingThemeSources(database, translation, loadCatalog);
    assert.deepEqual((await translation.readSource(key("failed")))?.source, { settings: { heading: "Historical text" } });
    assert.deepEqual(await translation.readSource(key("updated")), newer);
    await registerMissingThemeSources(database, translation, loadCatalog, true);
    assert.equal((await readCmsTranslationStates(database, [key("updated")])).get(key("updated"))?.state, "pending");
    await reconcileCmsTranslationSources(database, translation, loadCatalog);
    assert.deepEqual((await translation.readSource(key("updated")))?.source, { settings: { heading: "Historical text" } });
    assert.equal((await translation.readSource(key("updated")))?.version, 2);
    assert.equal((await translation.readSource(key("independent")))?.version, 1);

    const sharedKey = "cms.layout.concurrent-backfill";
    const inserts = await Promise.all([
      translation.submitIfMissing(siteTranslationGroup, sharedKey, "One"),
      translation.submitIfMissing(siteTranslationGroup, sharedKey, "Two"),
    ]);
    assert.deepEqual(inserts.sort(), [false, true]);
    assert.equal((await translation.readSource(sharedKey))?.version, 1);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("historical owner backfill keeps the retry order of work already marked dirty", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-owner-backfill-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "model", name: "Model", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key, moduleProperties: [{ key: "title", type: "text", locale: true }] });
    const attemptedAt = "2025-01-01T00:00:00.000Z";
    await database.prepare("update cms_modules set translation_generation=3, translation_applied=2, translation_attempted_at=? where id=?")
      .bind(attemptedAt, module.id).run();
    await registerMissingOwnerSources(database);
    const read = () => database.prepare("select translation_generation, translation_attempted_at from cms_modules where id=?").bind(module.id).first();
    assert.deepEqual(await read(), { translation_generation: 3, translation_attempted_at: attemptedAt });
    await database.prepare("update cms_modules set translation_applied=3 where id=?").bind(module.id).run();
    await registerMissingOwnerSources(database);
    assert.deepEqual(await read(), { translation_generation: 4, translation_attempted_at: null });
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("historical theme backfill skips deleted and edited snapshots before dispatch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-theme-backfill-delete-"));
  const database = createSqliteDatabase(join(directory, "site.sqlite"), await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const translation = createTranslationService({ database, cache });
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    await createCmsSiteService(database, () => translation).create({
      defaultLocale: "en", supportedLocales: ["en", "fr"], defaultCurrency: "usd",
    });
    const removedId = crypto.randomUUID();
    const editedId = crypto.randomUUID();
    const now = new Date().toISOString();
    for (const id of [removedId, editedId]) {
      await database.prepare("insert into cms_themes (id, name, content_json, revision, created_at, updated_at) values (?, 'Historical', ?, 1, ?, ?)")
        .bind(id, JSON.stringify({ settings: { heading: "Historical text" } }), now, now).run();
    }
    const themes = createCmsThemeService(database, { translation });
    const loadCatalog = async (): Promise<ThemeTranslationCatalog> => ({
      layout: { settings: [{ id: "heading", type: "text", locale: true }], messages: {}, slots: [] },
      templates: [],
      sections: [],
    });
    await registerMissingThemeSources(database, {
      ...translation,
      async submitIfMissing(...args) {
        if (args[1] === layoutDetailBase(cmsSiteOwnerId, removedId)) {
          assert.equal((await themes.remove(removedId, 1)).deleted, true);
        } else {
          await themes.update(editedId, { expectedRevision: 1, contentJson: JSON.stringify({ settings: { heading: "Current text" } }) });
        }
        return translation.submitIfMissing(...args);
      },
    }, loadCatalog);
    for (const id of [removedId, editedId]) {
      const key = layoutDetailBase(cmsSiteOwnerId, id);
      assert.equal(await translation.readSource(key), undefined);
      assert.equal(await database.prepare("select key from translation_work where key = ?").bind(key).first(), null);
    }
    await reconcileCmsTranslationSources(database, translation, loadCatalog);
    assert.deepEqual((await translation.readSource(layoutDetailBase(cmsSiteOwnerId, editedId)))?.source, {
      settings: { heading: "Current text" },
    });
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("publishes CMS revisions before translating and retries without replaying a save", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-content-translation-"));
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const queue = { async enqueue() {} } as unknown as Queue;
  const translation = createTranslationService({ database, cache, queue });
  const titleSetting = [{ id: "title", type: "text", locale: true }];
  const catalog = async (): Promise<ThemeTranslationCatalog> => ({
    layout: { settings: titleSetting, messages: {} },
    templates: [{ key: "page", settings: titleSetting, messages: {} }],
    sections: [{ key: "hero", settings: titleSetting, messages: {} }],
  });
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database, () => translation).create({
      defaultLocale: "en", supportedLocales: ["en", "fr"], defaultCurrency: "usd",
      domains: [{ host: "content-translation.example", canonicalPolicy: "independent" }],
    });
    const themes = createCmsThemeService(database);
    const layout = await themes.createInitial(site.id, "Layout");
    await themes.ensureInstance({ themeId: layout.id, instanceKey: "page", name: "Page" });
    const template = (await themes.listTemplates(layout.id, 0, 20)).items.find(item => item.key === "page")!;
    const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: "page" });
    const entry = await createCmsEntryService(database).create(module.id, { status: "active", page: { routeKey: "/content", templateKey: "page" } });
    const key = layoutDetailBase(site.id, layout.id);
    const templateKey = templateDetailBase(site.id, layout.id, template.id);
    const pageKey = pageDetailBase(site.id, module.id, entry.id);
    await translation.submit(siteTranslationGroup, key, { settings: { title: "Old" } });
    await translation.put({ key, locale: "fr", value: { settings: { title: "Ancien" } }, origin: "translated" });
    const saveLayout = (expectedRevision: number, title: string) => themes.update(layout.id, {
      expectedRevision, contentJson: JSON.stringify({ settings: { title } }),
      translationJson: JSON.stringify({ settings: { title } }),
    });

    await assert.rejects(themes.update(layout.id, {
      expectedRevision: layout.revision,
      contentJson: JSON.stringify({ settings: { title: "Invalid payload" } }),
      translationJson: "[]",
    }), /Invalid translationJson/);
    assert.equal((await themes.read(layout.id)).revision, layout.revision);
    const second = await saveLayout(layout.revision, "Second");
    const changedTemplate = await themes.updateTemplate(template.id, {
      expectedRevision: template.revision, contentJson: JSON.stringify({ settings: { title: "Template" } }),
    });
    const changedPage = await themes.updatePageDocument({
      pageId: entry.page!.id, entryId: entry.id, expectedRevision: entry.revision,
      contentJson: JSON.stringify({ slots: { main: [{ id: "abc", key: "hero", settings: { title: "Page" } }] } }),
    });
    assert.equal(changedTemplate.revision, template.revision + 1);
    assert.equal(changedPage.revision, entry.revision + 1);
    const pending = await translatePageDocuments(database, translation, { ...site, siteId: site.id }, "fr", [key]);
    assert.equal(pending.complete, false);
    assert.deepEqual(translatedDocument(pending.value(key), { settings: { title: "Second" } }), { settings: { title: "Second" } });

    const failed = await reconcileCmsTranslationSources(database, {
      ...translation,
      async submitGuarded() { throw new Error("Translation unavailable"); },
    }, catalog);
    assert.equal(failed.failed, 3);
    assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "pending");
    assert.deepEqual((await translation.readSource(key))?.source, { settings: { title: "Old" } });

    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const slow = reconcileCmsTranslationSources(database, {
      ...translation,
      async submitGuarded(...args) {
        if (args[1] === key) {
          entered.resolve();
          await release.promise;
        }
        return translation.submitGuarded(...args);
      },
    }, catalog);
    await entered.promise;
    try {
      await saveLayout(second.revision, "Latest");
      assert.deepEqual(await reconcileCmsTranslationSources(database, translation, catalog), { failed: 0 });
    } finally {
      release.resolve();
      await slow;
    }
    assert.deepEqual((await translation.readSource(key))?.source, { settings: { title: "Latest" } });
    assert.deepEqual((await translation.readSource(templateKey))?.source, { settings: { title: "Template" } });
    assert.match(JSON.stringify((await translation.readSource(pageKey))?.source), /"title":"Page"/);
    assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "ready");

    const repeated = await saveLayout(second.revision + 1, "Latest");
    assert.equal(repeated.revision, second.revision + 1);
    assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "ready");

    await saveLayout(second.revision + 1, "Saved before worker failure");
    const afterCommit = await reconcileCmsTranslationSources(database, {
      ...translation,
      async submitGuarded(...args) {
        await translation.submitGuarded(...args);
        throw new Error("Worker stopped after source commit");
      },
    }, catalog);
    assert.equal(afterCommit.failed, 1);
    const version = (await translation.readSource(key))?.version;
    assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "pending");
    await reconcileCmsTranslationSources(database, translation, catalog);
    assert.equal((await translation.readSource(key))?.version, version);
    assert.equal((await readCmsTranslationStates(database, [key])).get(key)?.state, "ready");
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("serves a complete localized page when none of its documents have translatable copy", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-empty-translation-"));
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  const cache = await openCache({ CACHE_DIR: join(directory, "cache") });
  const queue = { async enqueue() {} } as unknown as Queue;
  const translation = createTranslationService({ database, cache, queue });
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database, () => translation).create({
      defaultLocale: "en", supportedLocales: ["en", "fr"], defaultCurrency: "usd",
      domains: [{ host: "empty-translation.example", canonicalPolicy: "independent" }],
    });
    const themes = createCmsThemeService(database);
    const layout = await themes.createInitial(site.id, "Layout");
    await themes.ensureInstance({ themeId: layout.id, instanceKey: "page", name: "Page" });
    const template = (await themes.listTemplates(layout.id, 0, 20)).items.find(item => item.key === "page")!;
    const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, { key: "page" });
    const entry = await createCmsEntryService(database).create(module.id, { status: "active", page: { routeKey: "/empty", templateKey: "page" } });
    const body = { content: [{ id: "empty-block", type: "paragraph", content: [] }] };
    await themes.updatePageDocument({
      pageId: entry.page!.id, entryId: entry.id, expectedRevision: entry.revision,
      contentJson: JSON.stringify({ settings: { body }, slots: { main: [{ id: "abc", key: "image", settings: { fullWidth: true } }] } }),
      translationJson: "{}",
    });
    await reconcileCmsTranslationSources(database, translation, async () => ({
      layout: { settings: [], messages: {} }, templates: [], sections: [],
    }));
    const keys = [layoutDetailBase(site.id, layout.id), templateDetailBase(site.id, layout.id, template.id), pageDetailBase(site.id, module.id, entry.id)];
    const states = await readCmsTranslationStates(database, keys);
    assert.deepEqual(keys.map(key => states.get(key)?.state), ["empty", "empty", "empty"]);
    for (const key of keys) assert.equal(await translation.readSource(key), undefined);
    const page = await themes.readPageDocument(entry.page!.id);
    await themes.updatePageDocument({
      pageId: entry.page!.id, entryId: entry.id, expectedRevision: page.revision,
      contentJson: page.contentJson,
      translationJson: JSON.stringify({ settings: { body } }),
    });
    assert.equal((await readCmsTranslationStates(database, keys)).get(keys[2]!)?.state, "empty");
    const payload = await createPublicPageService(database, undefined, translation).get({
      host: "empty-translation.example", path: "/fr/empty",
    });
    assert.equal(payload.kind, "page");
    assert.equal(payload.translationComplete, true);

    const fields = await installSiteFieldsFixture(database, [
      { key: "display", type: "object", locale: true, fields: [
        { key: "columns", type: "number" },
        { key: "label", type: "text", locale: true },
      ] },
      { key: "body", type: "rich", locale: true },
      { key: "internal", type: "text", locale: true, visibility: "private" },
    ]);
    const saved = await saveSiteFields(database, { expectedRevision: fields.version, values: { display: { columns: 2 } } });
    const readWithoutTranslation = () => createPublicPageService(database).get({
      host: "empty-translation.example", path: "/fr/empty",
    });
    const emptyFields = await readWithoutTranslation();
    assert.equal(emptyFields.kind, "page");
    assert.deepEqual(emptyFields.fields.site?.display, { columns: 2 });
    assert.equal(emptyFields.translationComplete, true);

    const richFields = await saveSiteFields(database, {
      expectedRevision: saved.revision, values: { body: { ...body, references: [] } },
    });
    await syncSiteFieldsTranslation(database, translation);
    assert.equal(await translation.readSource(ownerTranslationKey("site", site.id)), undefined);
    assert.equal((await readWithoutTranslation()).translationComplete, true);
    const withService = await createPublicPageService(database, undefined, translation).get({
      host: "empty-translation.example", path: "/fr/empty",
    });
    assert.equal(withService.translationComplete, true);

    const internal = await saveSiteFields(database, {
      expectedRevision: richFields.revision, values: { internal: "Internal note" },
    });
    await syncSiteFieldsTranslation(database, translation);
    const storedPrivateSource = await translation.readSource(ownerTranslationKey("site", site.id));
    assert.ok(storedPrivateSource);
    assert.match(JSON.stringify(storedPrivateSource.source), /"internal":"Internal note"/);
    const onlyPrivateCopy = await createPublicPageService(database, undefined, translation).get({
      host: "empty-translation.example", path: "/fr/empty",
    });
    assert.equal(onlyPrivateCopy.kind, "page");
    assert.equal(onlyPrivateCopy.fields.site?.internal, undefined);
    assert.equal(onlyPrivateCopy.translationComplete, true);
    assert.equal((await readWithoutTranslation()).translationComplete, true);

    await saveSiteFields(database, { expectedRevision: internal.revision, values: { display: { columns: 2, label: "Products" } } });
    const withCopy = await readWithoutTranslation();
    assert.equal(withCopy.kind, "page");
    assert.deepEqual(withCopy.fields.site?.display, { columns: 2, label: "Products" });
    assert.equal(withCopy.translationComplete, false);

    await syncSiteFieldsTranslation(database, translation);
    await translation.put({
      key: ownerTranslationKey("site", site.id), locale: "fr", origin: "translated",
      value: { display: { label: "Produits" } },
    });
    const localized = await createPublicPageService(database, undefined, translation).get({
      host: "empty-translation.example", path: "/fr/empty",
    });
    assert.equal(localized.kind, "page");
    assert.deepEqual(localized.fields.site?.display, { columns: 2, label: "Produits" });
    assert.equal(localized.fields.site?.internal, undefined);
    assert.equal(localized.translationComplete, true);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});
