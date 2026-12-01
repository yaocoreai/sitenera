import { canvasStoredPages, type CanvasBoard, type CanvasStoredPage } from "./board.ts";

const canvasPagesStoragePrefix = "cms.theme.canvas.pages.";

function canvasPagesStorageKey(themeId: string) {
  return `${canvasPagesStoragePrefix}${themeId}`;
}

export function canvasModeEnabled(search: string) {
  return new URLSearchParams(search).get("mode") === "canvas";
}

export type CanvasDebugOptions = Readonly<{
  sections?: readonly string[];
  columns?: number;
  window?: string;
  viewport?: string;
}>;

export function canvasDebugOptions(search: string): CanvasDebugOptions | null {
  const params = new URLSearchParams(search);
  const options: {
    sections?: readonly string[];
    columns?: number;
    window?: string;
    viewport?: string;
  } = {};
  if (params.has("sections")) {
    options.sections = [...new Set((params.get("sections") ?? "").split(",").map((key) => key.trim()).filter(Boolean))];
  }
  const rawColumns = params.get("columns")?.trim();
  if (rawColumns && /^\d+$/.test(rawColumns)) {
    const columns = Number(rawColumns);
    if (Number.isSafeInteger(columns) && columns > 0) options.columns = columns;
  }
  for (const key of ["window", "viewport"] as const) {
    const value = params.get(key)?.trim();
    if (value) options[key] = value;
  }
  return Object.keys(options).length > 0 ? options : null;
}

export function canvasDebugUrl(href: string) {
  const url = new URL(href);
  if (url.searchParams.has("pageId")) url.searchParams.delete("pagePath");
  const order = ["moduleKey", "pageId", "pagePath", "mode", "sections", "columns", "window", "viewport"];
  const rank = (key: string) => {
    const index = order.indexOf(key);
    return index < 0 ? order.length : index;
  };
  const entries = [...url.searchParams.entries()].sort((left, right) => (
    rank(left[0]) - rank(right[0]) || left[0].localeCompare(right[0])
  ));
  url.search = new URLSearchParams(entries).toString();
  return url.href;
}

export function canvasModeUrl(href: string, enabled: boolean) {
  const url = new URL(href);
  if (enabled) url.searchParams.set("mode", "canvas");
  else if (url.searchParams.get("mode") === "canvas") url.searchParams.delete("mode");
  return url.href;
}

export function replaceCanvasMode(enabled: boolean) {
  const next = canvasModeUrl(window.location.href, enabled);
  if (next === window.location.href) return;
  window.history.replaceState(window.history.state, "", next);
}

export function readCanvasStoredPages(storage: Pick<Storage, "getItem">, themeId: string): CanvasStoredPage[] {
  if (!themeId) return [];
  try {
    const raw = storage.getItem(canvasPagesStorageKey(themeId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const page = storedPage(item);
      return page ? [page] : [];
    });
  } catch {
    return [];
  }
}

export function clearCanvasStoredPages(storage: Pick<Storage, "removeItem">, themeId: string) {
  if (!themeId) return;
  try {
    storage.removeItem(canvasPagesStorageKey(themeId));
  } catch {
  }
}

export const canvasStorageWriteDelay = 60;

export function persistCanvasStoredPages(
  storage: Pick<Storage, "setItem">,
  themeId: string,
  board: CanvasBoard,
): () => void {
  if (board.rows.length === 0) {
    writeCanvasStoredPages(storage, themeId, board);
    return () => undefined;
  }
  return writeCanvasStoredPagesLater(storage, themeId, board);
}

export function writeCanvasStoredPagesLater(
  storage: Pick<Storage, "setItem">,
  themeId: string,
  board: CanvasBoard,
): () => void {
  const timer = setTimeout(() => {
    writeCanvasStoredPages(storage, themeId, board);
  }, canvasStorageWriteDelay);
  return () => clearTimeout(timer);
}

export function canvasStoredBoardIsEmpty(storage: Pick<Storage, "getItem">, themeId: string) {
  if (!themeId) return false;
  try {
    const raw = storage.getItem(canvasPagesStorageKey(themeId));
    if (raw == null) return false;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.length === 0;
  } catch {
    return false;
  }
}

export function writeCanvasStoredPages(storage: Pick<Storage, "setItem">, themeId: string, board: CanvasBoard) {
  if (!themeId) return;
  const key = canvasPagesStorageKey(themeId);
  const pages = canvasStoredPages(board);
  try {
    storage.setItem(key, JSON.stringify(pages));
  } catch {
  }
}

function storedPage(value: unknown): CanvasStoredPage | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { moduleId?: unknown; pageId?: unknown; componentKey?: unknown; themePreview?: unknown; x?: unknown; y?: unknown };
  if (record.themePreview === true && typeof record.x === "number" && typeof record.y === "number" && Number.isFinite(record.x) && Number.isFinite(record.y)) {
    return { moduleId: "", pageId: null, themePreview: true, x: record.x, y: record.y };
  }
  if (typeof record.componentKey === "string" && record.componentKey && typeof record.x === "number" && typeof record.y === "number"
    && Number.isFinite(record.x) && Number.isFinite(record.y)) {
    return { moduleId: "", pageId: null, componentKey: record.componentKey, x: record.x, y: record.y };
  }
  if (typeof record.moduleId !== "string" || !record.moduleId) return null;
  if (record.pageId != null && (typeof record.pageId !== "string" || !record.pageId)) return null;
  if (typeof record.x !== "number" || typeof record.y !== "number") return null;
  if (!Number.isFinite(record.x) || !Number.isFinite(record.y)) return null;
  return { moduleId: record.moduleId, pageId: record.pageId ?? null, x: record.x, y: record.y };
}
