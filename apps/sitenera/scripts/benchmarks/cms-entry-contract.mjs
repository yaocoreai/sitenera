import "@service/app/cms.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveRepositoryPath } from "@platform/environment/repository.ts";
import { performance } from "node:perf_hooks";
import Sqlite from "better-sqlite3";
import { createSqliteDatabase } from "@platform/database/sqlite.ts";
import { createCmsEntryService, readCmsSiteLocales } from "@service/app/maintenance.ts";

const args = new Map(process.argv.slice(2).map((arg) => {
  const split = arg.indexOf("=");
  if (!arg.startsWith("--") || split < 0) throw new Error(`Expected --name=value: ${arg}`);
  return [arg.slice(2, split), arg.slice(split + 1)];
}));
const configuredDatabase = args.get("database");
const sourceFile = configuredDatabase ? resolve(configuredDatabase) : resolveRepositoryPath("packages/platform/runtime/sqlite/default.sqlite");
const iterations = Number(args.get("iterations") ?? 20);
if (!Number.isSafeInteger(iterations) || iterations < 5 || iterations > 1000) throw new Error("iterations must be 5..1000");

const directory = await mkdtemp(join(tmpdir(), "sitenera-cms-bench-"));
const copyFile = join(directory, "bench.sqlite");
const source = new Sqlite(sourceFile, { readonly: true, fileMustExist: true });
try {
  await source.backup(copyFile);
} finally {
  source.close();
}
const sqlite = createSqliteDatabase(copyFile, Sqlite);
const raw = new Sqlite(copyFile);
const meter = measuredDatabase(sqlite);
const entity = createCmsEntryService(meter.database);

try {
  const product = raw.prepare("select id, key from cms_modules where key='product'").get();
  if (!product) throw new Error("The source database has no product module");
  const locale = (await readCmsSiteLocales(meter.database))?.defaultLocale ?? "en";
  const count = raw.prepare("select count(*) as n from cms_entry_product where module_id=?").get(product.id).n;
  const columnCount = raw.prepare("select count(*) as n from pragma_table_info('cms_entry_product') where name glob 'field_*'").get().n;

  const materializeStart = performance.now();
  const products = [];
  for (let page = 1; ; page += 1) {
    const result = await entity.query(product.id, { locale, page, pageSize: 100, sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" } });
    products.push(...result.items);
    if (products.length >= result.total || result.items.length === 0) break;
  }
  assert.equal(products.length, count);
  const searchRows = raw.prepare(`
    select s.owner_id, group_concat(s.search_text, ' ') as search_text from cms_index_search s
    join cms_entry_product e on e.id=s.owner_id where s.locale=? and e.module_id=? group by s.owner_id
  `).all(locale, product.id);
  const searchByEntry = new Map(searchRows.map((row) => [row.owner_id, row.search_text ?? ""]));
  raw.exec(`
    create table bench_products (
      id text primary key, parent_entry_id text, status text not null,
      sort_order integer not null, created_at text not null, title text,
      search_text text not null, page_remark text, entry_json text not null
    );
    create index bench_products_order on bench_products(status, sort_order desc, created_at asc, id asc);
    create index bench_products_parent on bench_products(parent_entry_id, status, sort_order desc, created_at asc, id asc);
    create table bench_product_categories (entry_id text not null, category_id text not null, primary key(entry_id, category_id));
    create index bench_product_categories_category on bench_product_categories(category_id, entry_id);
  `);
  const insert = raw.prepare("insert into bench_products values (?,?,?,?,?,?,?,?,?)");
  const insertCategory = raw.prepare("insert or ignore into bench_product_categories values (?,?)");
  raw.transaction(() => {
    for (const item of products) {
      const fields = item.fields ?? {};
      const searchable = searchByEntry.get(item.id) ?? "";
      insert.run(item.id, item.parentEntryId, item.status, item.sortOrder, item.createdAt,
        typeof fields.title === "string" ? fields.title : null, searchable, item.page?.remark ?? null, JSON.stringify(item));
      const categories = Array.isArray(fields.categories) ? fields.categories : fields.categories ? [fields.categories] : [];
      for (const category of categories) {
        const id = typeof category === "string" ? category : category?.id;
        if (typeof id === "string") insertCategory.run(item.id, id);
      }
    }
  })();
  const materializeMs = performance.now() - materializeStart;
  const typed = typedDriver(meter.database);
  const listFields = ["title", "description", "image", "image1", "pdf", "categories"];
  const listCases = [
    { name: "list-first", input: { locale, page: 1, pageSize: 20, requireActive: true, fieldKeys: listFields, sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" } } },
    { name: "list-middle", input: { locale, page: Math.max(1, Math.ceil(count / 40)), pageSize: 20, requireActive: true, fieldKeys: listFields, sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" } } },
    { name: "list-last", input: { locale, page: Math.max(1, Math.ceil(count / 20)), pageSize: 20, requireActive: true, fieldKeys: listFields, sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" } } },
  ];
  const detailCases = [products[0], products[Math.floor(products.length / 2)], products.at(-1)]
    .filter(Boolean).map((item, index) => ({ name: `detail-${index + 1}`, input: { locale, page: 1, pageSize: 1, filters: [{ field: "id", operator: "eq", value: item.id }] } }));
  const cases = [...listCases, ...detailCases];
  const report = [];
  for (const testCase of cases) {
    const left = () => entity.query(product.id, testCase.input);
    const right = () => typed.query(testCase.input);
    const a = await left();
    const b = await right();
    assert.deepEqual(b.items.map((item) => item.id), a.items.map((item) => item.id), `${testCase.name} ids`);
    assert.equal(b.total, a.total, `${testCase.name} total`);
    for (const [index, item] of a.items.entries()) assert.deepEqual(b.items[index], item, `${testCase.name} item ${index}`);
    report.push(await compare(testCase.name, left, right, meter, iterations));
  }

  const keyword = args.get("keyword") ?? "widget";
  if (keyword) {
    const input = { locale, keyword, page: 1, pageSize: 20, requireActive: true, fieldKeys: listFields,
      sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" } };
    const left = () => entity.query(product.id, input);
    const right = () => typed.query(input);
    const a = await left();
    const b = await right();
    assert.deepEqual(b.items, a.items, "keyword items");
    assert.equal(b.total, a.total, "keyword total");
    report.push(await compare("keyword", left, right, meter, iterations));
  }

  const categoryModule = raw.prepare("select id from cms_modules where key='product-cate'").get();
  let category;
  if (categoryModule) {
    category = raw.prepare("select id from \"cms_entry_product-cate\" where module_id=? and status='active' order by sort_order desc, id limit 1").get(categoryModule.id);
  }
  if (category) {
    const entityCategory = async () => {
      const branch = await categoryBranch(meter.database, category.id);
      const items = [];
      for (let page = 1; ; page += 1) {
        const result = await entity.query(product.id, { locale, page, pageSize: 100, requireActive: true, fieldKeys: listFields, sort: { field: "sortOrder", direction: "desc" } });
        items.push(...result.items);
        if (items.length >= result.total || result.items.length < 100) break;
      }
      const filtered = items.filter((item) => branch.includes(item.parentEntryId) || categoryIdsFor(item.fields?.categories).some((id) => branch.includes(id)))
        .sort(compareProductOrder);
      return { items: filtered.slice(0, 20), total: filtered.length };
    };
    const typedCategory = () => typed.category(category.id, 1, 20, listFields);
    const a = await entityCategory();
    const b = await typedCategory();
    assert.deepEqual(b.items, a.items, "category items");
    assert.equal(b.total, a.total, "category total");
    report.push(await compare("category-first", entityCategory, typedCategory, meter, iterations));
    const entityContract = () => entity.query(product.id, {
      locale, page: 1, pageSize: 20, requireActive: true, fieldKeys: listFields,
      categoryBranch: { rootEntryId: category.id, referenceFieldKey: "categories" },
      sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" },
    });
    const contracted = await entityContract();
    assert.deepEqual(contracted.items, a.items, "category contract items");
    assert.equal(contracted.total, a.total, "category contract total");
    report.push(await compare("category-contract", entityContract, typedCategory, meter, iterations));
  }

  const sweepDetails = async (driver) => {
    const items = [];
    for (const product of products) {
      const result = await driver.query({ locale, page: 1, pageSize: 1, filters: [{ field: "id", operator: "eq", value: product.id }] });
      items.push(result.items[0]);
    }
    return items;
  };
  const entitySweep = { query: (input) => entity.query(product.id, input) };
  const entityDetailItems = await sweepDetails(entitySweep);
  const typedDetailItems = await sweepDetails(typed);
  for (let index = 0; index < products.length; index += 1) {
    assert.equal(typedDetailItems[index]?.id, entityDetailItems[index]?.id, `detail sweep id ${index}`);
    assert.deepEqual(typedDetailItems[index], entityDetailItems[index], `detail sweep item ${index}`);
  }
  const entityDetails = await meter.measure(() => sweepDetails(entitySweep));
  const typedDetails = await meter.measure(() => sweepDetails(typed));
  const categoryIds = categoryModule
    ? raw.prepare("select id from \"cms_entry_product-cate\" where module_id=? and status='active' order by id").all(categoryModule.id).map((row) => row.id)
    : [];
  const sweepCategories = async (kind) => {
    const totals = [];
    for (const categoryId of categoryIds) {
      if (kind === "typed") {
        const result = await typed.category(categoryId, 1, 20, listFields);
        totals.push({ total: result.total, ids: result.items.map((item) => item.id) });
      }
      else if (kind === "contract") {
        const result = await entity.query(product.id, {
          locale, page: 1, pageSize: 20, requireActive: true, fieldKeys: listFields,
          categoryBranch: { rootEntryId: categoryId, referenceFieldKey: "categories" },
          sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" },
        });
        totals.push({ total: result.total, ids: result.items.map((item) => item.id) });
      }
      else {
        const branch = await categoryBranch(meter.database, categoryId);
        const rows = [];
        for (let page = 1; ; page += 1) {
          const result = await entity.query(product.id, { locale, page, pageSize: 100, requireActive: true, fieldKeys: listFields,
            sort: { field: "sortOrder", direction: "desc" } });
          rows.push(...result.items);
          if (rows.length >= result.total || result.items.length < 100) break;
        }
        const filtered = rows.filter((item) => branch.includes(item.parentEntryId) || categoryIdsFor(item.fields?.categories).some((id) => branch.includes(id)))
          .sort(compareProductOrder);
        totals.push({ total: filtered.length, ids: filtered.slice(0, 20).map((item) => item.id) });
      }
    }
    return totals;
  };
  const entityCategoryTotals = await sweepCategories("entity");
  const typedCategoryTotals = await sweepCategories("typed");
  assert.deepEqual(typedCategoryTotals, entityCategoryTotals, "all category totals");
  assert.deepEqual(await sweepCategories("contract"), entityCategoryTotals, "all category contract totals");
  const entityCategories = await meter.measure(() => sweepCategories("entity"));
  const typedCategories = await meter.measure(() => sweepCategories("typed"));
  const contractCategories = await meter.measure(() => sweepCategories("contract"));

  const plan = await meter.database.prepare("explain query plan select id from bench_products where status='active' order by sort_order desc, created_at asc, id asc limit 20").all();
  const categoryPlan = category ? await typed.categoryPlan(category.id) : [];
  const searchPlan = await meter.database.prepare("explain query plan select id from bench_products where instr(search_text,?)>0 order by sort_order desc limit 20")
    .bind(keyword || "widget").all();
  const output = {
    benchmark: "CMS entity service versus typed-table contract prototype",
    source: sourceFile,
    data: { productEntries: count, productFieldColumns: columnCount, sourceLocale: locale, materializeMs: round(materializeMs) },
    environment: { node: process.version, platform: process.platform, arch: process.arch, iterations },
    plan: {
      list: plan.results.map((row) => row.detail),
      category: categoryPlan,
      keyword: searchPlan.results.map((row) => row.detail),
    },
    cases: report,
    fullReadSweep: {
      productDetails: products.length,
      categoryPages: categoryIds.length,
      details: { entity: summarizeSweep(entityDetails), typed: summarizeSweep(typedDetails) },
      categories: { entity: summarizeSweep(entityCategories), contract: summarizeSweep(contractCategories), typed: summarizeSweep(typedCategories) },
    },
    d1ParameterLimit: {
      limit: 100,
      baselineExceedsLimit: [entityDetails, entityCategories].some((sample) => sample.maxBindings > 100),
      largestObservedBindingCount: Math.max(entityDetails.maxBindings, entityCategories.maxBindings),
      largestObservedSql: [entityDetails, entityCategories].sort((a, b) => b.maxBindings - a.maxBindings)[0]?.maxBindingSql ?? null,
    },
    limitations: [
      "The typed table is a read-only prototype populated from entity service results, not registered in the production CMS.",
      "The sweep uses the source locale.",
      "SQLite process timings omit D1 network round trips, row billing, Worker CPU, and concurrent traffic.",
      "Writes, cache behavior, full HTTP rendering, merchant feeds, analytics, and reference resolution are not compared.",
      "The service uses the current workspace and a local database snapshot.",
    ],
  };
  if (args.has("output")) {
    const path = resolve(args.get("output"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(output, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
} finally {
  raw.close();
  sqlite.close();
  await rm(directory, { recursive: true, force: true });
}

function measuredDatabase(database) {
  let current = null;
  const tick = (sql, count) => {
    if (!current) return;
    current.queries += 1;
    if (count > current.maxBindings) {
      current.maxBindings = count;
      current.maxBindingSql = sql;
    }
  };
  const wrap = (statement, sql, count = 0) => ({
    statement, sql, count,
    bind(...values) { return wrap(statement.bind(...values), sql, values.length); },
    async first() { tick(sql, count); return statement.first(); },
    async all() { tick(sql, count); return statement.all(); },
    async run() { tick(sql, count); return statement.run(); },
  });
  return {
    database: {
      prepare(sql) { return wrap(database.prepare(sql), sql); },
      batch(statements) {
        for (const item of statements) tick(item.sql, item.count);
        return database.batch(statements.map(item => item.statement));
      },
    },
    async measure(fn) {
      current = { queries: 0, maxBindings: 0, maxBindingSql: null };
      const start = performance.now();
      try { await fn(); return { ms: performance.now() - start, ...current }; }
      finally { current = null; }
    },
  };
}

function typedDriver(database) {
  const categorySql = `with recursive branch(id, depth) as (
    select ?, 0 union all
    select child.id, branch.depth + 1 from \"cms_entry_product-cate\" child
    join branch on child.parent_entry_id=branch.id where child.status='active' and branch.depth < 6
  ), matched(id) as (
    select entry.id from bench_products entry where entry.status='active' and entry.parent_entry_id in (select id from branch)
    union
    select cat.entry_id from bench_product_categories cat
    where cat.category_id in (select id from branch)
      and exists (select 1 from bench_products entry where entry.id=cat.entry_id and entry.status='active')
  )`;
  const fieldsFor = (row, fieldKeys) => {
    const item = JSON.parse(row.entry_json);
    const all = item.fields;
    const fields = fieldKeys === undefined ? all : Object.fromEntries(fieldKeys.filter((key) => key in all).map((key) => [key, all[key]]));
    return { ...item, fields };
  };
  async function execute(where, params, page, pageSize, fieldKeys) {
    const filter = where.join(" and ");
    const rows = await database.prepare(`select * from bench_products entry where ${filter} order by entry.sort_order desc, entry.created_at asc, entry.id asc limit ? offset ?`)
      .bind(...params, pageSize, (page - 1) * pageSize).all();
    const count = await database.prepare(`select count(*) as n from bench_products entry where ${filter}`).bind(...params).first();
    return { items: rows.results.map((row) => fieldsFor(row, fieldKeys)), total: count.n, page, pageSize };
  }
  return {
    async query(input) {
      const where = ["1=1"];
      const params = [];
      if (input.requireActive) { where.push("entry.status=?"); params.push("active"); }
      for (const filter of input.filters ?? []) {
        if (filter.field !== "id" || filter.operator !== "eq") throw new Error("Prototype supports only id equality");
        where.push("entry.id=?"); params.push(filter.value);
      }
      if (input.keyword) {
        const term = input.keyword.trim().toLowerCase();
        where.push("(entry.id=? or instr(lower(entry.id),?)>0 or instr(entry.search_text,?)>0 or instr(lower(coalesce(entry.page_remark,'')),?)>0)");
        params.push(term, term, term, term);
      }
      return execute(where, params, input.page ?? 1, input.pageSize ?? 20, input.fieldKeys);
    },
    async category(rootId, page, pageSize, fieldKeys) {
      const rows = await database.prepare(`${categorySql} select entry.* from bench_products entry join matched on matched.id=entry.id order by entry.sort_order desc, entry.created_at asc, entry.id asc limit ? offset ?`)
        .bind(rootId, pageSize, (page - 1) * pageSize).all();
      const count = await database.prepare(`${categorySql} select count(*) as n from matched`).bind(rootId).first();
      return { items: rows.results.map((row) => fieldsFor(row, fieldKeys)), total: count.n, page, pageSize };
    },
    async categoryPlan(rootId) {
      const result = await database.prepare(`explain query plan ${categorySql} select entry.id from bench_products entry join matched on matched.id=entry.id order by entry.sort_order desc, entry.created_at asc, entry.id asc limit 20`)
        .bind(rootId).all();
      return result.results.map((row) => row.detail);
    },
  };
}

async function categoryBranch(db, rootId) {
  const seen = new Set([rootId]);
  let frontier = [rootId];
  for (let depth = 0; depth < 6 && frontier.length; depth += 1) {
    const { results: rows } = await db.prepare(`select id from \"cms_entry_product-cate\" where status='active' and parent_entry_id in (${frontier.map(() => "?").join(",")})`).bind(...frontier).all();
    frontier = [];
    for (const row of rows) if (!seen.has(row.id)) { seen.add(row.id); frontier.push(row.id); }
  }
  return [...seen];
}

function categoryIdsFor(value) {
  return (Array.isArray(value) ? value : value ? [value] : []).map((item) => typeof item === "string" ? item : item?.id).filter((id) => typeof id === "string");
}

function summarizeSweep(value) { return { ms: round(value.ms), sqlCalls: value.queries, maxBindings: value.maxBindings }; }

function compareProductOrder(left, right) {
  return right.sortOrder - left.sortOrder || left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

async function compare(name, entity, typed, meter, iterations) {
  for (let i = 0; i < 3; i += 1) { await entity(); await typed(); }
  const samples = { entity: [], typed: [] };
  for (let i = 0; i < iterations; i += 1) {
    for (const [key, fn] of i % 2 === 0 ? [["entity", entity], ["typed", typed]] : [["typed", typed], ["entity", entity]]) {
      samples[key].push(await meter.measure(fn));
    }
  }
  const summary = (values) => {
    const ordered = values.map((value) => value.ms).sort((a, b) => a - b);
    return {
      medianMs: round(ordered[Math.floor(ordered.length / 2)]),
      p95Ms: round(ordered[Math.ceil(ordered.length * 0.95) - 1]),
      medianSqlCalls: values[Math.floor(values.length / 2)].queries,
      maxBindings: Math.max(...values.map((value) => value.maxBindings)),
    };
  };
  const left = summary(samples.entity);
  const right = summary(samples.typed);
  return { name, entity: left, typed: right, medianSpeedup: round(left.medianMs / right.medianMs) };
}

function round(value) { return Math.round(value * 1000) / 1000; }
