import assert from "node:assert/strict";
import test from "node:test";
import {
  canvasAddAllModules,
  canvasAddAllComponents,
  canvasAddModule,
  canvasAddPage,
  canvasAddThemePreview,
  canvasClearBoard,
  canvasFlowRows,
  canvasFocusRow,
  canvasInitialBoard,
  canvasKeepFirstPage,
  canvasModulesAvailable,
  canvasMoveRow,
  canvasPlacePage,
  canvasRemoveRow,
  canvasRestoreBoard,
  canvasSeedBoard,
  canvasSeedModuleId,
  canvasStoredPages,
  type CanvasBoard,
} from "@admin/features/cms/theme/canvas/board.ts";

const modules = [
  { id: "pages", type: "page" },
  { id: "news", type: "page" },
  { id: "notes", type: "model" },
];

function board() {
  return canvasSeedBoard("pages", "home");
}

test("theme preview is unique and restores only when the theme provides it", () => {
  const original = board();
  const added = canvasAddThemePreview(original);
  const preview = added.rows.at(-1);
  assert.equal(preview?.themePreview, true);
  assert.deepEqual(preview?.pageIds, []);
  assert.ok(preview && preview.x > original.rows[0]!.x);
  assert.equal(canvasAddThemePreview(added), added);
  assert.equal(canvasAddPage(added, "", "home"), added);

  const stored = canvasStoredPages(added);
  assert.deepEqual(stored.at(-1), { moduleId: "", pageId: null, themePreview: true, x: preview!.x, y: 0 });
  assert.equal(canvasRestoreBoard(stored, modules)?.rows.length, 1);
  const restored = canvasRestoreBoard([...stored, stored.at(-1)!], modules, [], true);
  assert.equal(restored?.rows.length, 2);
  assert.equal(restored?.rows.at(-1)?.themePreview, true);
  assert.equal(canvasRestoreBoard([{ ...stored.at(-1)!, x: Number.NaN }], modules, [], true), null);
});

function columns(value: CanvasBoard) {
  return value.rows.map((row) => ({ moduleId: row.moduleId, pageIds: [...row.pageIds] }));
}

test("canvas opening focus prefers the page being edited", () => {
  const rows = [
    { moduleId: "pages", pageIds: ["home"] },
    { moduleId: "pages", pageIds: ["about"] },
    { moduleId: "news", pageIds: ["story"] },
  ];
  assert.equal(canvasFocusRow(rows, "pages", "about"), rows[1]);
  assert.equal(canvasFocusRow(rows, "news", null), rows[2]);
  assert.equal(canvasFocusRow(rows, null, null), rows[0]);
  assert.equal(canvasFocusRow([], "pages", "home"), null);
  const components = [
    { moduleId: "", pageIds: [], componentKey: "hero" },
    { moduleId: "", pageIds: [], componentKey: "faq" },
  ];
  assert.equal(canvasFocusRow(components, null, null), components[0]);
});

test("canvas starts from the selected page module and otherwise the first page module", () => {
  assert.equal(canvasSeedModuleId(modules, "news"), "news");
  assert.equal(canvasSeedModuleId(modules, "notes"), "pages");
  assert.equal(canvasSeedModuleId(modules, null), "pages");
  assert.equal(canvasSeedModuleId([{ id: "notes", type: "model" }], "notes"), null);
});

test("canvas initial board keeps the selected page only when that module owns the page list", () => {
  assert.equal(canvasInitialBoard({
    modules,
    pagesOwnerId: "news",
    phase: "init",
    selectedModuleId: "news",
    selectedPageId: "story",
  }), null);
  assert.deepEqual(columns(canvasInitialBoard({
    modules,
    pagesOwnerId: "news",
    phase: "ready",
    selectedModuleId: "news",
    selectedPageId: "story",
  }) ?? { rows: [] }), [{ moduleId: "news", pageIds: ["story"] }]);
  assert.deepEqual(columns(canvasInitialBoard({
    modules,
    pagesOwnerId: "pages",
    phase: "ready",
    selectedModuleId: "notes",
    selectedPageId: "home",
  }) ?? { rows: [] }), [{ moduleId: "pages", pageIds: ["home"] }]);
  assert.deepEqual(columns(canvasInitialBoard({
    modules,
    pagesOwnerId: "news",
    phase: "ready",
    selectedModuleId: "notes",
    selectedPageId: "story",
  }) ?? { rows: [] }), [{ moduleId: "pages", pageIds: [] }]);
  assert.deepEqual(canvasInitialBoard({
    modules: [{ id: "notes", type: "model" }],
    pagesOwnerId: null,
    phase: "ready",
    selectedModuleId: "notes",
    selectedPageId: null,
  }), { rows: [] });
});

test("canvas module rows stay unique and can be removed independently", () => {
  const first = board();
  assert.equal(canvasAddModule(first, "pages", "other"), first);
  const withNews = canvasAddModule(first, "news", "story");
  assert.deepEqual(withNews.rows.map((row) => row.moduleId), ["pages", "news"]);
  assert.deepEqual(canvasModulesAvailable(["pages", "news"], withNews.rows), []);
  assert.deepEqual(canvasModulesAvailable(["pages", "news"], withNews.rows, "pages"), ["pages"]);
  const home = first.rows[0];
  assert.ok(home);
  assert.deepEqual(canvasRemoveRow(first, home.id).rows, []);
  assert.equal(canvasRemoveRow(first, "missing"), first);
  const news = withNews.rows[1];
  assert.ok(news);
  assert.deepEqual(columns(canvasRemoveRow(withNews, news.id)), columns(first));
  const emptyNews = canvasAddModule(first, "news", null);
  const empty = emptyNews.rows[1];
  assert.ok(empty);
  assert.deepEqual(columns(canvasRemoveRow(emptyNews, home.id)), [{ moduleId: "news", pageIds: [] }]);
  assert.deepEqual(columns(canvasRemoveRow(emptyNews, empty.id)), columns(first));
  assert.equal(canvasClearBoard(withNews).rows.length, 0);
  const emptyBoard = { rows: [] };
  assert.equal(canvasClearBoard(emptyBoard), emptyBoard);
});

test("canvas adds every missing module as one page and leaves rows already on the board", () => {
  const first = board();
  const added = canvasAddAllModules(first, ["pages", "news"], { news: "story" });
  assert.deepEqual(columns(added), [
    { moduleId: "pages", pageIds: ["home"] },
    { moduleId: "news", pageIds: ["story"] },
  ]);
  const kept = canvasAddAllModules(first, ["pages", "news"], { news: "story", pages: "contact" });
  assert.deepEqual(kept.rows[0]?.pageIds, ["home"]);
  assert.deepEqual(columns(kept).slice(1), [{ moduleId: "news", pageIds: ["story"] }]);
  assert.equal(canvasAddAllModules(kept, ["pages", "news"], { news: "other" }), kept);
});

test("the same module can show more than one page", () => {
  const first = board();
  const home = first.rows[0];
  assert.ok(home);
  assert.equal(canvasAddPage(first, "pages", "home"), first);
  assert.equal(canvasAddPage(first, "pages", "about"), first);
  const added = canvasPlacePage(first, "pages", "about");
  assert.deepEqual(columns(added), [
    { moduleId: "pages", pageIds: ["home"] },
    { moduleId: "pages", pageIds: ["about"] },
  ]);
  const again = canvasPlacePage(added, "pages", "about");
  assert.deepEqual(columns(again), [
    { moduleId: "pages", pageIds: ["home"] },
    { moduleId: "pages", pageIds: ["about"] },
    { moduleId: "pages", pageIds: ["about"] },
  ]);
  const placed = canvasPlacePage(first, "news", "story");
  assert.deepEqual(placed.rows.map((row) => row.moduleId), ["pages", "news"]);
  assert.deepEqual(placed.rows[1]?.pageIds, ["story"]);
  const stacked = { rows: [{ id: "stacked", moduleId: "pages", pageIds: ["home", "about"], x: 0, y: 0 }] };
  const moved = canvasMoveRow(added, home.id, 120.4, -40.2);
  assert.equal(moved.rows[0]?.x, 120);
  assert.equal(moved.rows[0]?.y, -40);
  assert.equal(moved.rows[1]?.x, added.rows[1]?.x);
  assert.equal(moved.rows[1]?.y, 0);
  assert.ok((added.rows[1]?.x ?? 0) > (home.x ?? 0));
  assert.equal(canvasMoveRow(moved, home.id, 120, -40), moved);
  const shown = canvasKeepFirstPage(stacked);
  assert.deepEqual(shown.rows[0]?.pageIds, ["home"]);
  assert.equal(canvasKeepFirstPage(shown), shown);
});

test("new page and component windows always get unique row ids", () => {
  const first = canvasSeedBoard("pages", "home");
  const withPage = canvasPlacePage(first, "news", "story");
  const withComponent = canvasAddAllComponents(withPage, ["hero"]);
  const ids = withComponent.rows.map((row) => row.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.notEqual(withComponent.rows[0]?.id, withComponent.rows[1]?.id);
  assert.notEqual(withComponent.rows[1]?.id, withComponent.rows[2]?.id);
});

test("canvas waterfall uses at most the module count and fills the shortest column", () => {
  const first = board();
  const home = first.rows[0];
  assert.ok(home);
  const second = canvasPlacePage(first, "news", "story");
  const third = canvasPlacePage(second, "pages", "about");
  const flowed = canvasFlowRows(third, {
    [home.id]: 100,
    [second.rows[1]?.id ?? ""]: 300,
    [third.rows[2]?.id ?? ""]: 80,
  }, 2);
  assert.deepEqual(flowed.rows.map((row) => ({ x: row.x, y: row.y })), [
    { x: 0, y: 0 },
    { x: 480, y: 0 },
    { x: 0, y: 132 },
  ]);
  const wide = canvasFlowRows(third, {
    [home.id]: 100,
    [second.rows[1]?.id ?? ""]: 100,
    [third.rows[2]?.id ?? ""]: 100,
  }, 3);
  assert.deepEqual(wide.rows.map((row) => row.y), [0, 0, 0]);
  assert.equal(canvasFlowRows(wide, {
    [home.id]: 100,
    [second.rows[1]?.id ?? ""]: 100,
    [third.rows[2]?.id ?? ""]: 100,
  }, 3), wide);
});

test("canvas arrangement defaults to three columns", () => {
  const withComponents = canvasAddAllComponents(board(), ["hero", "faq", "contact"]);
  assert.deepEqual(canvasFlowRows(withComponents, {}).rows.map(({ x, y }) => ({ x, y })), [
    { x: 0, y: 0 },
    { x: 480, y: 0 },
    { x: 960, y: 0 },
    { x: 0, y: 480 },
  ]);
});

test("component rows persist and share the waterfall layout with pages", () => {
  const pages = board();
  const withComponents = canvasAddAllComponents(pages, ["hero", "faq"]);
  assert.equal(withComponents.rows.length, pages.rows.length + 2);
  assert.deepEqual(withComponents.rows.slice(-2).map((row) => row.componentKey), ["hero", "faq"]);
  assert.equal(canvasAddAllComponents(withComponents, ["hero", "faq"]), withComponents);
  const restored = canvasRestoreBoard(canvasStoredPages(withComponents), modules, ["hero", "faq"]);
  assert.deepEqual(restored?.rows.map((row) => row.componentKey ?? row.moduleId), ["pages", "hero", "faq"]);
  const flowed = canvasFlowRows(withComponents, {}, 2);
  assert.deepEqual(flowed.rows.map(({ x, y }) => ({ x, y })), [
    { x: 0, y: 0 },
    { x: 480, y: 0 },
    { x: 0, y: 480 },
  ]);
  assert.deepEqual(canvasClearBoard(withComponents), { rows: [] });
});

test("measured component heights separate tall cards in a one-column canvas", () => {
  const initial = canvasFlowRows(canvasAddAllComponents({ rows: [] }, ["comment1", "en73"]), {}, 1);
  const [comment, faq] = initial.rows;
  assert.ok(comment && faq);
  assert.deepEqual([faq.x, faq.y], [0, 480]);

  const heights = { [comment.id]: 1289, [faq.id]: 1484 };
  const measured = canvasFlowRows(initial, heights, 1);
  assert.deepEqual(measured.rows.map(({ id, x, y }) => ({ id, x, y })), [
    { id: comment.id, x: 0, y: 0 },
    { id: faq.id, x: 0, y: 1321 },
  ]);
  assert.equal(canvasFlowRows(measured, heights, 1), measured);
});

test("waterfall order interleaves pages and components by their current canvas position", () => {
  const mixed: CanvasBoard = {
    rows: [
      { id: "page-first", moduleId: "pages", pageIds: ["home"], x: 0, y: 0 },
      { id: "page-second", moduleId: "news", pageIds: ["story"], x: 0, y: 10 },
      { id: "component-first", moduleId: "", pageIds: [], componentKey: "hero", x: 480, y: 0 },
      { id: "component-second", moduleId: "", pageIds: [], themePreview: true, x: 960, y: 10 },
    ],
  };

  const flowed = canvasFlowRows(mixed, {
    "page-first": 100,
    "page-second": 80,
    "component-first": 300,
    "component-second": 120,
  }, 2);

  assert.deepEqual(Object.fromEntries(flowed.rows.map((row) => [row.id, { x: row.x, y: row.y }])), {
    "page-first": { x: 0, y: 0 },
    "page-second": { x: 0, y: 132 },
    "component-first": { x: 480, y: 0 },
    "component-second": { x: 0, y: 244 },
  });
});

test("bulk component addition preserves the board and skips duplicate component keys", () => {
  const first = canvasAddAllComponents(board(), ["hero"]);
  const added = canvasAddAllComponents(first, ["hero", "faq", "faq", "gallery"]);
  assert.equal(added.rows[0], first.rows[0]);
  assert.equal(added.rows[1], first.rows[1]);
  assert.deepEqual(added.rows.map((row) => row.componentKey), [undefined, "hero", "faq", "gallery"]);
  assert.ok(added.rows[3]!.x > added.rows[2]!.x);
  assert.equal(new Set(added.rows.map((row) => row.id)).size, 4);
  assert.equal(canvasAddAllComponents(added, ["hero", "gallery"]), added);
  const arranged = canvasFlowRows(added, {}, 3);
  assert.equal(arranged.rows[0], added.rows[0]);
  assert.notEqual(arranged.rows[3], added.rows[3]);
  assert.equal(canvasFlowRows(arranged, {}, 3), arranged);
});
