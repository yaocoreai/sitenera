import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { canvasCardWidth } from "./frame.ts";

const canvasBlockGap = 32;

type CanvasRow = {
  id: string;
  moduleId: string;
  pageIds: readonly string[];
  componentKey?: string;
  themePreview?: boolean;
  x: number;
  y: number;
};

export type CanvasBoard = {
  rows: readonly CanvasRow[];
};

export function canvasPageModuleIds(modules: readonly { id: string; type: string }[]) {
  return modules.filter((module) => cmsModuleKindHasPages(module.type)).map((module) => module.id);
}

export function canvasSeedModuleId(
  modules: readonly { id: string; type: string }[],
  selectedModuleId: string | null,
) {
  const pageModuleIds = canvasPageModuleIds(modules);
  return pageModuleIds.find((id) => id === selectedModuleId) ?? pageModuleIds[0] ?? null;
}

export function canvasInitialBoard(input: {
  modules: readonly { id: string; type: string }[];
  pagesOwnerId: string | null;
  phase: string;
  selectedModuleId: string | null;
  selectedPageId: string | null;
}): CanvasBoard | null {
  if (input.phase !== "ready") return null;
  const moduleId = canvasSeedModuleId(input.modules, input.selectedModuleId);
  if (!moduleId) return { rows: [] };
  const pageId = input.pagesOwnerId === moduleId ? input.selectedPageId : null;
  return canvasSeedBoard(moduleId, pageId);
}

export function canvasFocusRow<T extends { moduleId: string; pageIds: readonly string[] }>(
  rows: readonly T[],
  moduleId: string | null,
  pageId: string | null,
) {
  const pageRows = rows.filter((row) => row.moduleId);
  return pageRows.find((row) => moduleId && pageId && row.moduleId === moduleId && row.pageIds[0] === pageId)
    ?? pageRows.find((row) => moduleId && row.moduleId === moduleId)
    ?? pageRows[0]
    ?? rows[0]
    ?? null;
}

export function canvasSeedBoard(moduleId: string, pageId: string | null): CanvasBoard {
  return { rows: [canvasRow([], moduleId, pageId)] };
}

export function canvasModulesAvailable(
  moduleIds: readonly string[],
  rows: readonly CanvasRow[],
  currentModuleId?: string,
) {
  const used = new Set(rows.map((row) => row.moduleId));
  if (currentModuleId) used.delete(currentModuleId);
  return moduleIds.filter((id) => !used.has(id));
}

export function canvasAddModule(board: CanvasBoard, moduleId: string, pageId: string | null): CanvasBoard {
  if (board.rows.some((row) => row.moduleId === moduleId)) return board;
  return { rows: [...board.rows, canvasRow(board.rows, moduleId, pageId)] };
}

export function canvasPlacePage(board: CanvasBoard, moduleId: string, pageId: string): CanvasBoard {
  return { rows: [...board.rows, canvasRow(board.rows, moduleId, pageId)] };
}

export function canvasAddAllModules(
  board: CanvasBoard,
  moduleIds: readonly string[],
  pageIdByModule: Readonly<Record<string, string | null | undefined>> = {},
): CanvasBoard {
  return moduleIds.reduce(
    (current, moduleId) => canvasAddModule(current, moduleId, pageIdByModule[moduleId] ?? null),
    board,
  );
}

export function canvasAddComponent(board: CanvasBoard, componentKey: string): CanvasBoard {
  return canvasAddAllComponents(board, [componentKey]);
}

export function canvasAddThemePreview(board: CanvasBoard): CanvasBoard {
  if (board.rows.some((row) => row.themePreview)) return board;
  const x = board.rows.reduce((right, row) => Math.max(right, row.x + canvasCardWidth + canvasBlockGap), 0);
  return {
    rows: [...board.rows, {
      id: canvasNextRowId(new Set(board.rows.map((row) => row.id))),
      moduleId: "",
      pageIds: [],
      themePreview: true,
      x,
      y: 0,
    }],
  };
}

export function canvasAddAllComponents(board: CanvasBoard, componentKeys: readonly string[]): CanvasBoard {
  if (componentKeys.length === 0) return board;
  const keys = new Set(board.rows.map((row) => row.componentKey));
  const ids = new Set(board.rows.map((row) => row.id));
  let x = board.rows.reduce((right, row) => Math.max(right, row.x + canvasCardWidth + canvasBlockGap), 0);
  const added: CanvasRow[] = [];
  for (const componentKey of componentKeys) {
    if (keys.has(componentKey)) continue;
    keys.add(componentKey);
    added.push({ id: canvasNextRowId(ids), moduleId: "", pageIds: [], componentKey, x, y: 0 });
    x += canvasCardWidth + canvasBlockGap;
  }
  return added.length ? { rows: [...board.rows, ...added] } : board;
}

export function canvasAddPage(board: CanvasBoard, moduleId: string, pageId: string): CanvasBoard {
  const row = board.rows.find((item) => !item.componentKey && !item.themePreview && item.moduleId === moduleId && item.pageIds.length === 0);
  if (!row) return board;
  return {
    rows: board.rows.map((item) => item.id === row.id ? { ...item, pageIds: [pageId] } : item),
  };
}

export function canvasKeepFirstPage(board: CanvasBoard): CanvasBoard {
  if (board.rows.every((row) => row.componentKey || row.pageIds.length <= 1)) return board;
  return {
    rows: board.rows.map((row) => row.componentKey || row.pageIds.length <= 1
      ? row
      : { ...row, pageIds: row.pageIds.slice(0, 1) }),
  };
}

export function canvasFlowRows(
  board: CanvasBoard,
  heights: Readonly<Record<string, number>>,
  columnLimit = 3,
): CanvasBoard {
  if (board.rows.length === 0) return board;
  const columns = Math.max(1, Math.min(board.rows.length, Math.floor(columnLimit) > 0 ? Math.floor(columnLimit) : board.rows.length));
  const orderedRows = [...board.rows].sort((a, b) => a.y - b.y || a.x - b.x);
  const points = new Map<string, { x: number; y: number }>();
  const rowHeights = orderedRows.map((row) => {
    const height = heights[row.id];
    return Number.isFinite(height) && height > 0 ? height : canvasCardWidth;
  });
  const positions = canvasWaterfall(rowHeights, columns, canvasCardWidth, canvasBlockGap);
  orderedRows.forEach((row, index) => {
    const point = positions[index];
    if (point) points.set(row.id, point);
  });
  let changed = false;
  const rows = board.rows.map((row) => {
    const point = points.get(row.id);
    if (!point || (point.x === row.x && point.y === row.y)) return row;
    changed = true;
    return { ...row, ...point };
  });
  return changed ? { rows } : board;
}

function canvasWaterfall(heights: readonly number[], columns: number, width: number, gap: number) {
  const tops = Array.from({ length: columns }, () => 0);
  return heights.map((height) => {
    let column = 0;
    for (let index = 1; index < tops.length; index += 1) {
      if (tops[index] < tops[column]) column = index;
    }
    const y = tops[column];
    tops[column] = y + height + gap;
    return { x: column * (width + gap), y };
  });
}

export function canvasMoveRow(board: CanvasBoard, rowId: string, x: number, y: number): CanvasBoard {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return board;
  const nextX = Math.round(x);
  const nextY = Math.round(y);
  const row = board.rows.find((item) => item.id === rowId);
  if (!row || (row.x === nextX && row.y === nextY)) return board;
  return { rows: board.rows.map((item) => item.id === rowId ? { ...item, x: nextX, y: nextY } : item) };
}

export function canvasClearBoard(board: CanvasBoard): CanvasBoard {
  return board.rows.length === 0 ? board : { rows: [] };
}

export function canvasRemoveRow(board: CanvasBoard, rowId: string): CanvasBoard {
  const rows = board.rows.filter((row) => row.id !== rowId);
  return rows.length !== board.rows.length ? { rows } : board;
}

let canvasRowSequence = 0;

function canvasRow(rows: readonly CanvasRow[], moduleId: string, pageId: string | null): CanvasRow {
  const x = rows.reduce((right, row) => Math.max(right, row.x + canvasCardWidth + canvasBlockGap), 0);
  return { id: canvasNextRowId(new Set(rows.map((row) => row.id))), moduleId, pageIds: pageId ? [pageId] : [], x, y: 0 };
}

function canvasNextRowId(ids: ReadonlySet<string>) {
  let id: string;
  do {
    canvasRowSequence += 1;
    id = `canvas-row-${canvasRowSequence}`;
  } while (ids.has(id));
  return id;
}

export type CanvasStoredPage = {
  moduleId: string;
  pageId: string | null;
  componentKey?: string;
  themePreview?: boolean;
  x: number;
  y: number;
};

export function canvasStoredPages(board: CanvasBoard): CanvasStoredPage[] {
  return board.rows.map((row) => ({
    moduleId: row.moduleId,
    pageId: row.pageIds[0] ?? null,
    ...(row.componentKey ? { componentKey: row.componentKey } : {}),
    ...(row.themePreview ? { themePreview: true } : {}),
    x: row.x,
    y: row.y,
  }));
}

export function canvasRestoreBoard(
  pages: readonly CanvasStoredPage[],
  modules: readonly { id: string; type: string }[],
  componentKeys: readonly string[] = [],
  themePreview = false,
): CanvasBoard | null {
  const allowed = new Set(canvasPageModuleIds(modules));
  const allowedComponents = new Set(componentKeys);
  const rows: CanvasRow[] = [];
  for (const page of pages) {
    if (page.themePreview) {
      if (themePreview && !rows.some((row) => row.themePreview) && Number.isFinite(page.x) && Number.isFinite(page.y)) {
        canvasRowSequence += 1;
        rows.push({ id: `canvas-row-${canvasRowSequence}`, moduleId: "", pageIds: [], themePreview: true, x: Math.round(page.x), y: Math.round(page.y) });
      }
      continue;
    }
    if (page.componentKey) {
      if (!allowedComponents.has(page.componentKey) || !Number.isFinite(page.x) || !Number.isFinite(page.y)) continue;
      canvasRowSequence += 1;
      rows.push({ id: `canvas-row-${canvasRowSequence}`, moduleId: "", pageIds: [], componentKey: page.componentKey, x: Math.round(page.x), y: Math.round(page.y) });
      continue;
    }
    if (!allowed.has(page.moduleId)) continue;
    if (!Number.isFinite(page.x) || !Number.isFinite(page.y)) continue;
    canvasRowSequence += 1;
    rows.push({
      id: `canvas-row-${canvasRowSequence}`,
      moduleId: page.moduleId,
      pageIds: page.pageId ? [page.pageId] : [],
      x: Math.round(page.x),
      y: Math.round(page.y),
    });
  }
  if (rows.length === 0) return null;
  return { rows };
}
