import { moduleFieldDefinition } from "@service/features/cms/entry/fixed-schema.ts";
import { generatePageSeoLocales } from "@service/features/cms/seo/generate.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Miniflare } from "miniflare";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { moduleReference } from "@service/features/cms/module/field-reference.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import "@service/app/cms.ts";
import { readSiteFields, saveSiteFields } from "@service/features/cms/site/fields.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { compileFixedSchemas } from "@service/features/cms/entry/fixed-schema.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import { readModuleFields, saveFixedModuleValues } from "@service/features/cms/module/fixed-fields.ts";
import { reconcileFixedTranslations } from "@service/features/cms/entry/fixed-translation-sync.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import type { Translation } from "@service/common/translation/contracts.ts";
import { cmsConfigFrom } from "@service/features/cms/site/document.ts";
import { createInstall } from "@service/features/install/service.ts";
import { activeEntryPageIds, findEntityEntries } from "@service/features/cms/entry/entity-lookup.ts";
import { compileEntityLayout, createEntitySql } from "@service/features/cms/entry/entity-layout.ts";
import { deleteEntityEntry } from "@service/features/cms/entry/entity-delete.ts";
import { reconcileEntityTranslations } from "@service/features/cms/entry/entity-translation-sync.ts";
import { splitSql } from "../scripts/db/run.ts";
import { listSubmissions } from "@service/features/survey/inbox.ts";

it("queries and deletes entries across more than five models on D1", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "many-entity-models-d1", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = withD1ParameterLimit(createWorkersD1Database(await mf.getD1Database("DB")));
    for (const statement of splitSql(renderSqlSchema(applicationDatabaseSchema), "schema")) await database.prepare(statement).run();
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const service = createCmsModuleService(database);
    const rows: Array<{ moduleId: string; entryId: string; pageId: string; layout: ReturnType<typeof compileEntityLayout> }> = [];
    for (let index = 0; index < 7; index += 1) {
      const key = `model-${index}`;
      const module = await service.create(site.id, { key, name: key, type: "model" });
      const schema = compileFixedSchemas([{ key }])[0]!;
      const layout = compileEntityLayout(schema);
      for (const statement of splitSql(createEntitySql(layout), "entity")) await database.prepare(statement).run();
      await database.prepare("update cms_modules set fixed_schema_json=? where id=?").bind(JSON.stringify(moduleFieldDefinition(schema)), module.id).run();
      const entryId = crypto.randomUUID(), pageId = crypto.randomUUID();
      await database.prepare(`insert into "${layout.table}" (id,module_id,page_id,status,created_at,updated_at) values (?,?,?,?,?,?)`).bind(entryId, module.id, pageId, "active", "now", "now").run();
      rows.push({ moduleId: module.id, entryId, pageId, layout });
    }
    let batchCalls = 0;
    const counted = new Proxy(database, { get(target, key, receiver) {
      if (key !== "batch") return Reflect.get(target, key, receiver);
      return async (statements: Parameters<typeof database.batch>[0]) => { batchCalls += 1; return target.batch(statements); };
    } });
    assert.equal((await findEntityEntries(counted, rows.map((row) => row.entryId))).size, 7);
    assert.equal(batchCalls, 1);
    batchCalls = 0;
    assert.equal((await activeEntryPageIds(counted, rows.map((row) => ({ moduleId: row.moduleId, pageId: row.pageId })))).size, 7);
    assert.equal(batchCalls, 1);
    batchCalls = 0;
    assert.deepEqual((await createCmsModuleService(counted).list(site.id, { offset: 0, limit: 20 })).items.map((item) => item.entryCount), Array(7).fill(1));
    assert.equal(batchCalls, 2);
    batchCalls = 0;
    assert.deepEqual(await reconcileEntityTranslations(counted, {} as Translation), { processed: 0, failed: 0 });
    assert.equal(batchCalls, 1);
    const first = rows[0]!;
    const absentIds = Array.from({ length: 63 }, () => crypto.randomUUID());
    const matching = await createCmsEntryService(database).query(first.moduleId, {
      filters: [
        { field: "id", operator: "in", value: [...absentIds, first.entryId] },
        { field: "id", operator: "notIn", value: absentIds },
      ],
    });
    assert.deepEqual(matching.items.map(entry => entry.id), [first.entryId]);
    assert.equal(matching.total, 1);
    assert.deepEqual(await deleteEntityEntry(database, first.layout, { entryId: first.entryId, moduleId: first.moduleId, revision: 1, pageId: null, parentId: null, active: true }), { id: first.entryId, deleted: true });
    const surveyId = crypto.randomUUID(), sessionId = crypto.randomUUID(), answerId = crypto.randomUUID(), now = "2026-01-01T00:00:00.000Z";
    const copy = { questions: { topic: { label: "Topic", options: Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`choice${index}`, `Selected ${index}`])) } } };
    await database.prepare("insert into survey_definitions (id,key,remark,status,identity_policy,duplicate_policy,structure_json,copy_json,created_at,updated_at) values (?,'survey','Survey','published','anonymous','visitor',?,?,?,?)")
      .bind(surveyId, JSON.stringify({ questions: [] }), JSON.stringify(copy), now, now).run();
    await database.prepare("insert into survey_sessions (id,survey_kind,survey_id,status,respondent_kind,client_token,public_code,locale,page_path,submitted_at,created_at,updated_at) values (?,'survey',?,'submitted','anonymous',?,'code000000000001','en','/',?,?,?)")
      .bind(sessionId, surveyId, crypto.randomUUID(), now, now, now).run();
    await database.prepare("insert into survey_answers (id,session_id,question_key,question_type,shown,value_option,created_at,updated_at) values (?,?,'topic','select',1,'choice11',?,?)")
      .bind(answerId, sessionId, now, now).run();
    assert.equal((await listSubmissions(database, site.id, surveyId, 0, 20, "selected")).items[0]?.id, sessionId);
    const missing = rows[6]!;
    await database.prepare(`drop table "${missing.layout.table}"`).run();
    await assert.rejects(() => moduleReference.list(database, site.id, [missing.entryId], missing.moduleId));
  } finally { await mf.dispose(); }
});

it("lists over one hundred entity modules and their entry counts on D1", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "all-entity-modules-d1", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = withD1ParameterLimit(createWorkersD1Database(await mf.getD1Database("DB")));
    for (const statement of splitSql(renderSqlSchema(applicationDatabaseSchema), "schema")) await database.prepare(statement).run();
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const service = createCmsModuleService(database);
    for (let index = 0; index < 101; index += 1) {
      const key = `model-${index}`;
      const module = await service.create(site.id, { key, name: key, type: "model" });
      const schema = compileFixedSchemas([{ key }])[0]!;
      const layout = compileEntityLayout(schema);
      for (const statement of splitSql(createEntitySql(layout), "entity")) await database.prepare(statement).run();
      await database.prepare("update cms_modules set fixed_schema_json=? where id=?").bind(JSON.stringify(moduleFieldDefinition(schema)), module.id).run();
      if (index % 2 === 0) {
        await database.prepare(`insert into "${layout.table}" (id,module_id,status,created_at,updated_at) values (?,?,?,?,?)`).bind(crypto.randomUUID(), module.id, "active", "now", "now").run();
      }
    }
    const result = await service.list(site.id, {});
    assert.equal(result.total, 101);
    assert.equal(result.items.length, 101);
    for (const item of result.items) {
      const index = Number(item.key.slice("model-".length));
      assert.equal(item.entryCount, index % 2 === 0 ? 1 : 0, item.key);
    }
  } finally { await mf.dispose(); }
});

it("installs a new entity site on D1 without legacy tables", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "fresh-entity-d1", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = withD1ParameterLimit(createWorkersD1Database(await mf.getD1Database("DB")));
    for (const statement of renderSqlSchema(applicationDatabaseSchema).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) await database.prepare(statement).run();
    const categoryLists = [{ key: "collections", field: "collections", includePrimaryParent: true }];
    const definition = { site: { properties: [{ key: "heading", label: "Heading", type: "text" }] }, templates: [{ key: "page", instanceKey: "page", label: "Page" }], modules: [
      { key: "page", name: "Page", kind: "page" as const, routePrefix: "", templateKey: "page" },
      { key: "product", name: "Product", kind: "model" as const, view: "tree" as const, parentKey: "product", listCreatedAt: "desc" as const, categoryLists,
        entryProperties: [{ key: "price", label: "Price", type: "number" }, { key: "collections", label: "Collections", type: "modules", reference: "product" }] },
    ] };
    const cache = { async get() { return null; }, async getMany(keys: readonly string[]) { return keys.map(() => null); }, async put() {}, async delete() {}, async list() { return []; } };
    const translation = createTranslationService({ database, cache });
    const app = { database: async () => database, config: async () => cmsConfigFrom(database), crypto: async () => ({ hashPassword: async () => "hash" }), translation: async () => translation, cache: async () => cache } as never;
    assert.equal((await createInstall(app, { account: "owner", name: "Owner", password: "owner-password1", siteName: "Primary", defaultLocale: "en", defaultCurrency: "usd", theme: definition })).installed, true);
    const model = await database.prepare("select fixed_schema_json from cms_modules where key='product'").first<{ fixed_schema_json: string }>();
    assert.deepEqual(JSON.parse(model!.fixed_schema_json), { key: "product", moduleProperties: [], view: "tree", listCreatedAt: "desc", entryProperties: definition.modules[1]!.entryProperties, categoryLists });
    assert.equal((await database.prepare("select count(*) as count from cms_modules").first<{ count: number }>())?.count, 2);
    assert.equal((await database.prepare("select count(*) as count from sqlite_master where type='table' and (name like 'cms_eav_%' or name like 'cms_meta_%' or name in ('cms_module_fields','cms_module_entries'))").first<{ count: number }>())?.count, 0);
    assert.ok(await database.prepare("select 1 from cms_pages where route_path='/'").first());
    await saveSiteFields(database, { expectedRevision: (await readSiteFields(database))!.revision, values: { heading: "Widget shop" } });
    const home = await database.prepare("select id from cms_pages where route_path='/'").first<{ id: string }>();
    const generated = await generatePageSeoLocales(database, { async run(input) {
      assert.deepEqual(JSON.parse(input.prompt!).page.fields.site, { heading: "Widget shop" });
      return { json: { locales: [{ locale: "en", title: "Widget shop", description: "", keywords: "" }] } } as never;
    } }, { pageId: home!.id, locales: ["en"] });
    assert.equal(generated.locales[0]?.title, "Widget shop");
    const product = await database.prepare("select id from cms_modules where key='product'").first<{ id: string }>();
    const entries = createCmsEntryService(database);
    const parent = await entries.create(product!.id, {});
    const entry = await entries.create(product!.id, { parentEntryId: parent.id, sortOrder: 4 });
    await saveFixedEntryValues(database, { entryId: entry.id, expectedRevision: entry.revision, values: { price: 12 } });
    const readIndex = (table: string, suffix = "") => database.prepare("select sql from sqlite_master where type='index' and name=?")
      .bind(`${table}_tree_order${suffix}`).first<{ sql: string }>();
    const descending = await readIndex("cms_entry_product", "_desc");
    assert.match(descending?.sql ?? "", /created_at DESC, id DESC/);
    assert.equal(await readIndex("cms_entry_page", "_desc"), null);
    const statusIndex = await database.prepare("select sql from sqlite_master where name='cms_entry_product_tree_status_order_desc'").first<{ sql: string }>();
    assert.match(statusIndex?.sql ?? "", /parent_entry_id, status, sort_order DESC, created_at DESC, id DESC/);
    const current = await entries.get(entry.id);
    assert.equal(current?.parentEntryId, parent.id);
    assert.equal(current?.sortOrder, 4);
    assert.equal((await database.prepare("select field_price from cms_entry_product where id=?").bind(entry.id).first<{ field_price: number }>())?.field_price, 12);
    const another = await entries.create(product!.id, { parentEntryId: parent.id, sortOrder: 1 });
    const branch = {
      filters: [{ field: "parentEntryId", operator: "eq", value: parent.id }],
      sort: { field: "sortOrder", direction: "desc", createdAtDirection: "desc" },
      includeHasChildren: true, includeTotal: false, pageSize: 1,
    };
    for (const [index, child] of [entry, another].entries()) {
      const page = await entries.query(product!.id, { ...branch, page: index + 1 }, { includeHasMore: true });
      assert.deepEqual(page.items.map(({ id }) => id), [child.id]);
      assert.equal(page.total, 0);
      assert.equal(page.hasMore, index === 0);
    }
    const categoryList = { listKey: "collections", categoryEntryId: parent.id };
    assert.equal((await entries.reorder({ moduleId: product!.id, categoryList, entryId: another.id, direction: "desc", afterEntryId: entry.id })).saved, true);
    assert.deepEqual((await entries.query(product!.id, { categoryList }, { publicAccess: true })).items.map(row => row.id), [another.id, entry.id]);
    assert.equal((await entries.get(another.id))?.sortOrder, 1);

    const moved = await entries.reorder({
      moduleId: product!.id, entryId: another.id, afterEntryId: entry.id,
      direction: "desc", createdAtDirection: "desc",
    });
    assert.equal(moved.saved, true);
    assert.equal(moved.anchor, 0);
    const storedRank = await database.prepare("select sort_order from cms_entry_product where id=?")
      .bind(another.id).first<{ sort_order: number }>();
    assert.ok(storedRank && storedRank.sort_order >= 4);
    const reopened = createCmsEntryService(database);
    const sort = { field: "sortOrder", direction: "desc", createdAtDirection: "desc" };
    assert.equal((await reopened.query(product!.id, { sort, pageSize: 1 })).items[0]?.id, another.id);
    assert.equal((await reopened.query(product!.id, { list: "module", requireActive: true, pageSize: 1 })).items[0]?.id, another.id);
  } finally { await mf.dispose(); }
});

it("stores and synchronizes module translations on D1 without the old queue table", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "module-translation-d1", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = withD1ParameterLimit(createWorkersD1Database(await mf.getD1Database("DB")));
    for (const statement of renderSqlSchema(applicationDatabaseSchema).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) await database.prepare(statement).run();
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "zh"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Product", type: "model" });
    const schema = compileFixedSchemas([{ key: "product", moduleProperties: [{ key: "caption", type: "text", locale: true }] }])[0]!;
    await database.prepare("update cms_modules set fixed_schema_json=? where id=?").bind(JSON.stringify(moduleFieldDefinition(schema)), module.id).run();
    await saveFixedModuleValues(database, { moduleId: module.id, expectedRevision: 1, values: { caption: "Widget" } });
    let source: { source: unknown; version: number } | undefined;
    const translation = {
      async readSource() { return source; },
      async submit(_group: string, _key: string, value: unknown) { source = { source: value, version: 1 }; },
      async list() { return { items: [] }; },
      async clear() { source = undefined; },
    } as unknown as Translation;
    assert.equal(await database.prepare("select 1 from sqlite_master where name='cms_eav_translation_pending'").first(), null);
    assert.deepEqual(await reconcileFixedTranslations(database, translation), { processed: 1, failed: 0 });
    assert.deepEqual(source?.source, { caption: "Widget" });
    assert.deepEqual(await readModuleFields(database, module.id), { caption: "Widget" });
    assert.equal((await database.prepare("select count(*) as count from cms_modules where id=?").bind(module.id).first<{ count: number }>())?.count, 1);
    await database.prepare("create trigger reject_module_fields before insert on cms_modules begin select raise(abort, 'module fields rejected'); end").run();
    await assert.rejects(() => createCmsModuleService(database).create(site.id, { key: "failed", name: "Failed", type: "model" }));
    assert.equal(await database.prepare("select 1 from cms_modules where key='failed'").first(), null);
  } finally { await mf.dispose(); }
});

it("a module without an entity table lists no entries and rejects creation", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "missing-entity-table-d1", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = withD1ParameterLimit(createWorkersD1Database(await mf.getD1Database("DB")));
    for (const statement of renderSqlSchema(applicationDatabaseSchema).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) await database.prepare(statement).run();
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "product", name: "Product", type: "model" });
    const schema = compileFixedSchemas([{ key: "product", entryProperties: [{ key: "title", type: "text" }] }])[0]!;
    await database.prepare("update cms_modules set fixed_schema_json=? where id=?").bind(JSON.stringify(moduleFieldDefinition(schema)), module.id).run();
    const entryId = crypto.randomUUID();
    const entries = createCmsEntryService(database);
    assert.deepEqual(await entries.list(module.id, { offset: 0, limit: 10 }), { items: [], total: 0 });
    assert.equal(await entries.get(entryId), undefined);
    await assert.rejects(() => entries.create(module.id, {}), /entity table is missing/);
  } finally { await mf.dispose(); }
});

it("activates and updates site fields atomically on D1", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "site-fields-d1", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = withD1ParameterLimit(createWorkersD1Database(await mf.getD1Database("DB")));
    for (const statement of renderSqlSchema(applicationDatabaseSchema).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) await database.prepare(statement).run();
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const schema = compileFixedSchemas([{ key: "site", moduleProperties: [{ key: "title", label: "Title", type: "text" }] }])[0]!.module;
    await cmsConfigFrom(database).set("cms.site.fields", { value: { version: 1, schema: { fields: schema.fields }, fields: { title: "Original" } }, visibility: "private" });
    const fields = await readSiteFields(database);
    assert.ok(fields);
    const results = await Promise.allSettled(["A", "B"].map((title) => saveSiteFields(database, { expectedRevision: fields.revision, values: { title } })));
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(results.filter((result) => result.status === "rejected").length, 1);
    assert.ok(["A", "B"].includes(String((await readSiteFields(database))?.snapshot.fields.title)));
  } finally { await mf.dispose(); }
});

it("replays concurrent CMS page creation atomically on D1", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "entry-test", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = createWorkersD1Database(await mf.getD1Database("DB"));
    for (const statement of renderSqlSchema(applicationDatabaseSchema).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) await database.prepare(statement).run();
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "items", name: "Items", type: "page", routePrefix: "/items" });
    const [schema] = compileFixedSchemas([{ key: "items" }]);
    const layout = compileEntityLayout(schema!);
    for (const statement of createEntitySql(layout).split(";").filter(sql => sql.trim())) await database.prepare(statement).run();
    await database.prepare("update cms_modules set fixed_schema_json=? where id=?").bind(JSON.stringify(moduleFieldDefinition(schema!)), module.id).run();
    const service = createCmsEntryService(database);
    const requestId = crypto.randomUUID();
    const input = { requestId, placement: "first", page: { routeKey: "shirt", templateKey: "product" } };
    const explicit = await service.create(module.id, { sortOrder: 15, status: "inactive", page: { routeKey: "original", templateKey: "product" } });
    assert.equal(explicit.sortOrder, 15);
    const [first, replay, other] = await Promise.all([
      service.create(module.id, input),
      service.create(module.id, input),
      service.create(module.id, { placement: "first", page: { routeKey: "jacket", templateKey: "product" } }),
    ]);
    assert.equal(first.id, requestId);
    assert.deepEqual(replay, first);
    assert.deepEqual([first.sortOrder, other.sortOrder].sort((left, right) => left - right), [16, 17]);
    assert.equal(Number((await database.prepare("select count(*) as total from cms_pages where module_id=?").bind(module.id).first<{ total: number }>())?.total), 3);
    await assert.rejects(() => service.create(module.id, { ...input, sortOrder: 80 }), /explicit sort order/);
  } finally { await mf.dispose(); }
});
