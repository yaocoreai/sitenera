import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Database } from "@platform/capability/contracts.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";
import { saveFixedEntryValues } from "@service/features/cms/entry/fixed-entry-service.ts";
import { createTranslationService } from "@service/common/translation/service.ts";
import { ownerTranslationKey } from "@service/features/cms/field/owner-translation.ts";
import { entryValidator } from "@service/features/cms/entry/validator.ts";

function enforceD1Bindings(database: Database, queries: string[] = []) {
  return new Proxy(database, {
    get(target, property, receiver) {
      if (property !== "prepare") return Reflect.get(target, property, receiver);
      return (sql: string) => {
        queries.push(sql);
        const statement = target.prepare(sql);
        return new Proxy(statement, {
          get(target, property, receiver) {
            if (property !== "bind") return Reflect.get(target, property, receiver);
            return (...values: unknown[]) => {
              assert.ok(values.length <= 100, `D1 bound parameter limit exceeded: ${values.length}`);
              return target.bind(...values);
            };
          },
        });
      };
    },
  });
}

test("CMS entry query reads 100 entries and over 100 localized fields within D1 limits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-entry-bounds-"));
  const sqlite = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  const queries: string[] = [];
  const database = enforceD1Bindings(sqlite as Database, queries);
  try {
    sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en", "fr"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "products", name: "Products", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key, entryProperties: [
      { key: "title", type: "text", locale: true }, { key: "description", type: "text", locale: true },
      { key: "related", type: "module", reference: module.key },
    ] });
    const translation = createTranslationService({ database, cache: { async get() { return null; }, async getMany(keys) { return keys.map(() => null); }, async put() {}, async delete() {}, async list() { return []; } } });
    const entries = createCmsEntryService(database, { translation });
    const entryIds: string[] = [];
    for (let index = 0; index < 100; index++) entryIds.push((await entries.create(module.id, { sortOrder: index })).id);
    for (const [index, id] of entryIds.entries()) {
      const key = ownerTranslationKey("siteModuleEntry", id);
      const source = { title: `title-${index}`, description: `description-${index}` };
      await database.prepare("update cms_entry_products set field_title=?,field_description=?,field_related=? where id=?")
        .bind(source.title, source.description, entryIds[(index + 1) % entryIds.length], id).run();
      await database.prepare("insert into translation_sources(key,group_key,source_locale,source_json,checksum,version,updated_at) values (?,'site','en',?,?,1,'now')")
        .bind(key, JSON.stringify(source), "0".repeat(64)).run();
      await database.prepare("insert into translation_records(key,locale,value_json,source_version,created_at,updated_at) values (?,'fr',?,1,'now','now')")
        .bind(key, JSON.stringify({ title: `fr-title-${index}`, description: `fr-description-${index}` })).run();
    }
    queries.length = 0;
    const source = await entries.query(module.id, { locale: "en", pageSize: 100, sort: { field: "sortOrder", direction: "asc" } });
    assert.equal(source.items[0]?.fields.title, "title-0");
    assert.equal(source.items[99]?.fields.description, "description-99");
    assert.equal(queries.filter((sql) => /from translation_sources s (?:left )?join translation_records/.test(sql)).length, 0);
    queries.length = 0;
    const result = await entries.query(module.id, { locale: "fr", pageSize: 100, sort: { field: "sortOrder", direction: "asc" } });
    assert.equal(result.total, 100);
    assert.equal(result.items.length, 100);
    assert.deepEqual(result.items[99]?.fields.related, { reference: "module.products", id: entryIds[0] });
    assert.equal(result.items[0]?.fields.title, "fr-title-0");
    assert.equal(result.items[99]?.fields.description, "fr-description-99");
    const projected = await entries.query(module.id, {
      locale: "en", pageSize: 100, fieldKeys: ["title"], sort: { field: "sortOrder", direction: "asc" },
    });
    assert.equal(projected.items.length, 100);
    assert.equal(projected.items[0]?.fields.title, "title-0");
    assert.equal(projected.items[0]?.fields.description, undefined);
    assert.equal(projected.items[0]?.fields.related, undefined);
    assert.equal(queries.filter((sql) => /from translation_sources s (?:left )?join translation_records/.test(sql)).length, 2);
    const wideProjection = await entries.query(module.id, {
      locale: "en", pageSize: 100, fieldKeys: ["title", ...Array.from({ length: 150 }, (_, index) => `unused-${index}`)],
    });
    const wideRequest = entryValidator.query.parse({ moduleId: module.id, fieldKeys: ["title", ...Array.from({ length: 150 }, (_, index) => `unused-${index}`)] });
    assert.equal(wideRequest.fieldKeys?.length, 151);
    assert.equal(wideProjection.items.length, 100);
    assert.ok(wideProjection.items.every((item) => typeof item.fields.title === "string"));
    const boundary = await entries.query(module.id, {
      locale: "en", pageSize: 100, filters: [
        { field: "id", operator: "in", value: entryIds.slice(0, 64) },
        { field: "id", operator: "notIn", value: entryIds.slice(0, 33) },
      ],
    });
    assert.equal(boundary.total, 31);
    const entityPlan = await database.prepare("EXPLAIN QUERY PLAN select id from cms_entry_products where status=? order by sort_order,id limit ?").bind("active", 100).all<{ detail: string }>();
    assert.ok(entityPlan.results.some((row) => row.detail.includes("cms_entry_products_order")));
    assert.ok(entityPlan.results.every((row) => !row.detail.includes("TEMP B-TREE")));
    for (const direction of ["asc", "desc"]) {
      const plan = await database.prepare(`EXPLAIN QUERY PLAN select id,field_title from cms_entry_products where module_id=? and status='active' order by sort_order desc,created_at ${direction},id ${direction} limit ? offset ?`).bind(module.id, 20, 0).all<{detail:string}>();
      assert.ok(plan.results.some(row => row.detail.includes(`cms_entry_products_list_${direction}`)));
      assert.ok(plan.results.every(row => !row.detail.includes("TEMP B-TREE")));
    }
    const repeated = await entries.query(module.id, {
      locale: "en", filters: Array.from({ length: 10 }, () => ({
        field: "id", operator: "in", value: Array(64).fill(entryIds[0]),
      })),
    });
    assert.equal(repeated.total, 1);
    assert.equal(repeated.items[0]?.id, entryIds[0]);
    for (let index = 0; index < 3; index += 1) {
      await database.prepare("update cms_entry_products set sort_order=999, created_at=? where id=?")
        .bind(`2026-01-0${index + 1}T00:00:00.000Z`, entryIds[index]).run();
    }
    const listSort = (createdAtDirection: "asc" | "desc", page: number) => entries.query(module.id, {
      locale: "en", page, pageSize: 2,
      sort: { field: "sortOrder", direction: "desc", createdAtDirection },
    });
    assert.deepEqual((await listSort("asc", 1)).items.map((item) => item.id), entryIds.slice(0, 2));
    assert.equal((await listSort("asc", 2)).items[0]?.id, entryIds[2]);
    assert.deepEqual((await listSort("desc", 1)).items.map((item) => item.id), [entryIds[2], entryIds[1]]);
    const combined = await entries.query(module.id, {
      locale: "en", filters: [
        { field: "id", operator: "in", value: entryIds.slice(0, 64) },
        { field: "id", operator: "notIn", value: entryIds.slice(36) },
      ],
    });
    assert.equal(combined.total, 36);
  } finally {
    sqlite.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("entry query sorts stored fields that have no scalar order and lists newest created first", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-entry-field-sort-"));
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "notes", name: "Notes", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key, entryProperties: [
      { key: "payload", type: "json" },
      { key: "body", type: "html" },
      { key: "tags", type: "modules", reference: module.key },
    ] });
    const entries = createCmsEntryService(database);
    const early = await entries.create(module.id, {});
    const blank = await entries.create(module.id, {});
    const late = await entries.create(module.id, {});
    const html = (content: string) => ({ content: `<p>${content}</p>`, references: [] });
    await saveFixedEntryValues(database, { entryId: early.id, expectedRevision: early.revision, values: { payload: { note: "alpha" }, body: html("alpha") } });
    await saveFixedEntryValues(database, { entryId: late.id, expectedRevision: late.revision, values: { payload: { note: "zeta" }, body: html("zeta") } });
    await database.prepare("update cms_entry_notes set field_tags=?, created_at=? where id=?").bind(JSON.stringify(["a"]), "2024-01-01T00:00:00.000Z", early.id).run();
    await database.prepare("update cms_entry_notes set created_at=? where id=?").bind("2025-01-01T00:00:00.000Z", blank.id).run();
    await database.prepare("update cms_entry_notes set field_tags=?, created_at=? where id=?").bind(JSON.stringify(["z"]), "2026-01-01T00:00:00.000Z", late.id).run();
    const schema = await entries.schema(module.id);
    for (const key of ["payload", "body", "tags"]) {
      assert.equal(schema.fields.find((field) => field.key === key)?.sortable, true, key);
      assert.equal(schema.columns.find((field) => field.key === key)?.sortable, true, key);
    }
    const ids = async (field: string, direction: "asc" | "desc") =>
      (await entries.query(module.id, { sort: { field, direction } })).items.map((item) => item.id);
    assert.deepEqual(await ids("createdAt", "desc"), [late.id, blank.id, early.id]);
    assert.deepEqual(await ids("createdAt", "asc"), [early.id, blank.id, late.id]);
    assert.deepEqual(await ids("payload", "asc"), [early.id, late.id, blank.id]);
    assert.deepEqual(await ids("payload", "desc"), [late.id, early.id, blank.id]);
    assert.deepEqual(await ids("body", "asc"), [early.id, late.id, blank.id]);
    assert.deepEqual(await ids("tags", "asc"), [early.id, late.id, blank.id]);
    assert.equal((await ids("pageRemark", "asc")).length, 3);
    await assert.rejects(() => entries.query(module.id, { sort: { field: "missing", direction: "asc" } }), /Query sort is not allowed: missing/);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("entry query sorts parents and module references by title and rich text by visible words", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-entry-title-sort-"));
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const modules = createCmsModuleService(database);
    const folders = await modules.create(site.id, { key: "folders", name: "Folders", type: "model" });
    const items = await modules.create(site.id, { key: "items", name: "Items", type: "model", parentKey: "folders" });
    await installEntityFixture(database, folders.id, { key: folders.key, entryProperties: [{ key: "title", type: "text", summary: "title" }] });
    await installEntityFixture(database, items.id, {
      key: items.key,
      entryProperties: [
        { key: "folder", type: "module", reference: "folders" },
        { key: "folders", type: "modules", reference: "folders" },
        { key: "body", type: "rich" },
      ],
    });
    const entries = createCmsEntryService(database);
    const created = [await entries.create(folders.id, {}), await entries.create(folders.id, {})];
    const [low, high] = [...created].sort((left, right) => left.id.localeCompare(right.id));
    await saveFixedEntryValues(database, { entryId: low.id, expectedRevision: low.revision, values: { title: "zeta" } });
    await saveFixedEntryValues(database, { entryId: high.id, expectedRevision: high.revision, values: { title: "alpha" } });
    const reference = (id: string) => ({ reference: "module.folders", id });
    const rich = (text: string, type: string) => ({ content: [{ type, content: [{ type: "text", text }] }], references: [] });
    const alpha = await entries.create(items.id, { parentEntryId: high.id });
    const zeta = await entries.create(items.id, { parentEntryId: low.id });
    const blank = await entries.create(items.id, {});
    await saveFixedEntryValues(database, {
      entryId: alpha.id, expectedRevision: alpha.revision,
      values: { folder: reference(high.id), folders: [reference(high.id)], body: rich("Apple", "paragraph") },
    });
    await saveFixedEntryValues(database, {
      entryId: zeta.id, expectedRevision: zeta.revision,
      values: { folder: reference(low.id), folders: [reference(low.id)], body: rich("Zebra", "heading") },
    });
    const ids = async (field: string, direction: "asc" | "desc") =>
      (await entries.query(items.id, { sort: { field, direction } })).items.map((item) => item.id);
    const titled = [alpha.id, zeta.id];
    assert.deepEqual(await ids("parentEntryId", "asc"), [...titled, blank.id]);
    assert.deepEqual(await ids("parentEntryId", "desc"), [zeta.id, alpha.id, blank.id]);
    assert.deepEqual(await ids("folder", "asc"), [...titled, blank.id]);
    assert.deepEqual(await ids("folders", "desc"), [zeta.id, alpha.id, blank.id]);
    assert.deepEqual(await ids("body", "asc"), [...titled, blank.id]);
    assert.deepEqual(await ids("body", "desc"), [zeta.id, alpha.id, blank.id]);
    const [earlier, later] = [alpha, zeta].sort((left, right) => left.id.localeCompare(right.id));
    await database.prepare("update cms_entry_items set parent_entry_id=?, created_at=? where id=?").bind(high.id, "2026-01-01T00:00:00.000Z", earlier.id).run();
    await database.prepare("update cms_entry_items set parent_entry_id=?, created_at=? where id=?").bind(high.id, "2026-06-01T00:00:00.000Z", later.id).run();
    const tied = async (sort: { field: string; direction: "asc" | "desc"; createdAtDirection?: "asc" | "desc" }) =>
      (await entries.query(items.id, { sort })).items.map((item) => item.id);
    assert.deepEqual(await tied({ field: "parentEntryId", direction: "asc" }), [earlier.id, later.id, blank.id]);
    assert.deepEqual(await tied({ field: "parentEntryId", direction: "asc", createdAtDirection: "desc" }), [later.id, earlier.id, blank.id]);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("entry query uses newest then highest order by default and created time after another field", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-entry-default-sort-"));
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "notes", name: "Notes", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key, entryProperties: [{ key: "title", type: "text", summary: "title" }] });
    const entries = createCmsEntryService(database);
    const created = [await entries.create(module.id, {}), await entries.create(module.id, {}), await entries.create(module.id, {})];
    const [newer, older, alpha] = created;
    const large = "f0000000-0000-4000-8000-000000000001";
    const middle = "80000000-0000-4000-8000-000000000001";
    const small = "10000000-0000-4000-8000-000000000001";
    const rename = async (from: string, to: string) => {
      await database.prepare("update cms_entry_notes set id=? where id=?").bind(to, from).run();
    };
    await rename(newer.id, large);
    await rename(older.id, middle);
    await rename(alpha.id, small);
    const stamp = async (id: string, sortOrder: number, createdAt: string) => {
      await database.prepare("update cms_entry_notes set sort_order=?, created_at=? where id=?").bind(sortOrder, createdAt, id).run();
    };
    await stamp(large, 1, "2026-06-01T00:00:00.000Z");
    await stamp(middle, 9, "2026-01-01T00:00:00.000Z");
    await stamp(small, 2, "2026-01-01T00:00:00.000Z");
    await saveFixedEntryValues(database, { entryId: large, expectedRevision: newer.revision, values: { title: "same" } });
    await saveFixedEntryValues(database, { entryId: middle, expectedRevision: older.revision, values: { title: "same" } });
    await saveFixedEntryValues(database, { entryId: small, expectedRevision: alpha.revision, values: { title: "alpha" } });
    const ids = async (sort: { field: string; direction: "asc" | "desc"; createdAtDirection?: "asc" | "desc"; sortOrderDirection?: "asc" | "desc" }) =>
      (await entries.query(module.id, { sort })).items.map((item) => item.id);
    assert.deepEqual(await ids({ field: "createdAt", direction: "desc" }), [large, small, middle]);
    assert.deepEqual(await ids({ field: "createdAt", direction: "desc", sortOrderDirection: "desc" }), [large, middle, small]);
    assert.deepEqual(await ids({ field: "title", direction: "asc" }), [small, middle, large]);
    assert.deepEqual(await ids({ field: "title", direction: "asc", createdAtDirection: "desc" }), [small, large, middle]);
    assert.deepEqual(await ids({ field: "title", direction: "desc", createdAtDirection: "desc" }), [large, middle, small]);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("CMS entry query can return rich fields as list text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-entry-plain-"));
  const sqlite = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  const database = sqlite;
  try {
    sqlite.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "stories", name: "Stories", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key, entryProperties: [
      { key: "title", type: "text" },
      { key: "detail1", type: "rich" },
    ] });
    const entries = createCmsEntryService(database);
    const entry = await entries.create(module.id, {});
    const document = {
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Kraft ", styles: {} }, { type: "text", text: "widget", styles: { bold: true } }] },
        { type: "image", props: { url: "https://example.com/widget.png" } },
      ],
      references: [{ key: "image-1", reference: "asset.image", id: "d1a90bea-048a-4831-abf2-5387516e2acb" }],
    };
    await database.prepare("update cms_entry_stories set field_title=?, field_detail1=? where id=?").bind("Widget", JSON.stringify(document), entry.id).run();
    const full = await entries.query(module.id, { pageSize: 10 });
    assert.equal(full.items[0]?.fields.title, "Widget");
    assert.equal((full.items[0]?.fields.detail1 as { references: unknown[] }).references.length, 1);
    const listed = await entries.query(module.id, { pageSize: 10, plainDocuments: true });
    assert.equal(listed.items[0]?.fields.title, "Widget");
    assert.deepEqual(listed.items[0]?.fields.detail1, {
      content: [{ type: "text", text: "Kraft widget", styles: {} }],
      references: [],
    });
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});
