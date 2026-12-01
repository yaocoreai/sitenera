import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createServer } from "vite";
import { buildCmsQueryFilters, countCmsQueryFilters, createCmsQueryFilterDefaults, createCmsQueryFilterFields } from "@admin/features/cms/form/query-fields.ts";
import { uuidReferenceQueryValue } from "@admin/common/data/filter-query-value";
import { readDataFilterSearch, writeDataFilterSearch } from "@admin/common/data/data-filter-search";
import { commitPublishedAppForm } from "@admin/features/cms/form/published-app-form";
import { cmsApi } from "@admin/api/modules/cms";
import { forgetSiteModules, siteModulesQueryOptions } from "@admin/features/cms/modules/lib/site-modules";
import { refreshAfterThemeSync } from "@admin/features/cms/sync/lib/sync-cache";
import {
  moduleEntryOptionsKey,
  moduleEntryOptionsRefreshFilter,
  moduleEntryTableKey,
  moduleEntryTreeBranchKey,
} from "@admin/features/cms/form/module-entry-selector/module-entry-query-keys.ts";

test("model rows can use the parent-only filter without page filters", () => {
  const schema = {
    module: { id: "models", key: "topics", name: "Topics", type: "model" as const },
    searchable: false,
    summary: { title: [], image: [] },
    columns: [],
    filters: [],
  };
  const fields = createCmsQueryFilterFields(schema, new Map(), { parentModuleKey: "topics" });
  const values = { ...createCmsQueryFilterDefaults(schema, "all"), parentEntryId: { id: "parent" } };
  assert.deepEqual(fields.map(({ name }) => name), ["keyword", "status", "parentEntryId"]);
  assert.deepEqual(buildCmsQueryFilters(schema, values), [{ field: "parentEntryId", operator: "eq", value: "parent" }]);
  assert.equal(countCmsQueryFilters(values, schema), 1);
  assert.ok(!createCmsQueryFilterFields(schema, new Map()).some(({ name }) => name === "parentEntryId"));
});

test("theme sync replaces both module caches and refreshes active entry schema and lists", async (t) => {
  const client = new QueryClient();
  const siteId = "theme-sync-fixture";
  const key = siteModulesQueryOptions(siteId).queryKey;
  const stale = { id: "product", key: "product" };
  const fresh = { ...stale, categoryLists: [{ key: "product-categories", field: "categories" }] };
  let current = stale;
  let finishOld!: (value: { items: (typeof stale)[] }) => void;
  const delayed = new Promise<{ items: (typeof stale)[] }>((resolve) => { finishOld = resolve; });
  const moduleList = t.mock.method(cmsApi.module, "list", async () => ({ items: [current] }) as never);
  const schemaKey = ["cms-module-entry-option-schema", "product"];
  const entryKey = moduleEntryOptionsKey("product");
  const entryRead = t.mock.fn(async () => "new entries");
  const schemaRead = t.mock.fn(async () => "new schema");
  const unsubs: (() => void)[] = [];
  try {
    assert.deepEqual(await client.fetchQuery(siteModulesQueryOptions(siteId)), [stale]);
    forgetSiteModules(siteId);
    moduleList.mock.mockImplementationOnce(async () => delayed as never);
    const old = client.fetchQuery({ ...siteModulesQueryOptions(siteId), staleTime: 0 }).catch(() => undefined);
    unsubs.push(new QueryObserver(client, siteModulesQueryOptions(siteId)).subscribe(() => {}));
    for (const [queryKey, queryFn] of [[schemaKey, schemaRead], [entryKey, entryRead]] as const) {
      client.setQueryData(queryKey, "before sync");
      unsubs.push(new QueryObserver(client, { queryKey, queryFn, staleTime: Infinity }).subscribe(() => {}));
    }
    current = fresh;
    await refreshAfterThemeSync(client, siteId);
    finishOld({ items: [stale] });
    await old;
    assert.deepEqual(client.getQueryData(key), [fresh]);
    assert.deepEqual(await siteModulesQueryOptions(siteId).queryFn(), [fresh]);
    assert.equal(client.getQueryData(schemaKey), "new schema");
    assert.equal(client.getQueryData(entryKey), "new entries");
    assert.equal(moduleList.mock.callCount(), 3);
  } finally {
    unsubs.forEach((unsubscribe) => unsubscribe());
    client.clear();
    forgetSiteModules(siteId);
  }
});

test("category reorder refreshes only pages and filters sharing the changed category list", async () => {
  const cache = new QueryClient();
  const moduleId = "product";
  const recover = { listKey: "product-categories", categoryEntryId: "recover" };
  const scopedKey = moduleEntryTableKey(moduleId, recover);
  const queries = [
    ["recover", [...scopedKey, 1]],
    ["recover-page-2", [...scopedKey, 2]],
    ["recover-with-keyword", [...scopedKey, "keyword"]],
    ["shipping", moduleEntryTableKey(moduleId, { ...recover, categoryEntryId: "shipping" })],
    ["different-list", moduleEntryTableKey(moduleId, { ...recover, listKey: "other-categories" })],
    ["unfiltered", moduleEntryTableKey(moduleId)],
    ["tree-root", moduleEntryTreeBranchKey(moduleId, null)],
    ["another-module", moduleEntryTableKey("article", recover)],
  ] as const;
  const refetched: string[] = [];
  const stop = queries.map(([name, queryKey]) => {
    cache.setQueryData(queryKey, name);
    return new QueryObserver(cache, {
      queryKey,
      staleTime: Infinity,
      queryFn: async () => {
        refetched.push(name);
        return name;
      },
    }).subscribe(() => {});
  });
  try {
    await cache.invalidateQueries({ queryKey: scopedKey });
    assert.deepEqual(refetched.sort(), ["recover", "recover-page-2", "recover-with-keyword"]);
  } finally {
    stop.forEach((unsubscribe) => unsubscribe());
    cache.clear();
  }
});

test("entry filter URLs round trip active filters and ignore unavailable or malformed values", () => {
  const defaults = {
    ...createCmsQueryFilterDefaults(undefined, "all"),
    "field:categories": null,
    "field:price": ["", ""],
  };
  const fields = [
    { name: "keyword", type: "input" },
    { name: "status", type: "select", options: [{ value: "all" }, { value: "active" }, { value: "inactive" }] },
    { name: "field:categories", type: "cms-module", queryValue: uuidReferenceQueryValue("module.product-cate") },
    { name: "field:price", type: "number-range" },
  ];
  const category = { id: "fa78b92c-7d8d-4c17-abc5-4c05102fc986", reference: "module.product-cate" };
  const values = { ...defaults, keyword: "\u7eb8 \u6807\u7b7e", "field:categories": { ...category, label: "Demo" }, "field:price": [0, 12] };
  const search = writeDataFilterSearch(values, defaults, fields);
  assert.ok(search);
  assert.equal(new URLSearchParams({ filters: search }).get("filters"), search);
  assert.deepEqual(readDataFilterSearch(search, defaults, fields), { ...values, "field:categories": category });
  assert.equal(writeDataFilterSearch(defaults, defaults, fields), undefined);
  assert.deepEqual(readDataFilterSearch("{", defaults, fields), defaults);
  assert.deepEqual(readDataFilterSearch('{"keyword":[],"status":"unknown","field:removed":true}', defaults, fields), defaults);
  const stale = JSON.stringify({
    keyword: "Recover",
    pagePath: "/old-page",
    parentEntryId: category,
    "field:categories": { ...category, id: "invalid-id" },
  });
  assert.deepEqual(readDataFilterSearch(stale, defaults, fields), { ...defaults, keyword: "Recover" });
  for (const invalid of [{ ...category, reference: "module.article-cate" }, "invalid-id"]) {
    assert.deepEqual(readDataFilterSearch(JSON.stringify({ "field:categories": invalid }), defaults, fields), defaults);
  }
});

test("entry URL values must match the current select options and text controls", () => {
  const defaults = { "field:visible": "all", "field:label": "", "field:rank": "all" };
  const fields = [
    { name: "field:visible", type: "select", options: [{ value: "all" }, { value: "true" }, { value: "false" }] },
    { name: "field:label", type: "input" },
    { name: "field:rank", type: "select", options: [{ value: "all" }, { value: "2" }], props: { valueType: "number" } },
  ];
  const restore = (values: unknown) => readDataFilterSearch(JSON.stringify(values), defaults, fields);
  assert.deepEqual(restore({ "field:visible": "stale", "field:label": [0], "field:rank": 3 }), defaults);
  assert.deepEqual(restore({ "field:visible": false, "field:label": "Paper", "field:rank": 2 }), {
    "field:visible": "false", "field:label": "Paper", "field:rank": 2,
  });
});

test("registered survey controls preserve the list query and reject invalid URL references", async (t) => {
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  const server = await createServer({
    configFile: false,
    root,
    appType: "custom",
    server: { middlewareMode: true, ws: false },
    resolve: { alias: { "@admin": root } },
  });
  t.after(() => server.close());
  const { surveyQueryFields } = await server.ssrLoadModule("/features/survey/query-fields.ts") as typeof import("../src/features/survey/query-fields");
  commitPublishedAppForm({
    names: new Set(["survey", "surveys"]),
    mappers: {},
    queryFields: new Map(Object.entries(surveyQueryFields)),
    columnResourceLabels: new Map(),
    fieldTypes: new Map(),
  });
  const schema = {
    module: { id: "models", key: "topics", name: "Topics", type: "model" as const },
    searchable: true,
    summary: { title: [], image: [] },
    columns: [],
    fields: [],
    filters: [
      { key: "survey", label: "Survey", type: "survey", order: 0, control: "reference", operators: ["eq"] },
      { key: "surveys", label: "Surveys", type: "surveys", order: 1, control: "reference", operators: ["contains"] },
    ],
  };
  const defaults = createCmsQueryFilterDefaults(schema, "all");
  const fields = createCmsQueryFilterFields(schema, new Map());
  const id = "fa78b92c-7d8d-4c17-abc5-4c05102fc986";
  const reference = { id, reference: "survey" };
  const values = { ...defaults, "field:survey": reference, "field:surveys": reference };
  const search = writeDataFilterSearch(values, defaults, fields);
  const restored = readDataFilterSearch(search, defaults, fields);
  assert.deepEqual(restored, values);
  assert.deepEqual(buildCmsQueryFilters(schema, restored), [
    { field: "survey", operator: "eq", value: { id } },
    { field: "surveys", operator: "contains", value: { id } },
  ]);
  assert.deepEqual(buildCmsQueryFilters(schema, restored), buildCmsQueryFilters(schema, values));
  assert.equal(writeDataFilterSearch({ ...defaults, "field:survey": null }, defaults, fields), undefined);
  assert.deepEqual(readDataFilterSearch(JSON.stringify({
    keyword: "Keep",
    "field:survey": { id, reference: "asset.file" },
    "field:surveys": { id: "invalid", reference: "survey" },
  }), defaults, fields), { ...defaults, keyword: "Keep" });
});

test("scoped reordering refetches its branch and flat lists without refetching sibling branches", async () => {
  const cache = new QueryClient();
  const moduleId = "categories";
  const branches = [
    ["roots", [...moduleEntryTreeBranchKey(moduleId, null), "all", "asc", 1]],
    ["labels", [...moduleEntryTreeBranchKey(moduleId, "labels"), "all", "asc", 1]],
    ["labels-page-2", [...moduleEntryTreeBranchKey(moduleId, "labels"), "all", "asc", 2]],
    ["widgets", [...moduleEntryTreeBranchKey(moduleId, "widgets"), "all", "asc", 1]],
    ["filtered", [...moduleEntryOptionsKey(moduleId), "table", "tree"]],
    ["ancestor-paths", [...moduleEntryOptionsKey(moduleId), "ancestor-paths", ["labels"]]],
    ["other-module", [...moduleEntryTreeBranchKey("other", null), "all", "asc", 1]],
  ] as const;
  const requests: string[] = [];
  const unsubscribe = branches.map(([name, queryKey]) => {
    cache.setQueryData(queryKey, name);
    return new QueryObserver(cache, {
      queryKey,
      staleTime: Infinity,
      queryFn: async () => {
        requests.push(name);
        return name;
      },
    }).subscribe(() => {});
  });
  try {
    await cache.invalidateQueries(moduleEntryOptionsRefreshFilter(moduleId, "labels"));
    assert.deepEqual(requests.splice(0).sort(), ["filtered", "labels", "labels-page-2"]);
    await cache.invalidateQueries(moduleEntryOptionsRefreshFilter(moduleId, null));
    assert.deepEqual(requests.splice(0).sort(), ["filtered", "roots"]);
    await cache.invalidateQueries(moduleEntryOptionsRefreshFilter(moduleId));
    assert.deepEqual(requests.sort(), ["ancestor-paths", "filtered", "labels", "labels-page-2", "roots", "widgets"]);
  } finally {
    unsubscribe.forEach((stop) => stop());
    cache.clear();
  }
});
