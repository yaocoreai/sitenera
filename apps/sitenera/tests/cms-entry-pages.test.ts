import assert from "node:assert/strict";
import test from "node:test";
import type { PagePayload } from "@platform/theme/payload.ts";
import { mockPage } from "@sitenera/demo/mock";
import { readCmsEntryPages, type CmsEntryQuery } from "../../../packages/platform/theme/entries.ts";

function pages(rows: readonly { id: string }[], pageSize: number, total = rows.length) {
  const calls: number[] = [];
  const read = async (_locals: unknown, query: CmsEntryQuery, _payload: PagePayload) => {
    const page = query.page ?? 1;
    calls.push(page);
    const start = (page - 1) * pageSize;
    return { items: rows.slice(start, start + pageSize), total };
  };
  return { calls, read };
}

test("entry pages stop when the first page already holds the total", async () => {
  const { calls, read } = pages([{ id: "a" }, { id: "b" }], 2);
  const found = await readCmsEntryPages(undefined, { moduleId: "module", pageSize: 2 }, mockPage(), 30, { read });
  assert.deepEqual(found.map((row) => (row as { id: string }).id), ["a", "b"]);
  assert.deepEqual(calls, [1]);
});

test("entry pages continue after a full page and stop on a short page", async () => {
  const { calls, read } = pages([{ id: "a" }, { id: "b" }, { id: "c" }], 2);
  const found = await readCmsEntryPages(undefined, { moduleId: "module", pageSize: 2 }, mockPage(), 30, { read });
  assert.deepEqual(found.map((row) => (row as { id: string }).id), ["a", "b", "c"]);
  assert.deepEqual(calls, [1, 2]);
});

test("entry pages stop on the page that contains the requested row", async () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const { calls, read } = pages(rows, 2);
  const found = await readCmsEntryPages(undefined, { moduleId: "module", pageSize: 2 }, mockPage(), 30, {
    read,
    until: (item) => (item as { id: string }).id === "b",
  });
  assert.deepEqual(found.map((row) => (row as { id: string }).id), ["a", "b"]);
  assert.deepEqual(calls, [1]);
});

test("entry pages do not read past the page limit", async () => {
  const rows = Array.from({ length: 6 }, (_, index) => ({ id: String(index + 1) }));
  const { calls, read } = pages(rows, 2);
  const found = await readCmsEntryPages(undefined, { moduleId: "module", pageSize: 2 }, mockPage(), 2, { read });
  assert.deepEqual(found.map((row) => (row as { id: string }).id), ["1", "2", "3", "4"]);
  assert.deepEqual(calls, [1, 2]);
});
