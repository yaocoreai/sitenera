import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { entryDocumentGenerationKey } from "@platform/http/cache-control.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { createEntry, reorderEntry } from "@service/features/cms/entry/controller.ts";
import type { RequestContext } from "@service/common/route/controller.ts";
import { publishEntryLists } from "@service/features/cms/entry/list-publication.ts";
import { listCacheKey, warmEntryLists } from "@service/features/cms/entry/list-cache.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import { applyThemeInstall } from "@service/features/cms/sync/service.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";

test("self categories and products keep separate ordered lists across moves, failures and eviction", async () => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(db).create({defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd"});
    const modules = createCmsModuleService(db);
    const category = await modules.create(site.id, {key: "category", parentKey: "category", name: "Categories", type: "model"});
    const product = await modules.create(site.id, {key: "product", parentKey: "category", name: "Products", type: "model"});
    const flat = await modules.create(site.id, {key: "flat", name: "Flat", type: "model"});
    for (const module of [category, product, flat]) await installEntityFixture(db, module.id, {key: module.key});
    const store = new Map<string, string>();
    let fail = false;
    let beforePut: ((key: string) => Promise<void>) | undefined;
    const cache = {
      async list() { return [...store.keys()]; },
      async get(key: string) { return store.get(key) ?? null; },
      async getMany(keys: readonly string[]) { return keys.map(key => store.get(key) ?? null); },
      async put(key: string, value: string) {
        await beforePut?.(key);
        if (fail && key.startsWith("entry:")) throw new Error("cache offline");
        store.set(key, value);
      },
      async delete(key: string) { store.delete(key); },
    };
    const statements: string[] = [];
    const watched = { ...db, prepare(sql: string) { statements.push(sql); return db.prepare(sql); } };
    const entries = createCmsEntryService(watched, {cache});
    const a = await entries.create(category.id, {});
    const b = await entries.create(category.id, {parentEntryId: a.id});
    await assert.rejects(entries.create(flat.id, {parentEntryId: a.id}), /does not allow parent/);
    const p = await entries.create(product.id, {parentEntryId: a.id, sortOrder: 10});
    await assert.rejects(entries.create(product.id, {parentEntryId: p.id}), /parent entry not found/);
    await assert.rejects(entries.update(a.id, {expectedRevision: a.revision, parentEntryId: b.id}), /cycle/);
    const q = await entries.create(product.id, {parentEntryId: a.id});
    const query = (moduleId: string, scope: string, page = 1) => entries.query(moduleId, {
      requireActive: true, list: scope, page, pageSize: 1,
    }, {openOnly: true});
    await publishEntryLists(watched, cache, product.id);
    assert.deepEqual((await query(category.id, a.id)).items.map(item => item.id), [b.id]);
    assert.equal((await query(product.id, a.id)).total, 2);
    assert.equal((await query(product.id, a.id, 2)).items[0]?.id, q.id);
    const noCount = { requireActive: true, list: a.id, pageSize: 1, includeTotal: false };
    const firstPage = await entries.query(product.id, noCount, { includeHasMore: true });
    const lastPage = await entries.query(product.id, { ...noCount, page: 2 }, { includeHasMore: true });
    assert.deepEqual([firstPage.total, firstPage.hasMore, lastPage.hasMore], [0, true, false]);
    statements.length = 0;
    assert.equal((await query(product.id, a.id)).items[0]?.id, p.id);
    assert.equal(statements.filter(sql => /from "cms_entry_product"/i.test(sql)).length, 0);
    statements.length = 0;
    const slice = await entries.query(product.id, { requireActive: true, list: a.id, listIds: [q.id, b.id, p.id] }, {openOnly: true});
    assert.deepEqual(slice.items.map(item => item.id), [q.id, p.id]);
    assert.equal(statements.some(sql => sql.includes("select generation from cms_list_publications")), false);
    const key = listCacheKey({moduleId: product.id, parentId: a.id});
    const stale = store.get(key)!;
    const moduleKey = listCacheKey({moduleId: product.id, parentId: ""});
    const moduleList = store.get(moduleKey);
    const beforeMove = store.get(entryDocumentGenerationKey);
    assert.ok(beforeMove);
    await entries.update(p.id, {expectedRevision: p.revision, parentEntryId: b.id});
    assert.equal((await query(product.id, b.id)).items[0]?.id, p.id);
    fail = true;
    await assert.rejects(publishEntryLists(db, cache, product.id), /cache offline/);
    fail = false;
    await publishEntryLists(db, cache);
    assert.notEqual(store.get(entryDocumentGenerationKey), beforeMove);
    store.set(key, stale);
    assert.equal((await query(product.id, a.id)).items[0]?.id, q.id);
    assert.equal(store.get(moduleKey), moduleList);
    assert.equal((await query(product.id, b.id)).items[0]?.id, p.id);
    store.delete(key);
    assert.equal((await query(product.id, a.id)).total, 1);
    assert.ok(store.has(key));
    await entries.delete(q.id, q.revision);
    await publishEntryLists(db, cache, product.id);
    statements.length = 0;
    assert.equal((await query(product.id, a.id)).total, 0);
    assert.equal(statements.filter(sql => /from "cms_entry_product"/i.test(sql)).length, 0);
    await applyThemeInstall(db, site.id, { modules: [
      { key: "category", name: "Categories", kind: "model", parentKey: "category", entryProperties: [{ key: "label", label: "Label", type: "text", required: true }] },
      { key: "product", name: "Products", kind: "model", parentKey: "category" },
    ] }, { cache });
    assert.equal((await entries.get(p.id))?.parentEntryId, b.id);
    assert.equal(JSON.parse(store.get("entry:" + p.id)!).parentEntryId, b.id);
    assert.equal((await query(product.id, b.id)).items[0]?.id, p.id);
    await warmEntryLists(db, cache, product.id, "cms_entry_product");
    assert.equal(store.has(listCacheKey({moduleId: product.id, parentId: b.id})), true);
    assert.equal((await query(product.id, "module")).items[0]?.id, p.id);
    const previous = (await entries.get(p.id))!;
    store.delete("entry:" + p.id);
    beforePut = async key => {
      if (key !== "entry:" + p.id) return;
      beforePut = undefined;
      await entries.update(p.id, { expectedRevision: previous.revision, sortOrder: 77 });
      await publishEntryLists(db, cache, product.id);
    };
    await query(product.id, "module");
    assert.equal((await query(product.id, "module")).items[0]?.sortOrder, 77);
    const replacement = await entries.create(category.id, {});
    await publishEntryLists(db, cache, category.id);
    await warmEntryLists(db, cache, product.id, "cms_entry_product");
    statements.length = 0;
    assert.equal((await query(product.id, replacement.id)).total, 0);
    assert.equal(statements.filter(sql => /from "cms_entry_product"/i.test(sql)).length, 0);
    const emptyListKey = listCacheKey({moduleId: product.id, parentId: replacement.id});
    store.delete(emptyListKey);
    statements.length = 0;
    assert.equal((await query(product.id, replacement.id)).total, 0);
    assert.ok(store.has(emptyListKey));
    assert.ok(statements.some(sql => /as list_parent_table_key/i.test(sql)));
    assert.equal(statements.some(sql => /join cms_modules p/i.test(sql)), false);
    const missingParent = crypto.randomUUID();
    assert.equal((await query(product.id, missingParent)).total, 0);
    assert.equal(store.has(listCacheKey({moduleId: product.id, parentId: missingParent})), false);
    await saveFixedEntryValues(db, { entryId: replacement.id, expectedRevision: replacement.revision, values: { label: "New category" } });
    const allCategories = await entries.query(category.id, { requireActive: true, list: "module", pageSize: 10 });
    assert.equal(allCategories.items.find(item => item.id === replacement.id)?.fields.label, "New category");
    await publishEntryLists(db, cache);
    assert.equal(JSON.parse(store.get("entry:" + replacement.id)!).fields.label, "New category");
    const reparented = (await entries.get(p.id))!;
    await entries.update(p.id, { expectedRevision: reparented.revision, parentEntryId: null });
    const last = await entries.create(product.id, {});
    await publishEntryLists(db, cache, product.id);
    const beforeReorder = store.get(entryDocumentGenerationKey);
    fail = true;
    const context = (body: Record<string, unknown>) => ({
      body,
      parse: (_schema: unknown, value: unknown) => value,
      json: (value: unknown) => value,
      app: { database: async () => db, cache: async () => cache, translation: async () => undefined, configuration: {} },
    } as unknown as RequestContext);
    const result = await reorderEntry(context({ moduleId: product.id, entryId: last.id, afterEntryId: p.id, direction: "desc", createdAtDirection: "asc" }));
    assert.deepEqual(result, { saved: true, anchor: 0, located: true });
    assert.equal(store.get(entryDocumentGenerationKey), beforeReorder);
    assert.ok((await entries.get(last.id))!.sortOrder >= 77);
    fail = false;
    await publishEntryLists(db, cache);
    assert.notEqual(store.get(entryDocumentGenerationKey), beforeReorder);
    assert.equal((await query(product.id, "module")).items[0]?.id, last.id);
    fail = true;
    const requestId = crypto.randomUUID();
    const created = await createEntry(context({ moduleId: product.id, requestId, placement: "first" }));
    assert.equal((created as unknown as { id: string }).id, requestId);
    assert.ok((await entries.get(requestId))!.sortOrder > (await entries.get(last.id))!.sortOrder);
    fail = false;
    await publishEntryLists(db, cache);
    assert.equal((await query(product.id, "module")).items[0]?.id, requestId);
  } finally { db.close(); }
});

test("concurrent changes to a module parent roll back descendant group changes", async () => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(db).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const modules = createCmsModuleService(db);
    await modules.create(site.id, { key: "page", name: "Pages", type: "page", routePrefix: "" });
    const a = await modules.create(site.id, { key: "a", name: "A", type: "model", parentKey: "a" });
    const b = await modules.create(site.id, { key: "b", name: "B", type: "model" });
    const leaf = await modules.create(site.id, { key: "leaf", name: "Leaf", type: "model", parentKey: "a" });
    let changed = false;
    const racing = { ...db, async batch(statements: Parameters<typeof db.batch>[0]) {
      if (!changed) {
        changed = true;
        await modules.update(b.id, { expectedRevision: b.revision, parentKey: "a" });
      }
      return db.batch(statements);
    } };
    await assert.rejects(createCmsModuleService(racing).update(a.id, { expectedRevision: a.revision, parentKey: "b" }), /parent (changed|cycle)/);
    assert.equal((await modules.get(a.id))?.parentKey, "a");
    assert.equal((await modules.get(leaf.id))?.groupKey, "a");
    assert.equal((await modules.get(b.id))?.parentKey, "a");
  } finally { db.close(); }
});
