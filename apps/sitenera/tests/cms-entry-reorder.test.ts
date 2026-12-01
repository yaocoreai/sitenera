import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { createCmsSiteService } from "@service/features/cms/site/service.ts";
import { createCmsModuleService } from "@service/features/cms/module/service.ts";
import { createCmsEntryService } from "@service/features/cms/entry/service.ts";
import { reorderModuleEntries } from "@service/features/cms/entry/reorder.ts";
import { installEntityFixture } from "./cms-entity-fixture.ts";

const entries = [
  { id: "a", sortOrder: 0, revision: 1 },
  { id: "b", sortOrder: 1, revision: 1 },
  { id: "c", sortOrder: 2, revision: 1 },
];

test("ascending drag inserts the row among its new neighbors", () => {
  const placed = reorderModuleEntries(
    [
      { id: "a", sortOrder: 0 },
      { id: "b", sortOrder: 1 },
      { id: "c", sortOrder: 2 },
      { id: "d", sortOrder: 3 },
      { id: "e", sortOrder: 4 },
    ],
    [{ id: "d" }, { id: "c" }],
    "asc",
    "d",
  );
  assert.deepEqual(
    placed?.entries.map((entry) => [entry.id, entry.sortOrder]),
    [
      ["a", 0],
      ["b", 1],
      ["d", 3],
      ["c", 4],
      ["e", 4],
    ],
  );
  assert.equal(placed?.anchor, 2);
});

test("an unchanged page does not rewrite sort order", () => {
  const ascending = reorderModuleEntries(entries, [{ id: "a" }, { id: "b" }, { id: "c" }], "asc", "b");
  assert.equal(ascending?.unchanged, true);
  assert.equal(ascending?.anchor, 1);
  assert.deepEqual(ascending?.entries.map((entry) => entry.sortOrder), [0, 1, 2]);
  const descending = reorderModuleEntries(entries, [{ id: "c" }, { id: "b" }, { id: "a" }], "desc", "b");
  assert.equal(descending?.unchanged, true);
  assert.equal(descending?.anchor, 1);
});

test("a drop that already matches descending order keeps the current position", () => {
  const placed = reorderModuleEntries(
    [
      { id: "newer", sortOrder: 147 },
      { id: "older", sortOrder: 148 },
    ],
    [{ id: "older" }, { id: "newer" }],
    "desc",
    "older",
  );
  assert.equal(placed?.unchanged, true);
  assert.equal(placed?.anchor, 0);
  assert.deepEqual(placed?.entries.map((entry) => [entry.id, entry.sortOrder]), [
    ["older", 148],
    ["newer", 147],
  ]);
});

test("descending drag keeps the moved row above the row now below it", () => {
  const placed = reorderModuleEntries(entries, [{ id: "c" }, { id: "a" }, { id: "b" }], "desc", "a");
  assert.deepEqual(
    placed?.entries.map((entry) => [entry.id, entry.sortOrder]),
    [
      ["c", 2],
      ["a", 1],
      ["b", 1],
    ],
  );
  assert.equal(placed?.anchor, 1);
  assert.ok(placed?.entries.every((entry) => Number.isInteger(entry.sortOrder) && entry.sortOrder >= 0));
});

test("dragging on a created-time page only moves that row beside its new neighbor", () => {
  const placed = reorderModuleEntries(
    [
      { id: "p0", sortOrder: 100 },
      { id: "p1", sortOrder: 90 },
      { id: "p2", sortOrder: 80 },
      { id: "p3", sortOrder: 70 },
    ],
    [{ id: "p2" }, { id: "p0" }, { id: "p3" }],
    "desc",
    "p2",
  );
  assert.deepEqual(
    placed?.entries.map((entry) => [entry.id, entry.sortOrder]),
    [
      ["p2", 101],
      ["p0", 100],
      ["p1", 90],
      ["p3", 70],
    ],
  );
  assert.equal(placed?.anchor, 0);
});

test("descending drops preserve unrelated ties and avoid writing no-ops", () => {
  const rows = [
    { id: "a", sortOrder: 20 },
    { id: "b", sortOrder: 10 },
    { id: "c", sortOrder: 1 },
    { id: "d", sortOrder: 1 },
  ];
  assert.equal(reorderModuleEntries(rows, [{ id: "a" }, { id: "b" }], "desc", "a")?.unchanged, true);
  const dropped = reorderModuleEntries(rows, [{ id: "b" }, { id: "a" }], "desc", "b");
  assert.deepEqual(dropped?.entries, [{ id: "b", sortOrder: 21 }, rows[0], rows[2], rows[3]]);
});

test("reorder stores the neighbor placement in one module write", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-entry-reorder-"));
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "notes", name: "Notes", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key, entryProperties: [{ key: "title", type: "text" }] });
    const service = createCmsEntryService(database);
    const ids: string[] = [];
    for (const [sortOrder, id] of ["1", "2", "4", "5", "3"].entries()) {
      const requestId = `00000000-0000-4000-8000-00000000000${id}`;
      ids.push((await service.create(module.id, { sortOrder, requestId })).id);
    }
    const [a, b, c, d, e] = ids as [string, string, string, string, string];
    const order = { moduleId: module.id, entryId: d, direction: "asc" as const, afterEntryId: c };
    const competing = createCmsEntryService({
      ...database,
      async batch(statements) {
        await database.prepare("update cms_entry_notes set revision=revision+1 where id=?").bind(e).run();
        return database.batch(statements);
      },
    });
    await assert.rejects(() => competing.reorder(order), /entry revision conflict/);
    assert.equal((await service.get(c))?.sortOrder, 2);
    assert.equal((await service.get(e))?.sortOrder, 4);
    assert.equal((await service.get(e))?.revision, 2);
    const moved = await service.reorder(order);
    assert.equal(moved.saved, true);
    assert.equal(moved.anchor, 2);
    assert.deepEqual(moved.changedIds, [c, e]);
    const stored = await database.prepare("select id, sort_order, revision from cms_entry_notes order by sort_order, id").all<{ id: string; sort_order: number; revision: number }>();
    assert.deepEqual(stored.results.map((row) => [row.id, row.sort_order, row.revision]), [
      [a, 0, 1],
      [b, 1, 1],
      [d, 3, 1],
      [c, 4, 2],
      [e, 5, 3],
    ]);
    const same = await service.reorder({ moduleId: module.id, entryId: b, direction: "asc", beforeEntryId: a, afterEntryId: d });
    assert.equal(same.saved, false);
    assert.equal(same.located, true);
    const after = await database.prepare("select id, revision from cms_entry_notes where id=?").bind(b).first<{ revision: number }>();
    assert.equal(after?.revision, 1);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("list order uses newest creation for ties and keeps saved placement across reads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-entry-list-order-"));
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "notes", name: "Notes", type: "model" });
    await installEntityFixture(database, module.id, { key: module.key, entryProperties: [{ key: "title", type: "text" }] });
    const entries = createCmsEntryService(database);
    const [oldest, middle, latest] = await Promise.all(
      ["2024-01-01", "2024-01-02", "2024-01-03"].map(async (date, index) => {
        const { id } = await entries.create(module.id, { requestId: `00000000-0000-4000-8000-00000000000${index + 1}` });
        await database.prepare("update cms_entry_notes set created_at=? where id=?").bind(date, id).run();
        return id;
      }),
    );
    const list = async (sort: Record<string, string> = { field: "sortOrder", direction: "desc", createdAtDirection: "desc" }) =>
      (await createCmsEntryService(database).query(module.id, { sort })).items.map((row) => row.id);

    assert.deepEqual(await list(), [latest, middle, oldest]);
    assert.equal((await entries.reorder({
      moduleId: module.id, entryId: oldest, direction: "desc", createdAtDirection: "desc",
      beforeEntryId: latest, afterEntryId: middle,
    })).saved, true);
    assert.deepEqual(await list(), [latest, oldest, middle]);
    const themeList = await entries.query(module.id, { list: "module", requireActive: true });
    assert.deepEqual(themeList.items.map((row) => row.id), [latest, oldest, middle]);
    const newest = await entries.create(module.id, { placement: "first", requestId: "00000000-0000-4000-8000-000000000004" });
    assert.deepEqual(await list(), [newest.id, latest, oldest, middle]);
    await assert.rejects(() => entries.reorder({
      moduleId: module.id, entryId: middle, direction: "desc", createdAtDirection: "desc",
      beforeEntryId: newest.id, afterEntryId: oldest,
    }), /entry order changed/);
    assert.deepEqual(await list(), [newest.id, latest, oldest, middle]);
    const creationOrder = { field: "createdAt", direction: "desc", sortOrderDirection: "desc" };
    assert.deepEqual(await list(creationOrder), [newest.id, latest, middle, oldest]);

    await database.prepare("update cms_entry_notes set created_at=? where id=?").bind("2024-01-03", newest.id).run();
    assert.deepEqual(await list(creationOrder), [newest.id, latest, middle, oldest]);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a public list keeps both drop neighbors when creation tie breaks differ", () => {
  const rows = [
    { id: "e", sortOrder: 0, createdAt: "2024-01-05" },
    { id: "d", sortOrder: 0, createdAt: "2024-01-04" },
    { id: "c", sortOrder: 0, createdAt: "2024-01-03" },
    { id: "b", sortOrder: 0, createdAt: "2024-01-02" },
    { id: "a", sortOrder: 0, createdAt: "2024-01-01" },
  ];
  const drop = [{ id: "d" }, { id: "a" }, { id: "c" }];
  const saved = reorderModuleEntries(rows, drop, "desc", "a", "desc", true);
  assert.ok(saved);
  const publicOrder = [...saved.entries].sort((left, right) =>
    right.sortOrder - left.sortOrder || left.createdAt.localeCompare(right.createdAt),
  );
  assert.deepEqual(publicOrder.map((row) => row.id), ["e", "d", "a", "c", "b"]);
});

test("tree reorder persists among siblings and rejects a target from another branch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sitenera-tree-reorder-"));
  const database = createSqliteDatabase(join(directory, "cms.sqlite"), await loadSqliteConstructor());
  try {
    database.execute(renderSqlSchema(applicationDatabaseSchema));
    const site = await createCmsSiteService(database).create({ defaultLocale: "en", supportedLocales: ["en"], defaultCurrency: "usd" });
    const module = await createCmsModuleService(database).create(site.id, { key: "topics", name: "Topics", type: "model", parentKey: "topics" });
    await installEntityFixture(database, module.id, { key: module.key });
    const service = createCmsEntryService(database);
    const firstRoot = await service.create(module.id, { sortOrder: 2 });
    const secondRoot = await service.create(module.id, { sortOrder: 1 });
    const first = await service.create(module.id, { parentEntryId: firstRoot.id, sortOrder: 2 });
    const second = await service.create(module.id, { parentEntryId: firstRoot.id, sortOrder: 1 });
    const last = await service.create(module.id, { parentEntryId: firstRoot.id, sortOrder: 0 });
    const other = await service.create(module.id, { parentEntryId: secondRoot.id, sortOrder: 1 });
    const order = { moduleId: module.id, entryId: second.id, direction: "desc" as const, parentEntryId: firstRoot.id, afterEntryId: first.id };
    await assert.rejects(() => service.reorder({ ...order, afterEntryId: other.id }), /same parent/);
    const stale = { ...order, beforeEntryId: last.id, createdAtDirection: "asc" as const };
    await assert.rejects(() => service.reorder(stale), /entry order changed/);
    assert.deepEqual(await service.get(second.id), second);
    assert.equal((await service.reorder({ ...stale, beforeEntryId: first.id, afterEntryId: last.id })).saved, false);
    const competing = createCmsEntryService({
      ...database,
      async batch(statements) {
        await database.prepare("update cms_modules set entry_epoch=entry_epoch+1 where id=?").bind(module.id).run();
        return database.batch(statements);
      },
    });
    await assert.rejects(() => competing.reorder(order), /entry order changed/);
    assert.deepEqual(await service.get(second.id), second);
    assert.equal((await service.reorder(order)).saved, true);
    const children = await service.query(module.id, {
      filters: [{ field: "parentEntryId", operator: "eq", value: firstRoot.id }],
      sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" },
    });
    assert.deepEqual(children.items.map(item => item.id), [second.id, first.id, last.id]);
    assert.equal(children.total, 3);
    assert.equal(children.hasMore, undefined);
    const statements: string[] = [];
    const paged = createCmsEntryService({
      ...database,
      prepare(sql) {
        statements.push(sql);
        return database.prepare(sql);
      },
    });
    const branch = {
      filters: [{ field: "parentEntryId", operator: "eq", value: firstRoot.id }],
      sort: { field: "sortOrder", direction: "desc", createdAtDirection: "asc" },
      includeHasChildren: true, includeTotal: false, pageSize: 1,
    };
    for (const [index, id] of [second.id, first.id, last.id].entries()) {
      const page = await paged.query(module.id, { ...branch, page: index + 1 }, { includeHasMore: true });
      assert.deepEqual(page.items.map(item => item.id), [id]);
      assert.equal(page.total, 0);
      assert.equal(page.hasMore, index < 2);
    }
    assert.equal(statements.filter(sql => sql.includes("has_children")).length, 3);
    assert.ok(!statements.some(sql => /count\(\*\).*cms_entry_topics/i.test(sql)));
    const saved = await service.get(second.id);
    assert.equal(saved?.parentEntryId, firstRoot.id);
    assert.deepEqual(await service.get(other.id), other);
    const rootOrder = await service.reorder({ moduleId: module.id, entryId: secondRoot.id, direction: "desc", parentEntryId: null, afterEntryId: firstRoot.id });
    assert.equal(rootOrder.saved, true);
    assert.deepEqual(await service.get(second.id), saved);
    assert.deepEqual(await service.get(other.id), other);
    await service.update(other.id, { expectedRevision: other.revision, status: "inactive" });
    const rootFilter = { field: "parentEntryId", operator: "eq", value: null };
    const activeRoots = await service.query(module.id, {
      filters: [rootFilter, { field: "status", operator: "eq", value: "active" }],
      includeHasChildren: true,
    });
    const allRoots = await service.query(module.id, { filters: [rootFilter], includeHasChildren: true });
    assert.equal(activeRoots.items.find(item => item.id === firstRoot.id)?.hasChildren, true);
    assert.equal(activeRoots.items.find(item => item.id === secondRoot.id)?.hasChildren, false);
    assert.equal(allRoots.items.find(item => item.id === secondRoot.id)?.hasChildren, true);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("scoped reordering follows the list's creation direction when sort values tie", () => {
  const tied = [
    { id: "older", sortOrder: 10, createdAt: "2026-01-01" },
    { id: "middle", sortOrder: 10, createdAt: "2026-02-01" },
    { id: "newer", sortOrder: 10, createdAt: "2026-03-01" },
    { id: "moving", sortOrder: 1, createdAt: "2026-04-01" },
  ];
  const drop = [{ id: "newer" }, { id: "moving" }, { id: "middle" }];
  const newest = reorderModuleEntries(tied, drop, "desc", "moving", "desc");
  assert.deepEqual(newest?.entries.map(item => item.id), ["newer", "moving", "middle", "older"]);
  const oldest = reorderModuleEntries(tied, drop, "desc", "moving", "asc");
  assert.deepEqual(oldest?.entries.map(item => item.id), ["older", "moving", "middle", "newer"]);
});
