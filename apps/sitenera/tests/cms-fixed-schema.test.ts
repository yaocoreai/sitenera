import { compileEntityLayout, createEntitySql } from "@service/features/cms/entry/entity-layout.ts";
import { queryEntityRows } from "@service/features/cms/entry/entity-query.ts";
import { renderSeoTemplateValue } from "@service/features/cms/contract/template.ts";
import { groupFields, presentFields, type FieldRow } from "@service/features/cms/page/fields.ts";
import { splitSql } from "../scripts/db/run.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Miniflare } from "miniflare";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { compileFixedSchemas } from "@service/features/cms/entry/fixed-schema.ts";
import { decodeFixedValue, encodeFixedValue } from "@service/features/cms/entry/fixed-codec.ts";
import { projectFixedSearchFields } from "@service/features/cms/entry/fixed-search.ts";
import { appCms } from "@service/app/cms.ts";
import manifest from "@theme/manifest.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { s } from "@platform/schema/index.ts";
import { installValidator } from "@service/features/install/validator.ts";
import { assertInstallableTheme, type ThemeInstallValueSchema } from "@service/features/cms/sync/service.ts";
import { parseThemeInstallDefinition } from "@service/features/cms/sync/setting.ts";
import { themeInstallSchema } from "@service/features/cms/sync/validator.ts";
import { encodeFixedInput } from "@service/features/cms/entry/fixed-input.ts";
import { fixedTranslationColumns, fixedTranslationSource } from "@service/features/cms/entry/fixed-translation.ts";
import { fixedTablesExist } from "@service/features/cms/entry/fixed-tables.ts";
import { canonicalOwnerTranslation } from "@service/features/cms/field/owner-translation.ts";

const Sqlite = await loadSqliteConstructor();

test("nested containers store one business column and reject invalid descendants", () => {
  const content = { key: "content", type: "array", items: { type: "object", fields: [
    { key: "nodes", type: "tree", fields: [{ key: "title", type: "text" }] },
  ] } };
  const compiled = compileFixedSchemas([{ key: "article", entryProperties: [content] }])[0]!;
  const sql = createEntitySql(compileEntityLayout(compiled));
  assert.match(sql, /"field_content" TEXT/i);
  assert.doesNotMatch(sql, /field_nodes|field_title/);
  const invalid = { ...content, label: "Content", items: { type: "object", fields: [{ key: "nodes", label: "Nodes", type: "array" }] } };
  assert.throws(() => assertInstallableTheme({
    modules: [{ key: "article", name: "Article", kind: "model", entryProperties: [invalid] }],
  }), /requires items: article\.content\.items\.nodes/);
});

test("theme field parsing reports cycles and permits shared child declarations", () => {
  const leaf = { key: "name", label: "Name", type: "text" };
  const left = { key: "left", label: "Left", type: "object", fields: [leaf] };
  const right = { ...left, key: "right" };
  const schema = themeInstallSchema(s);
  assert.doesNotThrow(() => schema.parse({ site: { properties: [left, right] } }));
  const cycle = { type: "array", items: {} };
  cycle.items = cycle;
  const result = schema.safeParse({ site: { properties: [{ ...left, fields: [{ ...leaf, items: cycle }] }] } });
  assert.equal(result.success, false);
  if (!result.success) {
    assert.equal(result.issues[0]?.code, "cyclic_value");
    assert.deepEqual(result.issues[0]?.path, ["site", "properties", 0, "fields", 0, "items", "items"]);
  }
});

test("deep field declarations survive install, settings and entity storage", async () => {
  let items: ThemeInstallValueSchema = { type: "text" };
  for (let i = 0; i < 320; i++) items = { type: "array", items };
  const content = { ...items, key: "content", label: "Content" };
  const theme = { modules: [{ key: "article", kind: "model", name: "Article", entryProperties: [content] }] };
  const setup = { account: "owner", name: "Owner", password: "password123", siteName: "Test", defaultLocale: "en", defaultCurrency: "usd", theme };
  const installed = installValidator.setup.parse(setup).theme!;
  const settings = parseThemeInstallDefinition(theme);
  for (const definition of [installed, settings]) {
    assertInstallableTheme(definition);
    assert.deepEqual(definition.modules![0]!.entryProperties, [content]);
  }
  const compiled = compileFixedSchemas(installed.modules!)[0]!;
  const sql = createEntitySql(compileEntityLayout(compiled));
  const schema = compiled.entry;
  let value: unknown = "Leaf";
  for (let i = 0; i < 320; i++) value = [value];
  const encoded = encodeFixedInput(schema, { content: value });
  const sqlite = createSqliteDatabase(":memory:", Sqlite);
  const mf = new Miniflare({ workers: [{ config: { name: "cms-deep-model", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] });
  try {
    const d1 = createWorkersD1Database(await mf.getD1Database("DB"));
    for (const database of [sqlite, d1]) {
      await database.batch(splitSql(sql).map(statement => database.prepare(statement)));
      const columns = await database.prepare("select name,type from pragma_table_info('cms_entry_article') where name glob 'field_*'").all();
      assert.deepEqual(columns.results, [{ name: "field_content", type: "TEXT" }]);
      await database.prepare("insert into cms_entry_article (id,module_id,status,created_at,updated_at,field_content) values ('entry','article','active','now','now',?)").bind(encoded.content).run();
      const row = await database.prepare("select field_content from cms_entry_article where id='entry'").first<{ field_content: string }>();
      assert.deepEqual(decodeFixedValue(schema.fields[0]!, row!.field_content), value);
    }
  } finally { sqlite.close(); await mf.dispose(); }
});

test("fixed table checks batch more than 100 names within D1 limits", async () => {
  const root = await mkdtemp(join(tmpdir(), "cms-fixed-table-check-"));
  const database = createSqliteDatabase(join(root, "site.sqlite"), Sqlite);
  try {
    const tables = Array.from({ length: 205 }, (_, index) => `batch_part_${index}`);
    database.execute(tables.map((name) => `create table "${name}" (id text);`).join("\n"));
    let queries = 0;
    const bounded = withD1ParameterLimit(database);
    const counted = new Proxy(bounded, { get(target, key, receiver) {
      if (key !== "prepare") return Reflect.get(target, key, receiver);
      return (sql: string) => { queries += 1; return target.prepare(sql); };
    } });
    assert.equal(await fixedTablesExist(counted, tables), true);
    assert.equal(queries, 3);
    await database.prepare(`drop table "${tables[150]}"`).run();
    assert.equal(await fixedTablesExist(counted, tables), false);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("install and settings preserve nested provider constraints used for entity writes", () => {
  const content = {
    key: "content", label: "Content", type: "array", minItems: 1, maxItems: 1,
    presentation: { sortable: false, stableId: false },
    items: { type: "tree", maxDepth: 1, maxItems: 2, fields: [
      { key: "title", label: "Title", type: "text", default: "Draft", presentation: { control: "text" } },
    ] },
  };
  const manifest = { modules: [{ key: "page", name: "Page", entryProperties: [content] }] };
  for (const parsed of [themeInstallSchema(s).parse(manifest), parseThemeInstallDefinition(manifest)]) {
    const fields = parsed.modules![0]!.entryProperties!;
    assert.deepEqual(fields, [content]);
    const schema = compileFixedSchemas([{ key: "page", entryProperties: fields }])[0]!.entry;
    const leaf = { id: "1", title: "Page", children: [] };
    const value = [[leaf]];
    assert.equal(encodeFixedInput(schema, { content: value }).content, JSON.stringify(value));
    for (const invalid of [[], [[], []], [[{ ...leaf, children: [leaf] }]]]) {
      assert.throws(() => encodeFixedInput(schema, { content: invalid }), /Invalid CMS field value: content/);
    }
  }
});

test("theme model validation accepts more than 200 fields", () => {
  const fields = Array.from({ length: 201 }, (_, index) => ({ key: `field-${index}`, label: `Field ${index}`, type: "text" }));
  const result = themeInstallSchema(s).parse({ modules: [{ key: "product", name: "Product", entryProperties: fields }] });
  assert.equal(result.modules?.[0]?.entryProperties?.length, 201);
});

test("a value type occupies one entity column and price stores only the amount", () => {
  const values = new Map(appCms.registrations.flatMap((registration) => registration.values.map((value) => [value.spec.name, value.spec] as const)));
  for (const spec of values.values()) assert.equal(spec.column.storage, spec.storage);
  assert.deepEqual(values.get("price")?.column, { storage: "integer", sqlType: "INTEGER", query: "value", scale: 100 });
  assert.equal(values.get("object")?.column.query, "none");
  assert.equal(values.get("object")?.column.sqlType, "TEXT");
  assert.deepEqual(values.get("code")?.column, { storage: "json", sqlType: "TEXT", query: "extract", extract: "$.content" });
  assert.equal(values.get("modules")?.column.query, "index");
  const layout = compileEntityLayout(compileFixedSchemas([{
    key: "product",
    entryProperties: [
      { key: "price", type: "price" },
      { key: "specs", type: "object", fields: [{ key: "label", type: "text" }] },
    ],
  }])[0]!);
  const sql = createEntitySql(layout);
  assert.match(sql, /"field_price" INTEGER/);
  const encoded = encodeFixedInput(layout.schema, { price: 12.34 });
  assert.equal(encoded.price, 1234);
  assert.equal(decodeFixedValue(layout.fields[0]!.field, encoded.price), 12.34);
  assert.equal(encodeFixedInput(layout.schema, { price: -1.2 }).price, -120);
  assert.equal(renderSeoTemplateValue("{{ entry.fields.price | price_amount }}", { entry: { fields: { price: 12.3 } }, site: { defaultCurrency: "usd" } }, "https://example.com"), "12.30");
  assert.equal(renderSeoTemplateValue("{{ entry.fields.price | price_currency }}", { entry: { fields: { price: 12.3 } }, site: { defaultCurrency: "usd" } }, "https://example.com"), "USD");
  assert.equal(renderSeoTemplateValue("{{ entry.fields.price | price_amount }}", { entry: { fields: { price: { amount: 12.3, currency: "EUR" } } }, site: { defaultCurrency: "usd" } }, "https://example.com"), undefined);
  assert.match(sql, /"field_specs" TEXT/);
  assert.equal(sql.split("field_price").length, 2);
  assert.doesNotMatch(sql, /currency/);
});

test("canonical text fields store one spelling", async () => {
  const database = createSqliteDatabase(":memory:", Sqlite);
  try {
    const layout = compileEntityLayout(compileFixedSchemas([{
      key: "product",
      entryProperties: [{ key: "color", type: "color" }, { key: "day", type: "date" }, { key: "time", type: "time" }, { key: "when", type: "datetime" }],
    }])[0]!);
    const encoded = encodeFixedInput(layout.schema, { color: " #AABBCC ", day: " 2020-01-02 ", time: " 09:30 ", when: " 2020-01-02 03:04 " });
    assert.equal(encoded.color, "#aabbcc");
    assert.equal(encoded.day, "2020-01-02");
    assert.equal(encoded.time, "09:30:00");
    assert.equal(encoded.when, "2020-01-02T03:04:00Z");
    database.execute(createEntitySql(layout));
    await database.prepare(`insert into "${layout.table}" (id,module_id,status,created_at,updated_at,field_color,field_day,field_time,field_when) values (?,?,?,?,?,?,?,?,?)`).bind("one", "module", "active", "now", "now", encoded.color, encoded.day, encoded.time, encoded.when).run();
    const options = { defaultLocale: "en", module: { type: "model", route_prefix: "" } };
    assert.equal((await queryEntityRows(database, layout, "module", { filters: [{ field: "color", operator: "eq", value: "#AABBCC" }] }, options)).total, 1);
    assert.equal((await queryEntityRows(database, layout, "module", { filters: [{ field: "day", operator: "eq", value: " 2020-01-02 " }] }, options)).total, 1);
    assert.equal((await queryEntityRows(database, layout, "module", { filters: [{ field: "time", operator: "eq", value: " 09:30 " }] }, options)).total, 1);
    assert.equal((await queryEntityRows(database, layout, "module", { filters: [{ field: "when", operator: "eq", value: "2020-01-02 03:04" }] }, options)).total, 1);
    assert.equal((await queryEntityRows(database, layout, "module", { filters: [{ field: "when", operator: "eq", value: "2020-01-02T03:04:00Z" }] }, options)).total, 1);
  } finally { database.close(); }
});

test("nested canonical text uses the column spelling and nested price stays decimal", () => {
  const layout = compileEntityLayout(compileFixedSchemas([{
    key: "product",
    entryProperties: [
      { key: "specs", type: "object", fields: [{ key: "color", type: "color" }, { key: "time", type: "time" }, { key: "when", type: "datetime" }, { key: "price", type: "price" }] },
      { key: "swatches", type: "array", items: { type: "color" } },
      { key: "nodes", type: "tree", fields: [{ key: "when", type: "datetime" }] },
    ],
  }])[0]!);
  const encoded = encodeFixedInput(layout.schema, {
    specs: { color: " #AABBCC ", time: " 09:30 ", when: " 2020-01-02 03:04Z ", price: 12.34 },
    swatches: [" #AABBCC "],
    nodes: [{ id: "1", when: "2020-01-02 03:04", children: [{ id: "1", when: "2020-01-02T04:05:00Z", children: [] }] }],
  });
  assert.deepEqual(JSON.parse(String(encoded.specs)), { color: "#aabbcc", time: "09:30:00", when: "2020-01-02T03:04:00Z", price: 12.34 });
  assert.deepEqual(JSON.parse(String(encoded.swatches)), ["#aabbcc"]);
  assert.deepEqual(JSON.parse(String(encoded.nodes)), [{ id: "1", when: "2020-01-02T03:04:00Z", children: [{ id: "1", when: "2020-01-02T04:05:00Z", children: [] }] }]);
});

test("a price filter compares minor units stored in the integer column", async () => {
  const database = createSqliteDatabase(":memory:", Sqlite);
  try {
    const layout = compileEntityLayout(compileFixedSchemas([{ key: "product", entryProperties: [{ key: "price", type: "price" }] }])[0]!);
    database.execute(createEntitySql(layout));
    await database.prepare(`insert into "${layout.table}" (id,module_id,status,created_at,updated_at,field_price) values (?,?,?,?,?,?)`).bind("one", "module", "active", "now", "now", 1234).run();
    const options = { defaultLocale: "en", module: { type: "model", route_prefix: "" } };
    assert.equal((await queryEntityRows(database, layout, "module", { filters: [{ field: "price", operator: "gte", value: 100 }] }, options)).total, 0);
    assert.equal((await queryEntityRows(database, layout, "module", { filters: [{ field: "price", operator: "gte", value: 12.34 }] }, options)).total, 1);
    assert.equal((await queryEntityRows(database, layout, "module", { filters: [{ field: "price", operator: "gt", value: 12.34 }] }, options)).total, 0);
    await assert.rejects(() => queryEntityRows(database, layout, "module", { filters: [{ field: "price", operator: "eq", value: 12.345 }] }, options), /Invalid filter/);
  } finally { database.close(); }
});

test("fixed schema compiles the real theme manifest with distinct module tables", () => {
  const schemas = compileFixedSchemas(manifest.modules ?? []);
  assert.equal(schemas.length, manifest.modules?.length);
  const registered = new Map(appCms.registrations.flatMap((registration) => registration.values.map((value) => [value.spec.name, value.spec] as const)));
  for (const schema of schemas) for (const field of [...schema.module.fields, ...schema.entry.fields]) {
    assert.equal(field.storage, registered.get(field.type)?.storage, field.key);
    assert.equal(field.many, registered.get(field.type)?.many, field.key);
  }
  assert.equal(new Set(schemas.map(item => compileEntityLayout(item).table)).size, schemas.length);
  const page = schemas.find((item) => item.key === "page");
  assert.ok(page);
  assert.equal(compileEntityLayout(page).table, "cms_entry_page");
  assert.equal(page.entry.fields.find((field) => field.key === "title")?.locale, true);
});

test("fixed value codec preserves text, structured values and references", () => {
  const schema = compileFixedSchemas([{ key: "product", entryProperties: [
    { key: "title", type: "text" }, { key: "price", type: "number" }, { key: "enabled", type: "switch" },
    { key: "category", type: "module", reference: "product-cate" }, { key: "categories", type: "modules", reference: "product-cate" },
    { key: "content", type: "array" },
  ] }])[0]!;
  const values = { title: "Hello", price: 4.5, enabled: true, category: { reference: "module.product-cate", id: "d91d81d1-cb2b-4f87-9d99-4bf57c469920" }, categories: [{ reference: "module.product-cate", id: "d91d81d1-cb2b-4f87-9d99-4bf57c469920" }], content: [{ label: "item" }] };
  for (const field of schema.entry.fields) {
    const value = values[field.key as keyof typeof values];
    assert.deepEqual(decodeFixedValue(field, encodeFixedValue(field, value)), value, field.key);
  }
});

test("fixed input validates registered field shapes before encoding", () => {
  const schema = compileFixedSchemas([{ key: "product", entryProperties: [
    { key: "title", type: "text", locale: true },
    { key: "price", type: "number" },
    { key: "items", type: "array", items: { type: "object", fields: [{ key: "name", type: "text" }] } },
    { key: "categories", type: "modules", reference: "category" },
    { key: "grid", type: "table", columnForm: "labels" },
  ] }])[0]!.entry;
  assert.deepEqual(encodeFixedInput(schema, { title: "Widget", price: 2, items: [{ name: "Box" }] }), { title: "Widget", price: 2, items: '[{"name":"Box"}]' });
  assert.throws(() => encodeFixedInput(schema, { price: "2" }), /Invalid CMS field value/);
  assert.throws(() => encodeFixedInput(schema, { items: [{ unknown: "x" }] }), /Invalid CMS field value/);
  assert.throws(() => encodeFixedInput(schema, { categories: [{ reference: "module.other", id: "11111111-1111-4111-8111-111111111111" }] }), /Invalid CMS field value/);
  assert.deepEqual(encodeFixedInput(schema, { grid: [["Widget", "2"]] }, { current: { labels: ["Name", "Price"] } }), { grid: '[["Widget","2"]]' });
  assert.throws(() => encodeFixedInput(schema, { unknown: "x" }), /Unknown or nonlocalizable/);
  assert.throws(() => encodeFixedInput(schema, { price: 2 }, { translated: true }), /Unknown or nonlocalizable/);
});

test("fixed translations use field keys and retain nontranslated structured data", () => {
  const schema = compileFixedSchemas([{ key: "product", entryProperties: [
    { key: "title", type: "text", locale: true },
    { key: "card", type: "object", locale: true, fields: [{ key: "name", type: "text" }, { key: "code", type: "text", locale: false }] },
    { key: "price", type: "number" },
  ] }])[0]!.entry;
  const fields = { title: "Widget", card: { name: "Box", code: "SKU" }, price: 12 };
  assert.deepEqual(fixedTranslationSource(schema, fields), { title: "Widget", card: { name: "Box" } });
  assert.equal(JSON.stringify(fixedTranslationSource(schema, fields)), JSON.stringify(fixedTranslationSource({ ...schema, fields: [...schema.fields].reverse() }, fields)));
  assert.equal(JSON.stringify(canonicalOwnerTranslation({ group: { b: 2, a: 1 } })), JSON.stringify(canonicalOwnerTranslation({ group: { a: 1, b: 2 } })));
  assert.deepEqual(fixedTranslationColumns(schema, fields, { title: "\u80f6\u5e26", card: { name: "\u76d2\u5b50" } }), { title: "\u80f6\u5e26", card: '{"name":"\u76d2\u5b50","code":"SKU"}' });
  assert.throws(() => fixedTranslationColumns(schema, fields, { title: 42 }), /Invalid translated CMS field value/);
});

test("fixed schema rejects duplicate fields and unknown types", () => {
  const field = { key: "title", type: "text" };
  assert.throws(() => compileFixedSchemas([{ key: "product", entryProperties: [field, field] }]), /duplicate CMS field/);
  const maxKey = "a".repeat(128);
  const longKey = maxKey + "a";
  assert.doesNotThrow(() => compileFixedSchemas([{ key: maxKey, entryProperties: [{ key: maxKey, type: "module", reference: maxKey }] }]));
  assert.throws(() => compileFixedSchemas([{ key: longKey }]), /Invalid CMS module key/);
  assert.throws(() => compileFixedSchemas([{ key: "product", entryProperties: [{ key: longKey, type: "text" }] }]), /Invalid or duplicate CMS field key/);
  assert.throws(() => compileFixedSchemas([{ key: "product", entryProperties: [{ key: "tags", type: "modules", reference: longKey }] }]), /Invalid CMS field reference/);
  assert.throws(() => compileFixedSchemas([{ key: "product", entryProperties: [{ key: "x", type: "unknown" }] }]), /Unknown CMS field type/);
});

test("optional CMS fields named constructor stay absent until explicitly set", () => {
  const child = { key: "constructor", type: "text", locale: true };
  const fields = compileFixedSchemas([{ key: "product", entryProperties: [
    child, { key: "card", type: "object", fields: [child], locale: true },
    { key: "menu", type: "tree", fields: [child] },
  ] }])[0]!.entry;
  assert.deepEqual(projectFixedSearchFields(fields, "siteModuleEntry", {}, "en"), []);
  const menu = [{ id: "1", children: [] }];
  assert.deepEqual(encodeFixedInput(fields, { card: {}, menu }), { card: "{}", menu: JSON.stringify(menu) });
  assert.deepEqual(fixedTranslationSource(fields, { card: {} }), {});
  const pageField: FieldRow = { scope: "entry", ownerId: "entry", key: "constructor", fieldType: "text",
    localized: true, source: "Maker", value: "Maker", fixed: { ownerType: "siteModuleEntry", schema: fields } };
  assert.deepEqual(groupFields([pageField]), { constructor: "Maker" });
  assert.deepEqual(presentFields([pageField]), { entry: { constructor: "Maker" } });
  const values = { constructor: "Maker", card: { constructor: "Builder" } };
  assert.deepEqual(fixedTranslationSource(fields, values), values);
  assert.deepEqual(fixedTranslationColumns(fields, values, { card: {} }), { card: '{"constructor":"Builder"}' });
});

test("fixed search projections keep language and visibility boundaries", () => {
  const schema = compileFixedSchemas([{ key: "product", entryProperties: [
    { key: "title", type: "text", locale: true }, { key: "secret", type: "text", visibility: "private" },
    { key: "disabled", type: "text", searchable: false }, { key: "price", type: "number" },
  ] }])[0]!.entry;
  const source = projectFixedSearchFields(schema, "siteModuleEntry", { title: "  Harbor\nWIDGET ", secret: "Private", disabled: "skip", price: 5 }, "en");
  assert.deepEqual(source, [
    { fieldKey: "title", locale: "en", searchText: "harbor widget", visibility: "public" },
    { fieldKey: "secret", locale: "en", searchText: "private", visibility: "private" },
  ]);
  assert.deepEqual(projectFixedSearchFields(schema, "siteModuleEntry", { title: "\u6e2f\u6e7e" }, "zh"), [
    { fieldKey: "title", locale: "zh", searchText: "\u6e2f\u6e7e", visibility: "public" },
  ]);
});
