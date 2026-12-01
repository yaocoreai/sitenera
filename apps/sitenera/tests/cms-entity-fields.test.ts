import { installEntityFixture } from "./cms-entity-fixture.ts";
import { compileEntityLayout } from "@service/features/cms/entry/entity-layout.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsEntryService, pageFixedEntries } from "@service/features/cms/entry/service.ts";
import { compileFixedSchemas } from "@service/features/cms/entry/fixed-schema.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { readFixedModuleSchema } from "@service/features/cms/entry/fixed-config.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import { markModuleTranslationDirty, reconcileFixedTranslations, syncFixedModuleTranslation } from "@service/features/cms/entry/fixed-translation-sync.ts";
import type { Translation } from "@service/common/translation/contracts.ts";
import { applyCmsTranslationRecord, handlers as cmsBackgroundHandlers } from "@service/features/cms/background.ts";
import { readModuleFields, saveFixedModuleValues } from "@service/features/cms/module/fixed-fields.ts";
import { readFixedOwnerValues, saveFixedOwnerValues } from "@service/features/cms/entry/fixed-owner-service.ts";
import { resolvePublicRefs } from "@service/features/cms/page/ref-type.ts";
import { appCms } from "@service/app/cms.ts";
import { overlayLocalizedFields, readFields } from "@service/features/cms/page/fields.ts";
import { generatePageSeoLocales } from "@service/features/cms/seo/generate.ts";
import { readCommentAdminTarget } from "@service/features/cms/comment-target.ts";
import { cmsConfigFrom } from "@service/features/cms/site/document.ts";
import { readCmsEntryLabels } from "@service/features/cms/service.ts";
import { readFixedTranslations } from "@service/features/cms/entry/fixed-translation-read.ts";
import { ownerTranslationKey } from "@service/features/cms/field/owner-translation.ts";
import { moduleReference } from "@service/features/cms/module/field-reference.ts";
import { readEntityLayout } from "@service/features/cms/entry/entity-layout.ts";
import { writeEntityFields } from "@service/features/cms/entry/entity-values.ts";
import { markEntityTranslationDirty, reconcileEntityTranslations, syncEntityEntryTranslation } from "@service/features/cms/entry/entity-translation-sync.ts";
import { listAdminDefinitions } from "@service/features/cms/field/fixed-definitions.ts";

test("fixed fields read translations in batches and reject stale or unsynchronized sources", async () => {
  const schema = compileFixedSchemas([{ key: "product", entryProperties: [{ key: "title", label: "Title", type: "text", locale: true }] }])[0]!.entry;
  const fields = new Map([["current", { title: "Widget" }], ["stale", { title: "Widget" }], ["dirty", { title: "New widget" }], ["missing", { title: "Widget" }]]);
  let calls = 0;
  const translation = {
    async getManyWithSource(keys: readonly string[], locale: string) {
      calls += 1;
      assert.equal(locale, "zh");
      return keys.map((key) => {
        const id = key.split(".").at(-1)!;
        if (id === "missing") return undefined;
        return { source: { key, groupKey: "site", sourceLocale: "en", source: { title: "Widget" }, checksum: "", version: 2, updatedAt: "" },
          record: { key, locale, value: { title: "\u80f6\u5e26" }, revision: 1, sourceChecksum: null, sourceVersion: id === "stale" ? 1 : 2, origin: "translated", createdAt: "", updatedAt: "" } };
      });
    },
  } as unknown as Translation;
  const result = await readFixedTranslations(translation, schema, "siteModuleEntry", fields, "zh");
  assert.equal(calls, 1);
  assert.equal(result.items.get("current")?.title, "\u80f6\u5e26");
  assert.equal(result.items.get("stale")?.title, "Widget");
  assert.equal(result.items.get("dirty")?.title, "New widget");
  assert.equal(result.items.get("missing")?.title, "Widget");
  assert.deepEqual(result.states.get("current"), { stale: false, usable: true, complete: true });
  assert.deepEqual(result.states.get("stale"), { stale: true, usable: false, complete: false });
  assert.deepEqual(result.states.get("dirty"), { stale: true, usable: false, complete: false });
});

test("cached field translations skip the database while the source checksum matches", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-translation-cache-"));
  const sqlite = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
    const cache = await openCache({ CACHE_DIR: join(root, "cache") });
    let queries = 0;
    const database = {
      prepare(query: string) {
        queries += 1;
        return sqlite.prepare(query);
      },
      batch(statements: Parameters<typeof sqlite.batch>[0]) {
        queries += 1;
        return sqlite.batch(statements);
      },
    };
    const translation = createTranslationService({ cache, database });
    const schema = compileFixedSchemas([{ key: "product", entryProperties: [{ key: "title", label: "Title", type: "text", locale: true }] }])[0]!.entry;
    await translation.setGroupLocales({ groupKey: "site", sourceLocale: "en", locales: ["zh"] });
    await translation.submit("site", ownerTranslationKey("siteModuleEntry", "current"), { title: "Widget" }, [{ locale: "zh", value: { title: "\u80f6\u5e26" } }]);
    queries = 0;
    const fields = new Map([["current", { title: "Widget" }]]);
    const first = await readFixedTranslations(translation, schema, "siteModuleEntry", fields, "zh");
    assert.equal(first.items.get("current")?.title, "\u80f6\u5e26");
    assert.equal(first.states.get("current")?.complete, true);
    assert.equal(queries, 0);
    const second = await readFixedTranslations(translation, schema, "siteModuleEntry", fields, "zh");
    assert.equal(second.items.get("current")?.title, "\u80f6\u5e26");
    assert.equal(queries, 0);

    const twoFields = compileFixedSchemas([{ key: "product", entryProperties: [
      { key: "title", label: "Title", type: "text", locale: true },
      { key: "subtitle", label: "Subtitle", type: "text", locale: true },
    ] }])[0]!.entry;
    const key = ownerTranslationKey("siteModuleEntry", "historical");
    await translation.submit("site", key, { title: "Widget", subtitle: "Roll" }, [{ locale: "zh", value: { title: "\u80f6\u5e26", subtitle: "\u5377" } }]);
    const read = (title: string) => readFixedTranslations(translation, twoFields, "siteModuleEntry", new Map([["historical", { subtitle: "Roll", title }]]), "zh");
    assert.equal((await read("Widget")).items.get("historical")?.title, "\u80f6\u5e26");
    assert.equal((await read("Edited title")).states.get("historical")?.usable, false);
  } finally {
    sqlite.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("fixed entry pages read translated fields without locale tables and hide private source fields", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-direct-translation-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definition = [{ key: "product", moduleProperties: [{ key: "caption", label: "Caption", type: "text", locale: true }], entryProperties: [
      { key: "title", label: "Title", type: "text", locale: true },
      { key: "secret", label: "Secret", type: "text", locale: true, visibility: "private" },
    ] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Product", type: "model" });
    await installEntityFixture(database, module.id, definition.find(item => item.key === module.key)!);
    await saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: module.revision, values: { caption: "Catalog" } });
    const entry = await createCmsEntryService(database).create(module.id, {});
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { title: "Widget", secret: "Private" } });
    const schema = (await readFixedModuleSchema(database, "product"))!.entry;
    await database.prepare("update cms_entry_product set translation_applied=translation_generation where id=?").bind(entry.id).run();
    const reads: unknown[] = [];
    const batches: (readonly string[])[] = [];
    const moduleKey = ownerTranslationKey("siteModule", module.id);
    const translation = {
      async getManyWithSource(keys: readonly string[], locale: string, options: unknown) {
        reads.push(options);
        batches.push(keys);
        return keys.map((key) => locale === "ja-jp" ? undefined : ({
          source: { key, groupKey: "site", sourceLocale: "en", source: key === moduleKey ? { caption: "Catalog" } : { title: "Widget", secret: "Private" }, checksum: "", version: 1, updatedAt: "" },
          record: { key, locale, value: key === moduleKey ? { caption: "目录" } : { title: "\u80f6\u5e26", secret: "\u79c1\u6709" }, revision: 1, sourceChecksum: null, sourceVersion: 1, origin: "translated", createdAt: "", updatedAt: "" },
        }));
      },
    } as unknown as Translation;
    const row = await database.prepare("select * from cms_entry_product where id=?").bind(entry.id).first<Record<string, unknown>>();
    assert.ok(row);
    const page = await pageFixedEntries(withD1ParameterLimit(database), schema, [row], "zh", "en", module.id, "product", { entityLayout: compileEntityLayout({ key: module.key, entry: schema }), openOnly: true, fieldKeys: ["title"], translation });
    assert.equal(page.complete, true);
    assert.deepEqual(page.items[0]?.fields, { title: "\u80f6\u5e26" });
    const entries = createCmsEntryService(database, { translation });
    const query = { fieldKeys: ["title"] };
    const publicOptions = { publicAccess: true, deferTranslation: true };
    const localized = await entries.query(module.id, { ...query, locale: "zh" }, publicOptions);
    assert.ok(localized.deferredTranslation);
    const rendered = await localized.deferredTranslation();
    assert.equal(rendered.complete, true);
    assert.deepEqual(rendered.items[0]?.fields, { title: "\u80f6\u5e26" });
    assert.deepEqual(reads.at(-1), { requireRecord: true, repairCache: false });
    const missing = await entries.query(module.id, { ...query, locale: "ja-jp" }, publicOptions);
    assert.ok(missing.deferredTranslation);
    const fallback = await missing.deferredTranslation();
    assert.equal(fallback.complete, false);
    assert.deepEqual(fallback.items[0]?.fields, { title: "Widget" });
    const owners = [{ moduleId: module.id, ownerId: entry.id, scope: "entry" }, { moduleId: module.id, ownerId: module.id, scope: "module" }] as const;
    const pageFields = await readFields(withD1ParameterLimit(database), owners);
    const firstPageBatch = batches.length;
    assert.equal(await overlayLocalizedFields(database, translation, { siteId: site.id, defaultLocale: "en", supportedLocales: ["en", "zh"] }, "zh", pageFields), true);
    assert.deepEqual(pageFields.map((field) => [field.key, field.value]), [["title", "\u80f6\u5e26"], ["caption", "目录"]]);
    assert.deepEqual(batches.slice(firstPageBatch), [[moduleKey, ownerTranslationKey("siteModuleEntry", entry.id)]]);
    assert.equal((await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: entry.id, locale: "zh" }, translation)).fields.title, "\u80f6\u5e26");
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("entity queries, copies and counts read the entity table", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-query-service-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definition = [{ key: "product", entryProperties: [{ key: "title", label: "Title", type: "text", summary: "title" }, { key: "secret", label: "Secret", type: "text", visibility: "private" }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Product", type: "model" });
    await installEntityFixture(database, module.id, definition.find(item => item.key === module.key)!);
    const entries = createCmsEntryService(database);
    const remark = "Adhesive Widget / Double Sided Widget\nSelf-adhesive Label / Film Raw Material";
    const entry = await entries.create(module.id, { remark });
    assert.equal(entry.page, null);
    assert.equal(entry.remark, remark);
    assert.equal((await entries.query(module.id, { keyword: "film raw material" })).total, 1);
    assert.equal((await entries.query(module.id, { keyword: "film raw material" }, { openOnly: true })).total, 0);
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { title: "Widget", secret: "Private" } });
    const schema = (await readFixedModuleSchema(database, "product"))!;
    const result = await entries.query(module.id, { filters: [{ field: "title", operator: "eq", value: "Widget" }] }, { openOnly: true });
    assert.equal(result.total, 1);
    assert.deepEqual(result.items[0]?.fields, { title: "Widget" });
    assert.deepEqual((await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: entry.id })).fields, { title: "Widget", secret: "Private" });
    const pageFields = await readFields(database, [{ moduleId: module.id, ownerId: entry.id, scope: "entry" }]);
    assert.deepEqual(pageFields.map((field) => [field.key, field.value]), [["title", "Widget"]]);
    assert.equal((await readCmsEntryLabels(database, [entry.id])).get(entry.id), "Widget");
    assert.equal((await readCommentAdminTarget(database, cmsConfigFrom(database), "cms.entry", entry.id)).title, "Widget");
    const resolved = await resolvePublicRefs({ database, host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] }, locale: "en", catalog: appCms.types, initial: [{ reference: "module.product", id: entry.id }] });
    assert.deepEqual((resolved.refs.module?.product?.[0] as { fields?: Record<string, unknown> })?.fields, { title: "Widget" });
    assert.equal((await entries.get(entry.id))?.display, "Widget");
    const created = await entries.create(module.id, {});
    const updated = await entries.update(created.id, { expectedRevision: created.revision, status: "inactive" });
    assert.equal(updated.status, "inactive");
    assert.equal((await saveFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: created.id, expectedRevision: updated.revision, values: { title: "New widget" } })).revision, 3);
    assert.equal((await entries.query(module.id, { keyword: "new widget" }, { openOnly: true })).total, 1);
    assert.equal((await entries.list(module.id, { offset: 0, limit: 10 })).total, 2);
    assert.deepEqual(await moduleReference.list(database, site.id, [entry.id], module.id), [{ reference: "module.product", id: entry.id }]);
    assert.deepEqual(await moduleReference.get(database, site.id, entry.id), { reference: "module.product", id: entry.id });
    assert.deepEqual((await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: entry.id })).fields, { title: "Widget", secret: "Private" });
    assert.equal((await entries.get(entry.id))?.display, "Widget");
    assert.equal((await readCmsEntryLabels(database, [entry.id])).get(entry.id), "Widget");
    assert.equal((await readCommentAdminTarget(database, cmsConfigFrom(database), "cms.entry", entry.id)).title, "Widget");
    assert.equal((await createCmsModuleService(withD1ParameterLimit(database)).get(module.id))?.entryCount, 2);
    const afterRemoval = await resolvePublicRefs({ database, host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] }, locale: "en", catalog: appCms.types, initial: [{ reference: "module.product", id: entry.id }] });
    assert.deepEqual((afterRemoval.refs.module?.product?.[0] as { fields?: Record<string, unknown> })?.fields, { title: "Widget" });
    const copy = await entries.copy(entry.id, {});
    assert.equal(copy.remark, remark);
    assert.deepEqual((await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: copy.id })).fields, { title: "Widget", secret: "Private" });
    assert.ok(await database.prepare("select 1 from cms_index_search where owner_id=? and search_text=?").bind(copy.id, "widget").first());
    assert.equal((await database.prepare("select translation_generation from cms_entry_product where id=?").bind(copy.id).first<{ translation_generation: number }>())?.translation_generation, 0);
    await entries.delete(copy.id, copy.revision);
    assert.equal(await entries.get(copy.id), undefined);
    assert.equal(await database.prepare("select 1 from cms_index_search where owner_id=?").bind(copy.id).first(), null);
    let lostResponse = false;
    const ambiguous = new Proxy(database, { get(target, key, receiver) {
      if (key !== "batch") return Reflect.get(target, key, receiver);
      return async (statements: Parameters<typeof database.batch>[0]) => {
        const result = await target.batch(statements);
        if (!lostResponse && statements.some((statement) => /insert into "cms_entry_product"/i.test((statement as unknown as { bound: { query: string } }).bound.query))) { lostResponse = true; throw new Error("response lost after commit"); }
        return result;
      };
    } });
    const recovered = await createCmsEntryService(ambiguous).copy(entry.id, {});
    assert.equal((await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: recovered.id })).fields.title, "Widget");
    await entries.delete(recovered.id, recovered.revision);
    assert.equal((await createCmsModuleService(database).get(module.id))?.entryCount, 2);
    assert.equal((await createCmsModuleService(database).list(site.id, { offset: 0, limit: 10 })).items[0]?.entryCount, 2);
    const noDefinitions = new Proxy(database, { get(target, key, receiver) {
      if (key !== "prepare") return Reflect.get(target, key, receiver);
      return (sql: string) => { if (!sql.includes("sqlite_master")) assert.doesNotMatch(sql, /cms_meta_property_definitions/i); return target.prepare(sql); };
    } });
    assert.deepEqual((await createCmsEntryService(noDefinitions).schema(module.id, { openOnly: true })).fields.map((field) => field.key), ["title"]);
    const definitions = await listAdminDefinitions(noDefinitions, { ownerType: "siteModule", ownerId: module.id, offset: 0, limit: 1 });
    assert.equal(definitions.total, 2);
    assert.equal(definitions.items[0]?.key, "title");
    assert.equal(definitions.items[0]?.targetType, "siteModuleEntry");
    await database.prepare("drop table cms_entry_product").run();
    await assert.rejects(() => moduleReference.list(database, site.id, [entry.id], module.id));
    assert.equal((await entries.query(module.id, {}, { openOnly: true })).total, 0);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});


test("an older entity translation submission cannot leave the latest source overwritten", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-translation-race-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "product", entryProperties: [{ key: "title", type: "text", locale: true }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Product", type: "model" });
    await installEntityFixture(database, module.id, definitions.find(item => item.key === module.key)!);
    const entry = await createCmsEntryService(database).create(module.id, {});
    const schema = (await readFixedModuleSchema(database, "product"))!;
    const layout = (await readEntityLayout(database, module.id, schema))!;
    await writeEntityFields(database, schema.entry, layout, { entryId: entry.id, expectedRevision: 1, sourceLocale: "en", values: { title: "Old" } });
    let source: { source: unknown; version: number } | undefined;
    let duringSubmit: (() => Promise<void>) | undefined;
    let failAfterSubmit = false;
    const translation = {
      async readSource() { return source; },
      async submit(_group: string, _key: string, value: unknown) {
        if (duringSubmit) { const run = duringSubmit; duringSubmit = undefined; await run(); }
        source = { source: value, version: (source?.version ?? 0) + 1 };
        if (failAfterSubmit) { failAfterSubmit = false; throw new Error("submission failed after write"); }
      },
      async list() { return { items: [] }; },
      async clear() { source = undefined; },
    } as unknown as Translation;
    duringSubmit = async () => {
      await writeEntityFields(database, schema.entry, layout, { entryId: entry.id, expectedRevision: 2, sourceLocale: "en", values: { title: "New" } });
      assert.deepEqual(await syncEntityEntryTranslation(database, translation, layout.moduleKey, entry.id), { synced: true, retry: false });
    };
    assert.deepEqual(await syncEntityEntryTranslation(database, translation, layout.moduleKey, entry.id), { synced: false, retry: true });
    assert.deepEqual(source?.source, { title: "Old" });
    assert.deepEqual(await reconcileEntityTranslations(database, translation), { processed: 1, failed: 0 });
    assert.deepEqual(source?.source, { title: "New" });
    await writeEntityFields(database, schema.entry, layout, { entryId: entry.id, expectedRevision: 3, sourceLocale: "en", values: { title: "Intermediate" } });
    duringSubmit = async () => {
      await writeEntityFields(database, schema.entry, layout, { entryId: entry.id, expectedRevision: 4, sourceLocale: "en", values: { title: "Latest" } });
      assert.deepEqual(await syncEntityEntryTranslation(database, translation, layout.moduleKey, entry.id), { synced: true, retry: false });
      failAfterSubmit = true;
    };
    await assert.rejects(() => syncEntityEntryTranslation(database, translation, layout.moduleKey, entry.id), /submission failed after write/);
    assert.deepEqual(source?.source, { title: "Intermediate" });
    assert.deepEqual(await reconcileEntityTranslations(database, translation), { processed: 1, failed: 0 });
    assert.deepEqual(source?.source, { title: "Latest" });
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});

test("concurrent parent updates cannot form a cycle between entity entries", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-parent-race-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "product", entryProperties: [] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", parentKey: "product", name: "Product", type: "model" });
    await installEntityFixture(database, module.id, definitions.find(item => item.key === module.key)!);
    const entries = createCmsEntryService(database);
    const first = await entries.create(module.id, {});
    const second = await entries.create(module.id, {});
    let intercepted = false;
    const racing = new Proxy(database, { get(target, key, receiver) {
      if (key !== "batch") return Reflect.get(target, key, receiver);
      return async (statements: Parameters<typeof database.batch>[0]) => {
        if (!intercepted && statements.some((statement) => /update "cms_entry_product" set parent_entry_id/i.test((statement as unknown as { bound: { query: string } }).bound.query))) {
          intercepted = true;
          await entries.update(second.id, { expectedRevision: second.revision, parentEntryId: first.id });
        }
        return target.batch(statements);
      };
    } });
    await assert.rejects(() => createCmsEntryService(racing).update(first.id, { expectedRevision: first.revision, parentEntryId: second.id }), /parent chain changed/);
    assert.equal((await entries.get(first.id))?.parentEntryId, null);
    assert.equal((await entries.get(second.id))?.parentEntryId, first.id);
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});

test("entity page updates write page status and SEO from the entity field", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-page-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "page", entryProperties: [{ key: "title", type: "text", locale: true }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
    await installEntityFixture(database, module.id, definitions.find(item => item.key === module.key)!);
    const entries = createCmsEntryService(database);
    const entry = await entries.create(module.id, { page: { routeKey: "/entity-page", templateKey: "page" } });
    assert.ok(entry.page);
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 1, values: { title: "Entity page" } });
    let prompt = "";
    await generatePageSeoLocales(database, { async run(input) { prompt = input.prompt ?? ""; return { json: { locales: [{ locale: "en", title: "SEO", description: "", keywords: "" }] } } as never; } }, { pageId: entry.page.id, locales: ["en"] });
    assert.equal(JSON.parse(prompt).page.fields.entry.title, "Entity page");
    const updated = await entries.update(entry.id, { expectedRevision: 2, status: "inactive" });
    assert.equal(updated.status, "inactive");
    assert.equal((await database.prepare("select status from cms_pages where id=?").bind(entry.page.id).first<{ status: string }>())?.status, "inactive");
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("entity translation synchronization preserves concurrent events and indexes current translations", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-translation-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "product", entryProperties: [{ key: "title", type: "text", locale: true }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Product", type: "model" });
    await installEntityFixture(database, module.id, definitions.find(item => item.key === module.key)!);
    const entries = createCmsEntryService(database);
    const entry = await entries.create(module.id, {});
    const schema = (await readFixedModuleSchema(database, "product"))!;
    const layout = (await readEntityLayout(database, module.id, schema))!;
    await writeEntityFields(database, schema.entry, layout, { entryId: entry.id, expectedRevision: 1, sourceLocale: "en", values: { title: "Widget" } });
    let source: { source: unknown; version: number } | undefined;
    let race = true;
    const translation = {
      async readSource() { return source; },
      async submit(_group: string, _key: string, value: unknown) { source = { source: value, version: 1 }; },
      async list() {
        if (race) { race = false; await database.prepare(`update "${layout.table}" set translation_generation=translation_generation+1 where id=?`).bind(entry.id).run(); }
        return { items: [{ locale: "zh", sourceVersion: 1, value: { title: "\u80f6\u5e26" } }] };
      },
      async clear() { source = undefined; },
    } as unknown as Translation;
    assert.deepEqual(await syncEntityEntryTranslation(withD1ParameterLimit(database), translation, layout.moduleKey, entry.id), { synced: false, retry: true });
    assert.deepEqual(await syncEntityEntryTranslation(withD1ParameterLimit(database), translation, layout.moduleKey, entry.id), { synced: true, retry: false });
    const row = await database.prepare(`select translation_generation,translation_applied from "${layout.table}" where id=?`).bind(entry.id).first<{ translation_generation: number; translation_applied: number }>();
    assert.deepEqual(row, { translation_generation: 2, translation_applied: 2 });
    const search = await database.prepare("select search_text from cms_index_search where owner_id=? and locale=?").bind(entry.id, "zh").first<{ search_text: string }>();
    assert.equal(search?.search_text, "\u80f6\u5e26");
    const localizedMatches = async () => (await entries.query(module.id, { locale: "zh", keyword: "\u80f6\u5e26" }, { openOnly: true })).total;
    const readPageTitle = async () => {
      const fields = await readFields(database, [{ moduleId: module.id, ownerId: entry.id, scope: "entry" }]);
      const translations = { async getManyWithSource() { return [{ source, record: { sourceVersion: 1, value: { title: "\u80f6\u5e26" } } }]; } } as unknown as Translation;
      const complete = await overlayLocalizedFields(database, translations, { siteId: site.id, defaultLocale: "en", supportedLocales: ["en", "zh"] }, "zh", fields);
      return { complete, title: fields.find(field => field.key === "title")?.value };
    };
    assert.equal(await localizedMatches(), 1);
    assert.deepEqual(await readPageTitle(), { complete: true, title: "\u80f6\u5e26" });
    assert.equal((await markEntityTranslationDirty(withD1ParameterLimit(database), entry.id))?.moduleId, module.id);
    assert.deepEqual(await readPageTitle(), { complete: false, title: "Widget" });
    assert.equal(await localizedMatches(), 0);
    assert.deepEqual(await reconcileEntityTranslations(withD1ParameterLimit(database), translation), { processed: 1, failed: 0 });
    assert.equal(await localizedMatches(), 1);
    assert.deepEqual(await readPageTitle(), { complete: true, title: "\u80f6\u5e26" });
    const completed = await database.prepare(`select translation_generation,translation_applied from "${layout.table}" where id=?`).bind(entry.id).first<{ translation_generation: number; translation_applied: number }>();
    assert.deepEqual(completed, { translation_generation: 3, translation_applied: 3 });
    await markEntityTranslationDirty(database, entry.id);
    const withoutLocalizedTitle = { key: "product", moduleProperties: [], entryProperties: [{ key: "title", type: "text" }] };
    const changeDuringProjection = {
      ...translation,
      async list() {
        await database.prepare("update cms_modules set fixed_schema_json=? where id=?").bind(JSON.stringify(withoutLocalizedTitle), module.id).run();
        return { items: [{ locale: "zh", sourceVersion: 1, value: { title: "Stale" } }] };
      },
    } as unknown as Translation;
    assert.deepEqual(await syncEntityEntryTranslation(database, changeDuringProjection, "product", entry.id), { synced: false, retry: true });
    const indexedTitle = () => database.prepare("select search_text from cms_index_search where owner_id=? and locale='zh'").bind(entry.id).first();
    assert.deepEqual(await indexedTitle(), { search_text: "\u80f6\u5e26" });
    assert.deepEqual(await reconcileEntityTranslations(database, translation), { processed: 1, failed: 0 });
    assert.equal(await indexedTitle(), null);
    assert.equal(source, undefined);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});


test("partial fixed updates respect the D1 limit for the complete row", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-row-size-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "product", moduleProperties: [{ key: "first", type: "text" }, { key: "second", type: "text" }], entryProperties: [{ key: "first", type: "text" }, { key: "second", type: "text" }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "model" });
    await installEntityFixture(database, module.id, definitions.find(item => item.key === module.key)!);
    await saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: 1, values: { first: "a".repeat(1_100_000) } });
    await assert.rejects(() => saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: 2, values: { second: "b".repeat(1_100_000) } }), /2,000,000-byte limit/);
    await assert.rejects(() => saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: 2, values: { first: "a".repeat(2_000_000) } }), /2,000,000-byte limit/);
    assert.equal((await readFixedOwnerValues(database, { ownerType: "siteModule", ownerId: module.id })).revision, 2);
    const entry = await createCmsEntryService(database).create(module.id, {});
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 1, values: { first: "a".repeat(1_100_000) } });
    await assert.rejects(() => saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 2, values: { second: "b".repeat(1_100_000) } }), /2,000,000-byte limit/);
    const saved = await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: entry.id });
    assert.equal(saved.revision, 2);
    assert.equal((saved.fields.first as string).length, 1_100_000);
    assert.equal(saved.fields.second, undefined);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("public module references resolve current fixed fields and hide private fields", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-public-ref-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "category", entryProperties: [{ key: "title", type: "text" }, { key: "secret", type: "text", visibility: "private" }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "category", name: "Categories", type: "model", visibility: "public" });
    await installEntityFixture(database, module.id, definitions.find(item => item.key === module.key)!);
    const entry = await createCmsEntryService(database).create(module.id, {});
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 1, values: { title: "Widget", secret: "hidden" } });
    const resolved = await resolvePublicRefs({ database, host: { siteId: site.id, defaultLocale: "en", supportedLocales: ["en"] }, locale: "en", catalog: appCms.types, initial: [{ reference: "module.category", id: entry.id }] });
    const category = resolved.refs.module?.category?.[0] as { fields?: Record<string, unknown> } | undefined;
    assert.deepEqual(category?.fields, { title: "Widget" });
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("fixed module fields share the model row with atomic revision and translation state", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-module-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "product", moduleProperties: [{ key: "caption", label: "Caption", type: "text", locale: true }, { key: "note", label: "Note", type: "text" }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "model" });
    await installEntityFixture(database, module.id, definitions.find(item => item.key === module.key)!);
    const saved = await saveFixedModuleValues(withD1ParameterLimit(database), { moduleId: module.id, expectedRevision: module.revision, values: { caption: "Products", note: "A" } });
    assert.deepEqual(saved, { revision: 2, translationChanged: true, projectionChanged: true, translationSource: { caption: "Products" } });
    let source: { source: unknown; version: number } | undefined;
    let records: Array<{ locale: string; origin: string; sourceVersion: number; value: unknown }> = [];
    let onSubmit: (() => Promise<void>) | undefined;
    const translation = {
      async readSource() { return source; },
      async submit(_group: string, _key: string, value: unknown) { source = { source: value, version: (source?.version ?? 0) + 1 }; if (onSubmit) { const run = onSubmit; onSubmit = undefined; await run(); } },
      async list() { return { items: records }; },
      async getManyWithSource(keys: readonly string[], locale: string) { return keys.map((key) => source ? { source: { key, groupKey: "site", sourceLocale: "en", source: source.source, checksum: "", version: source.version, updatedAt: "" }, record: records.find((item) => item.locale === locale) } : undefined); },
      async clear() { source = undefined; records = []; },
    } as unknown as Translation;
    assert.deepEqual(await syncFixedModuleTranslation(database, translation, module.id), { synced: true, retry: false });
    assert.deepEqual(source?.source, { caption: "Products" });
    records = [{ locale: "zh", origin: "copied", sourceVersion: source!.version, value: { caption: "\u5546\u54c1" } }];
    await applyCmsTranslationRecord(database, translation, { key: `cms.field.owner.siteModule.${module.id}`, locale: "zh", revision: 1 });
    const note = await saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: 2, values: { note: "B" } });
    assert.equal(note.translationChanged, false);
    assert.deepEqual(await readModuleFields(database, module.id), { caption: "Products", note: "B" });
    assert.deepEqual(await readFixedOwnerValues(database, { ownerType: "siteModule", ownerId: module.id, locale: "zh" }, translation), { revision: 3, fields: { caption: "\u5546\u54c1", note: "B" } });
    await saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: 3, values: { caption: "Catalog" } });
    assert.deepEqual(await readModuleFields(database, module.id), { caption: "Catalog", note: "B" });
    assert.equal((await database.prepare("select count(*) as count from cms_modules where id=?").bind(module.id).first<{ count: number }>())?.count, 1);
    const pending = await database.prepare("select translation_generation,translation_applied from cms_modules where id=?").bind(module.id).first<{ translation_generation: number; translation_applied: number }>();
    assert.notEqual(pending?.translation_generation, pending?.translation_applied);
    await assert.rejects(() => saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: 3, values: { caption: "stale" } }), /revision conflict/);
    onSubmit = async () => { await saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: 4, values: { caption: "Latest" } }); };
    assert.deepEqual(await syncFixedModuleTranslation(database, translation, module.id), { synced: false, retry: true });
    assert.deepEqual(await syncFixedModuleTranslation(database, translation, module.id), { synced: true, retry: false });
    assert.deepEqual(source?.source, { caption: "Latest" });
    assert.equal(await markModuleTranslationDirty(database, module.id), true);
    assert.deepEqual(await reconcileFixedTranslations(database, translation), { processed: 1, failed: 0 });
    let schemaChanged = false;
    const concurrentSchema = new Proxy(database, { get(target, key, receiver) {
      if (key !== "batch") return Reflect.get(target, key, receiver);
      return async (statements: Parameters<typeof database.batch>[0]) => {
        if (!schemaChanged) {
          schemaChanged = true;
          await target.prepare("update cms_modules set fixed_schema_json=fixed_schema_json || ' ' where id=?").bind(module.id).run();
        }
        return target.batch(statements);
      };
    } });
    await assert.rejects(() => saveFixedModuleValues(concurrentSchema, { moduleId: module.id, expectedRevision: 5, values: { note: "stale schema" } }), /schema changed concurrently/);
    assert.deepEqual(await readModuleFields(database, module.id), { caption: "Latest", note: "B" });
    assert.deepEqual(await readModuleFields(database, crypto.randomUUID()), {});
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("fixed translation synchronization retries if source changes during submission", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-translation-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "product", entryProperties: [{ key: "title", label: "Title", type: "text", locale: true }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "model" });
    await installEntityFixture(database, module.id, definitions.find(item => item.key === module.key)!);
    const entry = await createCmsEntryService(database).create(module.id, {});
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 1, values: { title: "First" } });
    let source: { source: unknown; version: number } | undefined;
    let records: Array<{ locale: string; origin: string; sourceVersion: number; value: unknown }> = [];
    let onSubmit: (() => Promise<void>) | undefined;
    let fail = true;
    let beforeSubmit: (() => Promise<void>) | undefined;
    let failAfterSubmit = false;
    const translation = {
      async readSource() { return source; },
      async submit(_group: string, _key: string, value: unknown) { if (fail) throw new Error("translation unavailable"); if (beforeSubmit) { const run = beforeSubmit; beforeSubmit = undefined; await run(); } source = { source: value, version: (source?.version ?? 0) + 1 }; if (failAfterSubmit) { failAfterSubmit = false; throw new Error("translation queue failed"); } if (onSubmit) { const run = onSubmit; onSubmit = undefined; await run(); } },
      async getManyWithSource(keys: readonly string[], locale: string) { return keys.map(() => source ? { source, record: records.find(record => record.locale === locale) } : undefined); },
      async list() { return { items: records }; },
      async clear() { source = undefined; records = []; },
    } as unknown as Translation;
    await assert.rejects(() => syncEntityEntryTranslation(database, translation, module.key, entry.id), /translation unavailable/);
    assert.equal((await database.prepare("select revision from cms_entry_product where id=? and translation_generation<>translation_applied").bind(entry.id).first<{ revision: number }>())?.revision, 2);
    assert.deepEqual(await reconcileEntityTranslations(database, translation), { processed: 0, failed: 1 });
    fail = false;
    const scheduled = cmsBackgroundHandlers.get("schedule:cms.fixed-translation.reconcile");
    assert.ok(scheduled);
    const memory = new Map<string, string>();
    const cache = {
      async get(key: string) { return memory.get(key) ?? null; },
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key) => this.get(key))); },
      async put(key: string, value: string) { memory.set(key, value); },
      async delete(key: string) { memory.delete(key); },
      async list() { return [...memory.keys()]; },
    };
    const handler = await scheduled.create({ get(name: string) { if (name === "database") return withD1ParameterLimit(database); if (name === "translation") return translation; if (name === "cache") return cache; throw new Error(`Unexpected capability: ${name}`); } });
    await handler({ scheduledAt: new Date().toISOString(), triggerSource: "manual" }, {});
    assert.equal(await database.prepare("select 1 from cms_entry_product where id=? and translation_generation<>translation_applied").bind(entry.id).first(), null);
    assert.deepEqual(source?.source, { title: "First" });
    records = [{ locale: "zh", origin: "translated", sourceVersion: source!.version, value: { title: "\u7b2c\u4e00" } }];
    await applyCmsTranslationRecord(database, translation, { key: `cms.field.owner.siteModuleEntry.${entry.id}`, locale: "zh", revision: 1 });
    const schema = await readFixedModuleSchema(database, "product");
    assert.ok(schema);
    assert.equal((await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: entry.id, locale: "zh" }, translation)).fields.title, "\u7b2c\u4e00");
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 2, values: { title: "Second" } });
    onSubmit = async () => { await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 3, values: { title: "Latest" } }); };
    assert.deepEqual(await syncEntityEntryTranslation(database, translation, module.key, entry.id), { synced: false, retry: true });
    assert.equal((await database.prepare("select revision from cms_entry_product where id=? and translation_generation<>translation_applied").bind(entry.id).first<{ revision: number }>())?.revision, 4);
    assert.deepEqual(await syncEntityEntryTranslation(database, translation, module.key, entry.id), { synced: true, retry: false });
    assert.deepEqual(source?.source, { title: "Latest" });
    assert.equal((await readFixedOwnerValues(database, { ownerType: "siteModuleEntry", ownerId: entry.id, locale: "zh" }, translation)).fields.title, "Latest");
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 4, values: { title: "Old snapshot" } });
    beforeSubmit = async () => {
      await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 5, values: { title: "Newest" } });
      assert.deepEqual(await syncEntityEntryTranslation(database, translation, module.key, entry.id), { synced: true, retry: false });
      failAfterSubmit = true;
    };
    await assert.rejects(() => syncEntityEntryTranslation(database, translation, module.key, entry.id), /translation queue failed/);
    assert.equal((await database.prepare("select revision from cms_entry_product where id=? and translation_generation<>translation_applied").bind(entry.id).first<{ revision: number }>())?.revision, 6);
    assert.deepEqual(await syncEntityEntryTranslation(database, translation, module.key, entry.id), { synced: true, retry: false });
    assert.deepEqual(source?.source, { title: "Newest" });
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("model definitions accept more than 50 filterable fields", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-wide-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "model" });
    const entryProperties = Array.from({ length: 51 }, (_, index) => ({ key: `field-${index}`, type: "text" }));
    await installEntityFixture(database, module.id, { key: module.key, entryProperties });
    const schema = await createCmsEntryService(database).schema(module.id);
    assert.equal(schema.fields.filter(field => field.filterable).length, 51);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("entry pages tolerate a missing referenced entity table without weakening write validation", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-missing-reference-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "category" }, { key: "product", entryProperties: [{ key: "categories", type: "modules", reference: "category" }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const modules = createCmsModuleService(database);
    const category = await modules.create(site.id, { key: "category", name: "Categories", type: "model" });
    await installEntityFixture(database, category.id, definitions.find(item => item.key === category.key)!);
    const product = await modules.create(site.id, { key: "product", name: "Products", type: "model" });
    await installEntityFixture(database, product.id, definitions.find(item => item.key === product.key)!);
    const entries = createCmsEntryService(database);
    const target = await entries.create(category.id, {});
    const source = await entries.create(product.id, {});
    const reference = { reference: "module.category", id: target.id };
    await saveFixedEntryValues(database, { entryId: source.id, expectedRevision: 1, values: { categories: [reference] } });
    await database.prepare("delete from cms_entry_category where id=?").bind(target.id).run();
    const dangling = await entries.query(product.id, {}, { openOnly: true });
    assert.deepEqual(dangling.items[0]?.fields.categories, [reference]);
    await assert.rejects(() => saveFixedEntryValues(database, { entryId: source.id, expectedRevision: 2, values: { categories: [reference] } }));
    await database.prepare("drop table cms_entry_category").run();
    const result = await entries.query(product.id, {}, { openOnly: true });
    assert.equal(result.total, 1);
    assert.deepEqual(result.items[0]?.fields.categories, [reference]);
    await assert.rejects(() => moduleReference.list(database, site.id, [target.id], category.id));
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("copy and delete maintain fixed reference indexes", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-reference-copy-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = [{ key: "category" }, { key: "product", entryProperties: [{ key: "categories", type: "modules", reference: "category" }] }];

    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const category = await createCmsModuleService(database).create(site.id, { key: "category", name: "Categories", type: "model" });
    await installEntityFixture(database, category.id, definitions.find(item => item.key === category.key)!);
    const product = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "model" });
    await installEntityFixture(database, product.id, definitions.find(item => item.key === product.key)!);
    const service = createCmsEntryService(database);
    const target = await service.create(category.id, {});
    const source = await service.create(product.id, {});
    await saveFixedEntryValues(database, { entryId: source.id, expectedRevision: 1, values: { categories: [{ reference: "module.category", id: target.id }] } });
    const copy = await service.copy(source.id, {});
    const schema = await readFixedModuleSchema(database, "product");
    assert.ok(schema);
    assert.equal((await database.prepare(`select count(*) as count from cms_index_references where owner_id=?`).bind(copy.id).first<{ count: number }>())?.count, 1);
    await assert.rejects(() => service.delete(target.id, 1), /blocked by references/);
    await service.delete(source.id, 2);
    await assert.rejects(() => service.delete(target.id, 1), /blocked by references/);
    await service.delete(copy.id, 1);
    assert.equal((await database.prepare(`select count(*) as count from cms_index_references where owner_id=?`).bind(copy.id).first<{ count: number }>())?.count, 0);
    await service.delete(target.id, 1);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("reopens a settled entry when rewriting its cache fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-cache-retry-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Products", type: "model" });
    await installEntityFixture(database, module.id, { key: "product", entryProperties: [{ key: "title", label: "Title", type: "text", locale: true }] });
    const entry = await createCmsEntryService(database).create(module.id, {});
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: 1, values: { title: "First" } });
    let source: { source: unknown; version: number } | undefined;
    const translation = {
      async readSource() { return source; },
      async submit(_group: string, _key: string, value: unknown) { source = { source: value, version: (source?.version ?? 0) + 1 }; },
      async list() { return { items: [] }; },
      async clear() { source = undefined; },
    } as unknown as Translation;
    let failed = false;
    const stored = new Map<string, string>();
    const cache = {
      async get(key: string) { return stored.get(key) ?? null; },
      async put(key: string, value: string) {
        if (!failed) {
          failed = true;
          throw new Error("cache put failed");
        }
        stored.set(key, value);
      },
      async delete(key: string) { stored.delete(key); },
      async getMany(keys: readonly string[]) { return Promise.all(keys.map((key: string) => this.get(key))); },
      async list() { return [...stored.keys()]; },
    };
    const first = await reconcileEntityTranslations(database, translation, 4, cache);
    assert.equal(first.failed, 1);
    assert.equal((await database.prepare("select 1 as pending from cms_entry_product where id=? and translation_generation<>translation_applied").bind(entry.id).first<{ pending: number }>())?.pending, 1);
    const second = await reconcileEntityTranslations(database, translation, 4, cache);
    assert.deepEqual(second, { processed: 1, failed: 0 });
    assert.equal(await database.prepare("select 1 from cms_entry_product where id=? and translation_generation<>translation_applied").bind(entry.id).first(), null);
    assert.match(stored.get(`entry:${entry.id}`) ?? "", /"sourceReady":true/);
    assert.match(stored.get(`entry:${entry.id}`) ?? "", /First/);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
