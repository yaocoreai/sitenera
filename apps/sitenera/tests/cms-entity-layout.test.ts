import { cmsIndexReferencesTable } from "@service/features/cms/tables.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { entryListOrderTable, entryListTable } from "@service/features/cms/entry/list-table.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import "@service/app/cms.ts";
import { compileFixedSchemas, moduleFieldDefinition } from "@service/features/cms/entry/fixed-schema.ts";
import { compileEntityLayout, parseEntityLayout, createEntitySql } from "@service/features/cms/entry/entity-layout.ts";
import { decodeEntityFields, writeEntityFields } from "@service/features/cms/entry/entity-values.ts";
import { queryEntityRows } from "@service/features/cms/entry/entity-query.ts";
import { requestQueryMemo, withQueryMemo } from "@platform/service/query-memo.ts";
import { activeEntryPageIds, findEntityEntries } from "@service/features/cms/entry/entity-lookup.ts";
import { pageFixedEntries } from "@service/features/cms/entry/service.ts";
import type { Translation } from "@service/common/translation/contracts.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { splitSql } from "../scripts/db/run.ts";
import { deleteEntityEntry } from "@service/features/cms/entry/entity-delete.ts";
import { prepareEntryReferenceGuards } from "@service/features/cms/entry/reference-guards.ts";

const referenceSchema = renderSqlSchema([cmsIndexReferencesTable]);

test("search and references model keys coexist with both shared indexes", async () => {
  const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    const schemas = compileFixedSchemas([{ key: "search" }, { key: "references" }]);
    database.execute(referenceSchema);
    database.execute("create table cms_index_search (owner_id text,locale text,field_key text,position integer,search_text text)");
    for (const schema of schemas) {
      const layout = compileEntityLayout(schema);
      database.execute(createEntitySql(layout));
      await database.prepare(`insert into "${layout.table}" (id,module_id,status,created_at,updated_at) values (?,?,?,?,?)`).bind("entry", schema.key, "active", "now", "now").run();
      assert.equal((await database.prepare(`select module_id from "${layout.table}"`).first<{ module_id: string }>())?.module_id, schema.key);
    }
    await database.prepare("insert into cms_index_search values ('entry','en','title',0,'Widget')").run();
    await database.prepare("insert into cms_index_references values ('siteModuleEntry','entry','tags','en','$','module','tag',null)").run();
  } finally { database.close(); }
});

test("entry reference guards reject a target deleted after validation", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-reference-guard-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute("create table cms_modules (id text primary key,key text,status text); create table cms_entry_product (id text primary key,module_id text); create table effects (value text)");
    await database.prepare("insert into cms_modules values (?,?,?)").bind("module", "product", "active").run();
    await database.prepare("insert into cms_entry_product values (?,?)").bind("entry", "module").run();
    const guards = await prepareEntryReferenceGuards(database, [{ resourceType: "module", resourceId: "entry", referenceKey: "module.product", path: "$" }]);
    await database.prepare("delete from cms_entry_product where id=?").bind("entry").run();
    await assert.rejects(() => database.batch([database.prepare("insert into effects values (?)").bind("uncommitted"), ...guards]));
    assert.equal(await database.prepare("select 1 from effects").first(), null);
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});

test("Workers D1 rolls back a reference write when its target disappeared", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "cms-reference-guard-d1", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = withD1ParameterLimit(createWorkersD1Database(await mf.getD1Database("DB")));
    await database.prepare("create table cms_modules (id text primary key,key text,status text)").run();
    await database.prepare("create table cms_entry_product (id text primary key,module_id text)").run();
    await database.prepare("create table effects (value text)").run();
    await database.prepare("insert into cms_modules values (?,?,?)").bind("module", "product", "active").run();
    await database.prepare("insert into cms_entry_product values (?,?)").bind("entry", "module").run();
    const guards = await prepareEntryReferenceGuards(database, [{ resourceType: "module", resourceId: "entry", referenceKey: "module.product", path: "$" }]);
    await database.prepare("delete from cms_entry_product where id=?").bind("entry").run();
    await assert.rejects(() => database.batch([database.prepare("insert into effects values (?)").bind("uncommitted"), ...guards]));
    assert.equal(await database.prepare("select 1 from effects").first(), null);
  } finally { await mf.dispose(); }
});

test("entity deletion blocks references and children and removes its indexes atomically", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-delete-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    const schema = compileFixedSchemas([{ key: "product", entryProperties: [] }])[0]!;
    const layout = compileEntityLayout(schema);
    database.execute("create table cms_modules (id text primary key,key text,entry_epoch integer not null default 0)");
    database.execute(createEntitySql(layout));
    database.execute(referenceSchema);
    database.execute("create table cms_index_search (owner_id text,locale text,field_key text,position integer,search_text text)");
    await database.prepare("insert into cms_modules (id,key ) values (?,?)").bind("module", "product").run();
    await database.prepare(`insert into "${layout.table}" (id,module_id,status,created_at,updated_at) values (?,?,?,?,?)`).bind("entry", "module", "active", "now", "now").run();
    await database.prepare(`insert into "${layout.table}" (id,module_id,parent_entry_id,status,created_at,updated_at) values (?,?,?,?,?,?)`).bind("child", "module", "entry", "active", "now", "now").run();
    database.execute(renderSqlSchema([entryListTable, entryListOrderTable]));
    const input = { entryId: "entry", moduleId: "module", revision: 1, pageId: null, parentId: null, active: true };
    await assert.rejects(() => deleteEntityEntry(database, layout, input), /child entries/);
    await database.prepare(`delete from "${layout.table}" where id=?`).bind("child").run();
    await database.prepare("insert into cms_index_references (owner_type,owner_id,field_key,locale,path,resource_type,resource_id,reference_key) values (?,?,?,?,?,?,?,?)").bind("siteModuleEntry", "other", "related", "en", "$", "module", "entry", "product").run();
    await assert.rejects(() => deleteEntityEntry(database, layout, input), /references/);
    await database.prepare("delete from cms_index_references").run();
    await database.prepare("insert into cms_index_search values (?,?,?,?,?)").bind("entry", "en", "title", 0, "widget").run();
    await database.prepare("insert into cms_category_list_orders values (?,?,?,?,?)").bind("module", "catalog", "category", "entry", 1).run();
    assert.deepEqual(await deleteEntityEntry(database, layout, input), { id: "entry", deleted: true });
    assert.equal(await database.prepare("select 1 from cms_index_search where owner_id=?").bind("entry").first(), null);
    assert.equal(await database.prepare("select 1 from cms_category_list_orders where entry_id=?").bind("entry").first(), null);
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});

test("entity lookups cross more than 100 modules without a shared entries table", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-lookup-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute("create table cms_modules (id text primary key,key text)");
    for (let index = 0; index < 105; index += 1) {
      const key = `module-${index}`;
      await database.prepare("insert into cms_modules values (?,?)").bind(key, key).run();
      database.execute(`create table "cms_entry_${key}" (id text primary key,module_id text)`);
      await database.prepare(`insert into "cms_entry_${key}" values (?,?)`).bind(`entry-${index}`, key).run();
    }
    const ids = Array.from({ length: 105 }, (_, index) => `entry-${index}`);
    const found = await findEntityEntries(withD1ParameterLimit(database), [...ids, "missing", "entry-0"]);
    assert.equal(found.size, 105);
    assert.deepEqual(found.get("entry-104"), { id: "entry-104", moduleId: "module-104", moduleKey: "module-104" });
    await database.prepare('insert into "cms_entry_module-104" values (?,?)').bind("entry-0", "module-104").run();
    await assert.rejects(() => findEntityEntries(database, ["entry-0"]), /Duplicate CMS entry id/);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("active page lookup spans over 100 entity models within D1 binding limits", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-page-batch-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    database.execute("create table cms_modules (id text primary key,key text)");
    const pages = [];
    for (let index = 0; index < 105; index += 1) {
      const key = `module-${index}`;
      await database.prepare("insert into cms_modules values (?,?)").bind(key, key).run();
      database.execute(`create table "cms_entry_${key}" (id text primary key,module_id text,page_id text,status text)`);
      await database.prepare(`insert into "cms_entry_${key}" values (?,?,?,?)`).bind(`entry-${index}`, key, `page-${index}`, index === 20 ? "inactive" : "active").run();
      pages.push({ moduleId: key, pageId: `page-${index}` });
    }
    const active = await activeEntryPageIds(withD1ParameterLimit(database), pages);
    assert.equal(active.size, 104);
    assert.equal(active.has("page-20"), false);
    assert.equal(active.has("page-104"), true);
    await database.prepare('drop table "cms_entry_module-104"').run();
    assert.equal((await activeEntryPageIds(withD1ParameterLimit(database), pages)).size, 103);
  } finally { database.close(); await rm(root, { recursive: true, force: true }); }
});

test("entity rows support wide writes through the Workers D1 adapter", async () => {
  const mf = new Miniflare({ workers: [{ config: { name: "cms-entity-d1", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const database = withD1ParameterLimit(createWorkersD1Database(await mf.getD1Database("DB")));
    const fields = Array.from({ length: 86 }, (_, index) => ({ key: index === 85 ? "constructor" : `field-${index}`, type: "text" }));
    const schema = compileFixedSchemas([{ key: "product", entryProperties: fields }])[0]!;
    const layout = compileEntityLayout(schema);
    for (const statement of splitSql(createEntitySql(layout), "entity")) await database.prepare(statement).run();
    await database.prepare("create table cms_modules (id text primary key, fixed_schema_json text, entry_epoch integer not null default 0)").run();
    for (const statement of splitSql(renderSqlSchema([entryListTable]))) await database.prepare(statement).run();
    await database.prepare("insert into cms_modules (id,fixed_schema_json ) values (?,?)").bind("module", JSON.stringify(moduleFieldDefinition(schema))).run();
    await database.prepare("create table cms_index_search (owner_id text,locale text,field_key text,position integer,search_text text,primary key(owner_id,locale,field_key,position))").run();
    for (const statement of splitSql(referenceSchema, "references")) await database.prepare(statement).run();
    await database.prepare(`insert into "${layout.table}" (id,module_id,status,created_at,updated_at) values (?,?,?,?,?)`).bind("entry", "module", "active", "now", "now").run();
    const values = Object.fromEntries(fields.map((field, index) => [field.key, `value-${index}`]));
    await writeEntityFields(database, schema.entry, layout, { entryId: "entry", expectedRevision: 1, sourceLocale: "en", values });
    const row = await database.prepare(`select * from "${layout.table}" where id=?`).bind("entry").first<Record<string, unknown>>();
    assert.deepEqual(decodeEntityFields(layout, row!), values);
    const page = await queryEntityRows(database, layout, "module", { filters: [{ field: "field-84", operator: "eq", value: "value-84" }], pageSize: 1 }, { openOnly: true, defaultLocale: "en", module: { type: "model", route_prefix: "" } });
    assert.equal(page.total, 1);
    assert.equal(page.rows[0]?.id, "entry");
    const races = await Promise.allSettled(["first", "second"].map((value) => writeEntityFields(database, schema.entry, layout, { entryId: "entry", expectedRevision: 2, sourceLocale: "en", values: { "field-0": value } })));
    assert.equal(races.filter((result) => result.status === "fulfilled").length, 1);
    const after = await database.prepare(`select * from "${layout.table}" where id=?`).bind("entry").first<Record<string, unknown>>();
    assert.equal(after?.revision, 3);
    assert.equal((await database.prepare("select search_text from cms_index_search where owner_id=? and field_key=?").bind("entry", "constructor").first<{ search_text: string }>())?.search_text, "value-85");
    const changedSchema = { ...schema, entry: { ...schema.entry, fields: schema.entry.fields.map((field, index) => index ? field : { ...field, definition: { ...field.definition, label: "Changed" } }) } };
    await database.prepare("update cms_modules set fixed_schema_json=? where id=?").bind(JSON.stringify(moduleFieldDefinition(changedSchema)), "module").run();
    await assert.rejects(() => writeEntityFields(database, schema.entry, layout, { entryId: "entry", expectedRevision: 3, sourceLocale: "en", values: { "field-0": "old schema" } }), /storage changed/);
    assert.equal((await database.prepare(`select revision from "${layout.table}" where id=?`).bind("entry").first<{ revision: number }>())?.revision, 3);
    const index = await database.prepare("select search_text from cms_index_search where owner_id=? and field_key=?").bind("entry", "field-0").first<{ search_text: string }>();
    assert.equal(index?.search_text, decodeEntityFields(layout, after!)["field-0"]);
  } finally { await mf.dispose(); }
});

test("entity queries filter, search and page real columns, wide models and module references", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-entity-query-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), await loadSqliteConstructor());
  try {
    const wide = Array.from({ length: 80 }, (_, index) => ({ key: `extra-${index}`, type: "text", searchable: index !== 79 }));
    const schemas = compileFixedSchemas([
      { key: "category", entryProperties: [] },
      { key: "product", entryProperties: [{ key: "title", type: "text", locale: true }, { key: "price", type: "number" }, { key: "categories", type: "modules", reference: "category" }, { key: "secret", type: "text", visibility: "private" }, ...wide] },
    ]);
    const category = compileEntityLayout(schemas[0]!);
    const product = compileEntityLayout(schemas[1]!);
    database.execute(createEntitySql(category));
    database.execute(createEntitySql(product));
    database.execute("create table cms_index_search (owner_id text,locale text,field_key text,position integer,search_text text); create table cms_pages (id text, remark text); create table cms_modules (id text primary key,key text,status text,fixed_schema_json text,entry_epoch integer not null default 0,parent_key text);");
    await database.prepare("insert into cms_modules (id,key,status,fixed_schema_json ) values (?,?,?,?)").bind("product-module", "product", "active", JSON.stringify(moduleFieldDefinition(schemas[1]))).run();
    await database.prepare("insert into cms_modules (id,key,status,fixed_schema_json ) values (?,?,?,?)").bind("category-module", "category", "active", JSON.stringify(moduleFieldDefinition(schemas[0]))).run();
    database.execute(referenceSchema);
    database.execute(renderSqlSchema([entryListTable]));
    const categoryId = "d97e3ed5-3a4d-454e-9d63-b5a9d8d05333";
    const secondCategoryId = "0dbc00a3-182f-4c73-a197-09d0381a9b5d";
    await database.prepare(`insert into "${category.table}" (id,module_id,status,created_at,updated_at) values (?,?,?,?,?)`).bind(categoryId, "category-module", "active", "now", "now").run();
    for (const [id, price] of [["one", 10], ["two", 20]] as const) {
      await database.prepare(`insert into "${product.table}" (id,module_id,status,created_at,updated_at) values (?,?,?,?,?)`).bind(id, "product-module", "active", "now", "now").run();
      await writeEntityFields(withD1ParameterLimit(database), schemas[1]!.entry, product, { entryId: id, expectedRevision: 1, sourceLocale: "en", values: { title: `Widget ${id}`, price, categories: [{ reference: "module.category", id: categoryId }], secret: "hidden", "extra-79": id } });
    }
    await database.prepare(`insert into "${category.table}" (id,module_id,parent_entry_id,status,created_at,updated_at) values (?,?,?,?,?,?)`)
      .bind("child", "category-module", categoryId, "inactive", "now", "now").run();
    const branchOptions = { defaultLocale: "en", module: { type: "model", route_prefix: "" } };
    const roots = await queryEntityRows(database, category, "category-module", {
      filters: [{ field: "parentEntryId", operator: "eq", value: null }], includeHasChildren: true,
    }, branchOptions);
    assert.deepEqual(roots.rows.map(row => [row.id, Number(row.has_children)]), [[categoryId, 1]]);
    const children = await queryEntityRows(database, category, "category-module", {
      filters: [{ field: "parentEntryId", operator: "eq", value: categoryId }], includeHasChildren: true,
    }, branchOptions);
    assert.deepEqual(children.rows.map(row => [row.id, Number(row.has_children)]), [["child", 0]]);
    await database.prepare("insert into cms_pages (id, remark) values ('category-page', null)").run();
    await database.prepare(`update "${category.table}" set page_id=? where id=?`).bind("category-page", categoryId).run();
    await database.prepare(`update "${category.table}" set page_id=? where id=?`).bind("missing-page", "child").run();
    const pageOnly = await queryEntityRows(database, category, "category-module", {
      requirePage: true, includeHasChildren: true, pageSize: 1,
    }, branchOptions);
    assert.equal(pageOnly.total, 1);
    assert.deepEqual(pageOnly.rows.map(row => [row.id, Number(row.has_children)]), [[categoryId, 0]]);
    const stored = await database.prepare('select field_categories from cms_entry_product where id=?').bind("one").first<{field_categories:string}>();
    assert.deepEqual(JSON.parse(stored!.field_categories), [categoryId]);
    assert.deepEqual(decodeEntityFields(product, stored!).categories, [{ reference: "module.category", id: categoryId }]);
    const options = { openOnly: true, defaultLocale: "en", module: { type: "model", route_prefix: "" } };
    const bounded = withD1ParameterLimit(database);
    const otherIds = Array.from({ length: 62 }, (_, index) => `absent-${index}`);
    const combined = await queryEntityRows(bounded, product, "product-module", { filters: [
      { field: "id", operator: "in", value: ["one", "two", ...otherIds] },
      { field: "id", operator: "notIn", value: ["one", ...otherIds] },
      { field: "parentEntryId", operator: "in", value: [null, ...otherIds] },
    ] }, options);
    assert.deepEqual(combined.rows.map(row => row.id), ["two"]);
    assert.equal(combined.total, 1);
    const filtered = await queryEntityRows(bounded, product, "product-module", { filters: [{ field: "price", operator: "gte", value: 15 }], page: 1, pageSize: 1 }, options);
    assert.equal(filtered.total, 1);
    assert.equal(filtered.rows[0]?.id, "two");
    assert.equal((await queryEntityRows(bounded, product, "product-module", { filters: [{ field: "extra-79", operator: "eq", value: "one" }] }, options)).total, 1);
    assert.equal((await queryEntityRows(bounded, product, "product-module", { filters: [{ field: "categories", operator: "contains", value: categoryId }] }, options)).total, 2);
    assert.equal((await queryEntityRows(bounded, product, "product-module", { categoryBranch: { rootEntryId: categoryId, referenceFieldKey: "categories" } }, options)).total, 2);
    await writeEntityFields(bounded, schemas[1]!.entry, product, { entryId: "one", expectedRevision: 2, sourceLocale: "en", values: { categories: [] } });
    await database.prepare("insert into cms_index_references (owner_type,owner_id,field_key,locale,path,resource_type,resource_id,reference_key) values (?,?,?,?,?,?,?,?)")
      .bind("siteModuleEntry", "one", "other", "en", "$", "module", categoryId, "module.category").run();
    await database.prepare("insert into cms_index_references (owner_type,owner_id,field_key,locale,path,resource_type,resource_id,reference_key) values (?,?,?,?,?,?,?,?)")
      .bind("siteModuleEntry", "one", "categories", "zh", "$", "module", categoryId, "module.category").run();
    assert.equal((await queryEntityRows(bounded, product, "product-module", { filters: [{ field: "categories", operator: "contains", value: categoryId }] }, options)).total, 1);
    assert.equal((await queryEntityRows(bounded, product, "product-module", { categoryBranch: { rootEntryId: categoryId, referenceFieldKey: "categories" } }, options)).total, 1);
    const branch = { categoryBranch: { rootEntryId: categoryId, referenceFieldKey: "categories" } };
    await database.prepare('update cms_entry_product set parent_entry_id=? where id=?').bind(categoryId, "one").run();
    const withParent = (parent_key: string) => ({ ...options, module: { ...options.module, parent_key } });
    assert.deepEqual((await queryEntityRows(bounded, product, "product-module", branch, withParent("another-category"))).rows.map(row => row.id), ["two"]);
    assert.deepEqual((await queryEntityRows(bounded, product, "product-module", branch, withParent("category"))).rows.map(row => row.id), ["one", "two"]);
    await database.prepare('update cms_entry_product set parent_entry_id=null where id=?').bind("one").run();

    await database.prepare("delete from cms_index_references where owner_id=? and (field_key=? or locale=?)").bind("one", "other", "zh").run();
    await database.prepare(`insert into "${category.table}" (id,module_id,status,created_at,updated_at) values (?,?,?,?,?)`).bind(secondCategoryId, "category-module", "active", "now", "now").run();
    await writeEntityFields(bounded, schemas[1]!.entry, product, { entryId: "one", expectedRevision: 3, sourceLocale: "en", values: {
      categories: [categoryId, secondCategoryId].map(id => ({ reference: "module.category", id })),
    } });
    const secondBranch = { categoryBranch: { rootEntryId: secondCategoryId, referenceFieldKey: "categories" } };
    assert.deepEqual((await queryEntityRows(bounded, product, "product-module", branch, options)).rows.map(row => row.id), ["one", "two"]);
    assert.deepEqual((await queryEntityRows(bounded, product, "product-module", secondBranch, options)).rows.map(row => row.id), ["one"]);
    assert.equal((await queryEntityRows(bounded, product, "product-module", { keyword: "widget" }, options)).total, 2);
    const shared = requestQueryMemo({});
    assert.ok(shared);
    assert.equal((await withQueryMemo(shared, () => queryEntityRows(bounded, product, "product-module", { keyword: "widget" }, options))).total, 2);
    await database.prepare("insert into cms_index_search values (?,?,?,?,?)").bind("one", "en", "extra-79", 0, "obsolete").run();
    for (const openOnly of [true, false]) {
      assert.equal((await queryEntityRows(bounded, product, "product-module", { keyword: "obsolete" }, { ...options, openOnly })).total, 0);
      assert.equal((await queryEntityRows(bounded, product, "product-module", { keyword: "hidden" }, { ...options, openOnly })).total, openOnly ? 0 : 2);
    }
    await assert.rejects(() => queryEntityRows(bounded, product, "product-module", { filters: [{ field: "secret", operator: "eq", value: "hidden" }] }, options), /not allowed/);
    const translation = { async getManyWithSource(keys: readonly string[], locale: string) { return keys.map((key) => {
      const id = key.split(".").at(-1)!;
      return { source: { key, groupKey: "site", sourceLocale: "en", source: { title: `Widget ${id}` }, checksum: "", version: 1, updatedAt: "" },
        record: { key, locale, value: { title: `\u80f6\u5e26 ${id}` }, revision: 1, sourceChecksum: null, sourceVersion: 1, origin: "translated", createdAt: "", updatedAt: "" } };
    }); } } as unknown as Translation;
    const listed = await queryEntityRows(bounded, product, "product-module", { fieldKeys: ["title"] }, options);
    assert.equal(listed.rows[0]?.field_secret, undefined);
    assert.equal(listed.rows[0]?.fields_json, undefined);
    const stale = await pageFixedEntries(bounded, schemas[1]!.entry, listed.rows, "zh", "en", "product-module", "product", { entityLayout: product, translation, openOnly: true, fieldKeys: ["title"] });
    assert.equal(stale.complete, false);
    assert.equal(stale.items[0]?.fields.title, "Widget one");
    await database.prepare(`update "${product.table}" set translation_applied=translation_generation`).run();
    const current = await queryEntityRows(bounded, product, "product-module", { fieldKeys: ["title"] }, options);
    const page = await pageFixedEntries(bounded, schemas[1]!.entry, current.rows, "zh", "en", "product-module", "product", { entityLayout: product, translation, openOnly: true, fieldKeys: ["title"] });
    assert.equal(page.complete, true);
    assert.deepEqual(page.items.map((item) => item.fields), [{ title: "\u80f6\u5e26 one" }, { title: "\u80f6\u5e26 two" }]);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("entity runtime compiles only top-level fields and their registered storage", () => {
  const layout = parseEntityLayout(JSON.stringify({
    key: "sample", moduleProperties: [],
    entryProperties: [{ key: "content", type: "object", fields: [{ key: "label", type: "text" }] }],
  }), "sample");
  assert.equal(layout.table, "cms_entry_sample");
  assert.deepEqual(Object.keys(layout.schema), ["fields"]);
  const [field] = layout.schema.fields;
  assert.equal(field?.storage, "json");
  assert.deepEqual(layout.fields.map(item => item.column), ["field_content"]);
  assert.ok(field && !("part" in field) && !("localePart" in field));
});

test("nested object, array and tree values round-trip in exactly three columns", async () => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    const tree = { type: "tree", fields: [{ key: "label", type: "text" }] };
    const array = { type: "array", items: { type: "object", fields: [{ key: "menu", ...tree }] } };
    const manifest = { key: "sample", moduleProperties: [], entryProperties: [
      { key: "content", type: "object", fields: [{ key: "blocks", ...array }] },
      { key: "blocks", ...array }, { key: "menu", ...tree },
    ] };
    const layout = parseEntityLayout(JSON.stringify(manifest), manifest.key);
    db.execute(createEntitySql(layout));
    db.execute("create table cms_modules (id text primary key,key text,fixed_schema_json text,entry_epoch integer default 0); create table cms_index_search (owner_id text,locale text,field_key text,position integer,search_text text)");
    db.execute(referenceSchema);
    db.execute(renderSqlSchema([entryListTable]));
    await db.prepare("insert into cms_modules (id,key,fixed_schema_json) values (?,?,?)").bind("module", "sample", JSON.stringify(manifest)).run();
    await db.prepare("insert into cms_entry_sample (id,module_id,status,created_at,updated_at) values ('entry','module','active','now','now')").run();
    const menu: { id: string; label: string; children: unknown[] }[] = [];
    for (let i = 0; i < 24; i++) menu.splice(0, menu.length, { id: "1", label: String(i), children: [...menu] });
    const blocks = [{ menu }];
    const values = { content: { blocks }, blocks, menu };
    await writeEntityFields(db, layout.schema, layout, { entryId: "entry", expectedRevision: 1, sourceLocale: "en", values });
    const row = (await db.prepare("select * from cms_entry_sample").first<Record<string, unknown>>())!;
    assert.deepEqual(Object.keys(row).filter(key => key.startsWith("field_")), ["field_content", "field_blocks", "field_menu"]);
    assert.deepEqual(JSON.parse(String(row.field_content)), values.content);
    assert.deepEqual(decodeEntityFields(layout, row), values);
  } finally { db.close(); }
});

test("partial updates preserve the width of tables bound to sibling fields", async () => {
  const { encodeFixedInput } = await import("@service/features/cms/entry/fixed-input.ts");
  const schema = compileFixedSchemas([{ key: "sample", entryProperties: [
    { key: "labels", type: "array", items: { type: "text" } },
    { key: "grid", type: "table", columnForm: "labels" },
  ] }])[0]!.entry;
  const current = { labels: ["Name"], grid: [["Widget"]] };
  const labels = ["Name", "Colour"];
  assert.throws(() => encodeFixedInput(schema, { labels }, { current }), /Invalid CMS field value: grid/);
  assert.deepEqual(encodeFixedInput(schema, { labels, grid: [["Widget", "Red"]] }, { current }), {
    labels: JSON.stringify(labels), grid: '[["Widget","Red"]]',
  });
  assert.deepEqual(encodeFixedInput(schema, { labels: ["Title"] }, { current }), { labels: '["Title"]' });
});

test("a translated table projection validates against its private column labels", async () => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  try {
    const schema = compileFixedSchemas([{ key: "sample", entryProperties: [
      { key: "labels", type: "array", items: { type: "text" }, visibility: "private" },
      { key: "notes", type: "text", visibility: "private" },
      { key: "grid", type: "table", columnForm: "labels", locale: true },
    ] }])[0]!;
    const layout = compileEntityLayout(schema);
    db.execute(createEntitySql(layout));
    const grid = [["Widget"]];
    await db.prepare("insert into cms_entry_sample (id,module_id,status,created_at,updated_at,field_labels,field_notes,field_grid) values ('one','sample','active','now','now',?,?,?)")
      .bind('["Product"]', "private", JSON.stringify(grid)).run();
    const { rows } = await queryEntityRows(db, layout, "sample", { locale: "zh", fieldKeys: ["grid"] }, { openOnly: true, defaultLocale: "en", module: { type: "model", route_prefix: "" } });
    assert.equal(rows[0]?.field_notes, undefined);
    const translation = { async getManyWithSource() { return [{ source: { source: { grid }, version: 1 }, record: { sourceVersion: 1, value: { grid: [["\u80f6\u5e26"]] } } }]; } } as unknown as Translation;
    const page = await pageFixedEntries(db, schema.entry, rows, "zh", "en", "sample", "sample", { openOnly: true, fieldKeys: ["grid"], entityLayout: layout, translation });
    assert.equal(page.complete, true);
    assert.deepEqual(page.items[0]?.fields, { grid: [["\u80f6\u5e26"]] });
  } finally { db.close(); }
});
