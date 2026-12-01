import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { canvasAddModule, canvasAddThemePreview, canvasPlacePage, canvasRestoreBoard, canvasSeedBoard } from "@admin/features/cms/theme/canvas/board.ts";
import {
  canvasDebugUrl,
  canvasDebugOptions,
  canvasModeEnabled,
  canvasModeUrl,
  canvasStorageWriteDelay,
  canvasStoredBoardIsEmpty,
  clearCanvasStoredPages,
  persistCanvasStoredPages,
  readCanvasStoredPages,
  writeCanvasStoredPages,
  writeCanvasStoredPagesLater,
} from "@admin/features/cms/theme/canvas/session.ts";

test("canvas debug query parses section lists and preview options", () => {
  assert.deepEqual(canvasDebugOptions("?sections=hero,%20faq,hero&columns=3&window=faq&viewport=mobile"), {
    sections: ["hero", "faq"],
    columns: 3,
    window: "faq",
    viewport: "mobile",
  });
  assert.deepEqual(canvasDebugOptions("?sections="), { sections: [] });
  assert.equal(canvasDebugOptions("?columns=0&viewport="), null);
  assert.equal(canvasDebugOptions("?columns=1e2&window=%20"), null);
  assert.equal(canvasDebugOptions("?moduleKey=page&pageId=home-entry"), null);
});

test("canvas debug URL has a stable parameter order", () => {
  assert.equal(
    canvasDebugUrl("https://admin.example/cms/themes/theme-1/edit?viewport=mobile&window=hero&columns=2&sections=hero%2Cfaq&mode=canvas&pagePath=%2F&pageId=home&moduleKey=page"),
    "https://admin.example/cms/themes/theme-1/edit?moduleKey=page&pageId=home&mode=canvas&sections=hero%2Cfaq&columns=2&window=hero&viewport=mobile",
  );
});

const modules = [
  { id: "pages", type: "page" },
  { id: "news", type: "page" },
  { id: "notes", type: "model" },
];

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key) {
      return values.get(key) ?? null;
    },
    key(index) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key) {
      values.delete(key);
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
}

test("canvas mode query is added and removed without touching other parameters", () => {
  const editor = "https://admin.example/cms/themes/theme-1/edit?moduleKey=pages&pageId=home-entry";
  const canvas = canvasModeUrl(editor, true);
  assert.equal(canvasModeEnabled(new URL(canvas).search), true);
  assert.equal(new URL(canvas).searchParams.get("moduleKey"), "pages");
  assert.equal(new URL(canvas).searchParams.get("pageId"), "home-entry");
  const back = canvasModeUrl(canvas, false);
  assert.equal(back, editor);
  assert.equal(canvasModeUrl("https://admin.example/cms/themes/theme-1/edit?mode=sync", false), "https://admin.example/cms/themes/theme-1/edit?mode=sync");
});

test("canvas pages survive session storage and keep duplicates and positions", () => {
  const storage = memoryStorage();
  const placed = canvasPlacePage(canvasSeedBoard("pages", "home"), "pages", "home");
  const moved = {
    rows: placed.rows.map((row, index) => index === 1 ? { ...row, x: 480, y: 32 } : row),
  };
  writeCanvasStoredPages(storage, "theme-1", moved);
  const restored = canvasRestoreBoard(readCanvasStoredPages(storage, "theme-1"), modules);
  assert.deepEqual(restored?.rows.map((row) => ({ moduleId: row.moduleId, pageIds: [...row.pageIds], x: row.x, y: row.y })), [
    { moduleId: "pages", pageIds: ["home"], x: 0, y: 0 },
    { moduleId: "pages", pageIds: ["home"], x: 480, y: 32 },
  ]);
  assert.equal(readCanvasStoredPages(storage, "theme-2").length, 0);
  writeCanvasStoredPages(storage, "theme-1", { rows: [] });
  assert.equal(readCanvasStoredPages(storage, "theme-1").length, 0);
  assert.equal(canvasStoredBoardIsEmpty(storage, "theme-1"), true);
  assert.equal(canvasStoredBoardIsEmpty(storage, "theme-2"), false);
  writeCanvasStoredPages(storage, "theme-1", moved);
  clearCanvasStoredPages(storage, "theme-1");
  assert.equal(readCanvasStoredPages(storage, "theme-1").length, 0);
  assert.equal(canvasStoredBoardIsEmpty(storage, "theme-1"), false);
  storage.setItem("cms.theme.canvas.pages.theme-1", "{");
  assert.deepEqual(readCanvasStoredPages(storage, "theme-1"), []);
  assert.equal(canvasStoredBoardIsEmpty(storage, "theme-1"), false);
});

test("theme preview survives canvas session storage", () => {
  const storage = memoryStorage();
  const board = canvasAddThemePreview({ rows: [] });
  writeCanvasStoredPages(storage, "theme-1", board);
  const stored = readCanvasStoredPages(storage, "theme-1");
  assert.deepEqual(stored, [{ moduleId: "", pageId: null, themePreview: true, x: 0, y: 0 }]);
  assert.equal(canvasStoredBoardIsEmpty(storage, "theme-1"), false);
  assert.equal(canvasRestoreBoard(stored, modules, [], true)?.rows[0]?.themePreview, true);
  assert.equal(canvasRestoreBoard(stored, modules), null);
});

test("a module block without a page stays on the canvas after refresh", () => {
  const storage = memoryStorage();
  const board = canvasAddModule(canvasSeedBoard("pages", null), "news", null);
  writeCanvasStoredPages(storage, "theme-1", board);
  assert.equal(canvasStoredBoardIsEmpty(storage, "theme-1"), false);
  const restored = canvasRestoreBoard(readCanvasStoredPages(storage, "theme-1"), modules);
  assert.deepEqual(restored?.rows.map((row) => ({ moduleId: row.moduleId, pageIds: [...row.pageIds] })), [
    { moduleId: "pages", pageIds: [] },
    { moduleId: "news", pageIds: [] },
  ]);
});

test("canvas restore drops pages whose module is not a page module", () => {
  assert.equal(canvasRestoreBoard([
    { moduleId: "notes", pageId: "note", x: 0, y: 0 },
    { moduleId: "missing", pageId: "gone", x: 1.2, y: 2.8 },
  ], modules), null);
  const restored = canvasRestoreBoard([
    { moduleId: "news", pageId: "story", x: 10.4, y: -3.2 },
  ], modules);
  assert.equal(restored?.rows[0]?.x, 10);
  assert.equal(restored?.rows[0]?.y, -3);
  assert.deepEqual(restored?.rows[0]?.pageIds, ["story"]);
});

test("an empty canvas is stored before the drag delay", () => {
  const storage = memoryStorage();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const cancel = persistCanvasStoredPages(storage, "theme-1", { rows: [] });
    assert.equal(canvasStoredBoardIsEmpty(storage, "theme-1"), true);
    mock.timers.tick(canvasStorageWriteDelay);
    assert.equal(canvasStoredBoardIsEmpty(storage, "theme-1"), true);
    cancel();
    const pending = persistCanvasStoredPages(storage, "theme-1", canvasSeedBoard("pages", "home"));
    assert.equal(readCanvasStoredPages(storage, "theme-1").length, 0);
    mock.timers.tick(canvasStorageWriteDelay);
    assert.deepEqual(readCanvasStoredPages(storage, "theme-1"), [
      { moduleId: "pages", pageId: "home", x: 0, y: 0 },
    ]);
    pending();
  } finally {
    mock.timers.reset();
  }
});

test("canvas storage write waits 60ms and keeps the latest position", () => {
  const storage = memoryStorage();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const first = canvasSeedBoard("pages", "home");
    const cancelFirst = writeCanvasStoredPagesLater(storage, "theme-1", first);
    const moved = { rows: first.rows.map((row) => ({ ...row, x: 120, y: 40 })) };
    cancelFirst();
    const cancelMoved = writeCanvasStoredPagesLater(storage, "theme-1", moved);
    assert.equal(canvasStorageWriteDelay, 60);
    mock.timers.tick(59);
    assert.deepEqual(readCanvasStoredPages(storage, "theme-1"), []);
    mock.timers.tick(1);
    assert.deepEqual(readCanvasStoredPages(storage, "theme-1"), [
      { moduleId: "pages", pageId: "home", x: 120, y: 40 },
    ]);
    cancelMoved();
  } finally {
    mock.timers.reset();
  }
});

test("a cancelled canvas storage write does not replace a cleared board", () => {
  const storage = memoryStorage();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const cancel = writeCanvasStoredPagesLater(storage, "theme-1", canvasSeedBoard("pages", "home"));
    cancel();
    clearCanvasStoredPages(storage, "theme-1");
    mock.timers.tick(canvasStorageWriteDelay);
    assert.deepEqual(readCanvasStoredPages(storage, "theme-1"), []);
  } finally {
    mock.timers.reset();
  }
});
