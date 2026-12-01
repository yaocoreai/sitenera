import assert from "node:assert/strict";
import test from "node:test";
import { cmsEntryQueryBody } from "../../../packages/platform/theme/entries.ts";

test("cms entry query body keeps only public query fields", () => {
  assert.deepEqual(cmsEntryQueryBody({
    moduleId: "11111111-1111-4111-8111-111111111111",
    locale: "en",
    keyword: "widget",
    filters: [{ field: "id", operator: "eq", value: "22222222-2222-4222-8222-222222222222" }],
    sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" },
    page: 2,
    pageSize: 100,
    requireActive: true,
    fieldKeys: [],
    referenceScope: "assets",
    includeTotal: false,
    categoryBranch: { rootEntryId: "33333333-3333-4333-8333-333333333333", referenceFieldKey: "categories" },
  }), {
    moduleId: "11111111-1111-4111-8111-111111111111",
    locale: "en",
    keyword: "widget",
    filters: [{ field: "id", operator: "eq", value: "22222222-2222-4222-8222-222222222222" }],
    sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" },
    page: 2,
    pageSize: 100,
    requireActive: true,
    fieldKeys: [],
    referenceScope: "assets",
    includeTotal: false,
    categoryBranch: { rootEntryId: "33333333-3333-4333-8333-333333333333", referenceFieldKey: "categories" },
  });
});

test("cms entry query body omits empty optional fields and uses the query defaults", () => {
  assert.deepEqual(cmsEntryQueryBody({
    moduleId: "11111111-1111-4111-8111-111111111111",
    locale: "",
    keyword: "",
    filters: [],
  }), {
    moduleId: "11111111-1111-4111-8111-111111111111",
    page: 1,
    pageSize: 20,
  });
});
