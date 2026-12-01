import assert from "node:assert/strict";
import test from "node:test";
import type { PagePayload } from "@platform/theme/payload.ts";
import { mockPage } from "@sitenera/demo/mock";
import { readCmsEntryAncestors, type CmsEntryQuery } from "../../../packages/platform/theme/entries.ts";

type Row = { id: string; parentEntryId: string; title: string };

function chain(rows: readonly Row[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const calls: string[] = [];
  const read = async (_locals: unknown, query: CmsEntryQuery, _payload: PagePayload) => {
    const id = query.filters?.[0]?.value;
    assert.equal(query.filters?.[0]?.field, "id");
    assert.equal(query.filters?.[0]?.operator, "eq");
    assert.equal(query.page, 1);
    assert.equal(query.pageSize, 1);
    assert.equal(typeof id, "string");
    calls.push(String(id));
    const row = byId.get(String(id));
    return { items: row ? [row] : [], total: row ? 1 : 0 };
  };
  return { calls, read };
}

test("ancestor reads stop after eight titled parents", async () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({
    id: String(index + 1),
    parentEntryId: index === 9 ? "" : String(index + 2),
    title: String(index + 1),
  }));
  const { calls, read } = chain(rows);
  const found = await readCmsEntryAncestors(undefined, { moduleId: "module" }, mockPage(), "1", {
    maxIncluded: 8,
    include: (row) => Boolean((row as Row).title),
    read,
  });
  assert.deepEqual(found.map((row) => (row as Row).id), ["1", "2", "3", "4", "5", "6", "7", "8"]);
  assert.deepEqual(calls, ["1", "2", "3", "4", "5", "6", "7", "8"]);
});

test("ancestor reads skip a blank title and keep walking", async () => {
  const { calls, read } = chain([
    { id: "a", parentEntryId: "b", title: "A" },
    { id: "b", parentEntryId: "c", title: "" },
    { id: "c", parentEntryId: "", title: "C" },
  ]);
  const found = await readCmsEntryAncestors(undefined, { moduleId: "module" }, mockPage(), "a", {
    maxIncluded: 8,
    include: (row) => Boolean((row as Row).title),
    read,
  });
  assert.deepEqual(found.map((row) => (row as Row).id), ["a", "c"]);
  assert.deepEqual(calls, ["a", "b", "c"]);
});

test("ancestor reads stop when a parent id repeats", async () => {
  const { calls, read } = chain([
    { id: "a", parentEntryId: "b", title: "A" },
    { id: "b", parentEntryId: "a", title: "B" },
  ]);
  const found = await readCmsEntryAncestors(undefined, { moduleId: "module" }, mockPage(), "a", {
    maxIncluded: 8,
    read,
  });
  assert.deepEqual(found.map((row) => (row as Row).id), ["a", "b"]);
  assert.deepEqual(calls, ["a", "b"]);
});

test("ancestor reads stop when the parent row is missing", async () => {
  const { calls, read } = chain([]);
  const found = await readCmsEntryAncestors(undefined, { moduleId: "module" }, mockPage(), "missing", {
    maxIncluded: 8,
    read,
  });
  assert.deepEqual(found, []);
  assert.deepEqual(calls, ["missing"]);
});
