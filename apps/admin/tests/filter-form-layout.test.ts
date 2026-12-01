import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Location, NavigateFunction } from "react-router";
import { z } from "zod";

import { queueDataFilterSearch } from "../src/common/data/data-filter-navigation.ts";
import { readDataFilterSearch, restoreLocalFilterValues, writeDataFilterSearch } from "../src/common/data/data-filter-search.ts";
import { validateDataFilterValues } from "../src/common/data/data-filter-validation.ts";
import { fitFormFieldLayout } from "../src/common/form/form-control-utils.ts";
import type { FormQueryValueCodec } from "../src/common/form/types.ts";

const columns = { base: 1, md: 2, xl: 4 } as const;

it("round trips configured filter paths while preserving other defaults", () => {
  const defaults = { range: { min: null as number | null, max: 50 }, tags: [] as string[], hidden: "" };
  const fields = [{ name: "range.min" }, { name: "tags" }];
  const values = { range: { min: 0, max: 99 }, tags: ["\u7eb8 \u6807\u7b7e"], hidden: "excluded" };
  const search = writeDataFilterSearch(values, defaults, fields);
  assert.equal(search, '{"range.min":0,"tags":["\u7eb8 \u6807\u7b7e"]}');
  assert.deepEqual(readDataFilterSearch(search, defaults, fields), {
    ...defaults,
    range: { min: 0, max: 50 },
    tags: values.tags,
  });
  assert.equal(writeDataFilterSearch(defaults, defaults, fields), undefined);
  assert.equal(readDataFilterSearch('{"range.max":99,"tags":{"__proto__":{}}}', defaults, fields), defaults);
});

it("persists registered fields without defaults and restores them into a partial form", () => {
  type Filters = { optional?: { term?: string }; unrelated?: string };
  const defaults: Filters = {};
  const fields = [{ name: "optional.term" }];
  const search = writeDataFilterSearch<Filters>(
    { optional: { term: "paper" }, unrelated: "ignored" }, defaults, fields,
  );
  assert.equal(search, '{"optional.term":"paper"}');
  assert.deepEqual(readDataFilterSearch(search, defaults, fields), { optional: { term: "paper" } });
  assert.deepEqual(readDataFilterSearch(undefined, defaults, fields), {});
});

it("uses an explicit codec to restore custom form values and omits excluded fields", () => {
  const dateCodec: FormQueryValueCodec = {
    encode: (value) => value instanceof Date ? value.toISOString() : undefined,
    decode: (value) => {
      if (typeof value !== "string") return undefined;
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) throw new TypeError("Invalid date");
      return date;
    },
  };
  const date = new Date("2026-11-19T00:00:00.000Z");
  const defaults = { date: null as Date | null, keyword: "", localOnly: "", plainDate: null as Date | null };
  const fields = [
    { name: "date", queryValue: dateCodec },
    { name: "keyword", type: "input" },
    { name: "localOnly", queryValue: false as const },
    { name: "plainDate" },
  ];
  const search = writeDataFilterSearch({ ...defaults, date, keyword: "Paper", localOnly: "draft", plainDate: date }, defaults, fields);
  assert.deepEqual(readDataFilterSearch(search, defaults, fields), { ...defaults, date, keyword: "Paper" });
  assert.deepEqual(readDataFilterSearch('{"date":"invalid","keyword":"Keep","localOnly":"ignored"}', defaults, fields), {
    ...defaults, keyword: "Keep",
  });
});

it("ignores invalid calendar values while preserving valid one-sided ranges and other fields", () => {
  const defaults = { range: ["", ""], day: "", time: "", timestamp: "", keyword: "" };
  const fields = [
    { name: "range", type: "date-range-picker" },
    { name: "day", type: "date-picker" },
    { name: "time", type: "time-picker" },
    { name: "timestamp", type: "datetime-picker" },
    { name: "keyword", type: "input" },
  ];
  assert.deepEqual(readDataFilterSearch(JSON.stringify({
    range: ["invalid-date", "2026-11-19"],
    day: "2026-02-29",
    time: "24:00",
    timestamp: "2026-11-19T12:00:00Z",
    keyword: "Keep",
  }), defaults, fields), { ...defaults, timestamp: "2026-11-19T12:00:00Z", keyword: "Keep" });
  const valid = { ...defaults, range: ["", "2028-02-29"], time: "23:59:59" };
  assert.deepEqual(readDataFilterSearch(writeDataFilterSearch(valid, defaults, fields), defaults, fields), valid);
});

it("keeps applied local-only fields when restoring URL filters", () => {
  const fields = [{ name: "keyword", type: "input" }, { name: "local.value", queryValue: false as const }];
  const defaults = { keyword: "", local: { value: "" } };
  const current = { keyword: "Before", local: { value: "Local" } };
  const restored = readDataFilterSearch('{"keyword":"After","local.value":"Ignored"}', defaults, fields);
  assert.deepEqual(restoreLocalFilterValues(restored, current, fields), { keyword: "After", local: { value: "Local" } });
  assert.deepEqual(restored, { ...defaults, keyword: "After" });
});

it("keeps nested local fields out of a persisted parent object and ignores them in old links", () => {
  const defaults = { scope: { keyword: "", local: "default", secret: "" } };
  const values = { scope: { keyword: "Paper", local: "Local", secret: "Sample" } };
  const fields = [
    { name: "scope", type: "object", props: { fields: [{ name: "local", queryValue: false }] } },
    { name: "scope.secret", type: "password" },
  ];
  assert.equal(writeDataFilterSearch(values, defaults, fields), '{"scope":{"keyword":"Paper"}}');
  assert.equal(writeDataFilterSearch({ scope: { ...values.scope, keyword: "" } }, defaults, fields), undefined);
  const oldLink = '{"scope":{"keyword":"Paper","local":"old","secret":"old"},"scope.secret":"older"}';
  const restored = readDataFilterSearch(oldLink, defaults, fields);
  assert.deepEqual(restored, { scope: { ...defaults.scope, keyword: "Paper" } });
  assert.deepEqual(restoreLocalFilterValues(restored, values, fields), values);
  assert.deepEqual(readDataFilterSearch('{"scope":{"local":"old"}}', defaults, fields), defaults);
});

it("keeps both password controls and password-mode inputs local", () => {
  const defaults = { keyword: "", masked: "", password: "" };
  const passthrough = {
    encode: (value: unknown) => typeof value === "string" ? value : undefined,
    decode: (value: unknown) => value,
  };
  const fields = [
    { name: "keyword", type: "input" },
    { name: "masked", type: "input", props: { inputType: "Password" } },
    { name: "password", type: "password", queryValue: passthrough },
  ];
  const values = { keyword: "Paper", masked: "sample", password: "sample" };
  assert.equal(writeDataFilterSearch(values, defaults, fields), '{"keyword":"Paper"}');
  const restored = readDataFilterSearch(JSON.stringify(values), defaults, fields);
  assert.deepEqual(restored, { ...defaults, keyword: "Paper" });
  assert.deepEqual(restoreLocalFilterValues(restored, values, fields), values);
});

it("waits for available select options before restoring a saved selection", () => {
  const defaults = { status: "", keyword: "" };
  const fields = [{ name: "status", type: "select", options: [] }, { name: "keyword", type: "input" }];
  const search = '{"status":"pending","keyword":"Paper"}';
  assert.deepEqual(readDataFilterSearch(search, defaults, fields), { ...defaults, keyword: "Paper" });
  assert.deepEqual(readDataFilterSearch(search, defaults, [
    { name: "status", type: "select", options: [{ value: "pending" }] }, fields[1]!,
  ]), { status: "pending", keyword: "Paper" });
});

it("applies parent opt-outs to separately declared children and repeated field shapes", () => {
  const defaults = { scope: { keyword: "" }, rows: [{ label: "", note: "" }], keyword: "" };
  const fields = [
    { name: "scope", queryValue: false as const },
    { name: "scope.keyword", type: "input" },
    { name: "rows", type: "array", props: { fields: [{ name: "note", queryValue: false }] } },
    { name: "keyword", type: "input" },
  ];
  const values = { scope: { keyword: "Local" }, rows: [{ label: "Row", note: "Sample" }], keyword: "Keep" };
  assert.equal(writeDataFilterSearch(values, defaults, fields), '{"keyword":"Keep"}');
  assert.deepEqual(readDataFilterSearch('{"scope.keyword":"old","rows":[{"note":"old"}],"keyword":"Keep"}', defaults, fields),
    { ...defaults, keyword: "Keep" });
});

it("merges synchronous updates from independent lists into one history entry", async () => {
  const location: Location = {
    pathname: "/data",
    search: "?first=old&second=remove&keep=1",
    hash: "#results",
    state: { source: "test" },
    key: "test",
  };
  const calls: unknown[] = [];
  const navigate: NavigateFunction = (to, options?) => { calls.push([to, options]); };
  queueDataFilterSearch(location, navigate, "first", "new");
  queueDataFilterSearch(location, navigate, "second", undefined);
  await Promise.resolve();
  assert.deepEqual(calls, [[
    { search: "first=new&keep=1", hash: "#results" },
    { state: location.state, preventScrollReset: true },
  ]]);
});

it("keeps prior filter writes if the router has not published its next location yet", async () => {
  const location: Location = { pathname: "/data", search: "?keep=1", hash: "", state: null, key: "first" };
  const calls: unknown[] = [];
  const navigate: NavigateFunction = (to) => { calls.push(to); };
  queueDataFilterSearch(location, navigate, "first", "new");
  await Promise.resolve();
  queueDataFilterSearch(location, navigate, "second", "new");
  await Promise.resolve();
  assert.deepEqual(calls, [
    { search: "keep=1&first=new", hash: "" },
    { search: "keep=1&first=new&second=new", hash: "" },
  ]);
  queueDataFilterSearch({ ...location, key: "next" }, navigate, "third", "fresh");
  await Promise.resolve();
  assert.deepEqual(calls.at(-1), { search: "keep=1&third=fresh", hash: "" });
});

it("retains independently valid filters when nested or asynchronous form validation rejects a field", async () => {
  const defaults = { path: { from: "" }, host: "", keyword: "" };
  const schema = z.object({
    path: z.object({ from: z.string().max(686) }),
    host: z.string().refine(async (value) => value !== "removed.example.test"),
    keyword: z.string().trim(),
  });
  const fields = [{ name: "path.from" }, { name: "host" }, { name: "keyword" }];
  const restored = { path: { from: "/" + "a".repeat(686) }, host: "example.test", keyword: " Keep " };
  assert.deepEqual(await validateDataFilterValues(schema, restored, defaults, fields), {
    ...defaults, host: "example.test", keyword: "Keep",
  });
  assert.deepEqual(await validateDataFilterValues(schema, { ...restored, host: "removed.example.test" }, defaults, fields), {
    ...defaults, keyword: "Keep",
  });
});

describe("fitFormFieldLayout", () => {
  it("gives one field a single column", () => {
    const layout = fitFormFieldLayout({ columns }, 1);
    assert.equal(layout.columns.base, 1);
    assert.equal(layout.columns.md, 1);
    assert.equal(layout.columns.xl, 1);
  });

  it("uses two columns for two fields once the layout allows two or more", () => {
    const layout = fitFormFieldLayout({ columns }, 2);
    assert.equal(layout.columns.base, 1);
    assert.equal(layout.columns.sm, 1);
    assert.equal(layout.columns.md, 2);
    assert.equal(layout.columns.lg, 2);
    assert.equal(layout.columns.xl, 2);
    assert.equal(layout.columns["2xl"], 2);
  });

  it("uses three columns for three fields at the four-column breakpoint", () => {
    const layout = fitFormFieldLayout({ columns }, 3);
    assert.equal(layout.columns.md, 2);
    assert.equal(layout.columns.lg, 2);
    assert.equal(layout.columns.xl, 3);
    assert.equal(layout.columns["2xl"], 3);
  });

  it("keeps the configured column count when fields wrap onto another row", () => {
    assert.equal(fitFormFieldLayout({ columns: 4 }, 5).columns.base, 4);
    assert.equal(fitFormFieldLayout({ columns: 4 }, 6).columns.base, 4);
    assert.equal(fitFormFieldLayout({ columns: 4 }, 7).columns.base, 4);
    assert.equal(fitFormFieldLayout({ columns: { base: 1, md: 3 } }, 5).columns.md, 3);
    assert.equal(fitFormFieldLayout({ columns: { base: 1, md: 3 } }, 5).columns.base, 1);
  });

  it("leaves the configured columns in place when there are no fields", () => {
    const layout = fitFormFieldLayout({ columns: 4 }, 0);
    assert.equal(layout.columns.base, 4);
    assert.equal(layout.columns.xl, 4);
  });
});
