export const canvasCardWidth = 448;

export const canvasViewTopGap = 32;

export function canvasOpeningView(wrapperWidth: number, row: { x: number; y: number; width?: number }, scale = 1) {
  const safeScale = scale > 0 ? scale : 1;
  const width = row.width ?? canvasCardWidth;
  return {
    x: wrapperWidth / 2 - (row.x + width / 2) * safeScale,
    y: canvasViewTopGap - row.y * safeScale,
  };
}

export function canvasCenteredRowView(
  viewport: { width: number; height: number },
  row: { x: number; y: number; height: number; width?: number },
  scale = 1,
) {
  const safeScale = scale > 0 ? scale : 1;
  const width = row.width ?? canvasCardWidth;
  return {
    x: viewport.width / 2 - (row.x + width / 2) * safeScale,
    y: viewport.height / 2 - (row.y + row.height / 2) * safeScale,
    scale: safeScale,
  };
}

export function canvasFitBoardView(
  viewport: { width: number; height: number },
  rows: readonly { x: number; y: number; height: number; width?: number }[],
  padding = 32,
) {
  if (rows.length === 0 || viewport.width <= 0 || viewport.height <= 0) return undefined;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const row of rows) {
    left = Math.min(left, row.x);
    top = Math.min(top, row.y);
    right = Math.max(right, row.x + (row.width ?? canvasCardWidth));
    bottom = Math.max(bottom, row.y + row.height);
  }
  const width = right - left;
  const height = bottom - top;
  const availableWidth = Math.max(1, viewport.width - padding * 2);
  const availableHeight = Math.max(1, viewport.height - padding * 2);
  const scale = Math.max(0.01, Math.min(1, availableWidth / width, availableHeight / height));
  return {
    x: viewport.width / 2 - (left + right) / 2 * scale,
    y: viewport.height / 2 - (top + bottom) / 2 * scale,
    scale,
  };
}

const pageLengthType = "cms.preview.page-length";

export function canvasPageLength(data: unknown) {
  if (!data || typeof data !== "object") return undefined;
  const message = data as { type?: unknown; version?: unknown; height?: unknown };
  if (message.type !== pageLengthType || message.version !== 1) return undefined;
  if (typeof message.height !== "number" || !Number.isFinite(message.height) || message.height < 10) return undefined;
  return Math.ceil(message.height);
}

type CanvasPreviewSync = {
  ackedSignature: string;
  pendingRevision: number;
  sentRevision: number;
  sentSignature: string;
};

export function canvasPreviewSync(): CanvasPreviewSync {
  return { ackedSignature: "", pendingRevision: 0, sentRevision: 0, sentSignature: "" };
}

export function canvasPreviewAdvance(
  sync: CanvasPreviewSync,
  input: { signature: string; shownRevision?: number },
): { sync: CanvasPreviewSync; revision: number } {
  if (!input.signature) return { sync, revision: 0 };
  const shown = input.shownRevision;
  if (shown !== undefined && sync.sentRevision > 0 && shown === sync.sentRevision) {
    const acked = { ...sync, ackedSignature: sync.sentSignature, pendingRevision: 0 };
    if (acked.ackedSignature === input.signature) return { sync: acked, revision: 0 };
    return canvasPreviewMarkSent(acked, input.signature, acked.sentRevision + 1);
  }
  if (sync.pendingRevision > 0 || sync.ackedSignature === input.signature) return { sync, revision: 0 };
  return canvasPreviewMarkSent(sync, input.signature, Math.max(sync.sentRevision, shown ?? sync.sentRevision) + 1);
}

export function canvasPreviewRendered(
  sync: CanvasPreviewSync,
  input: { revision: number; signature: string },
): { sync: CanvasPreviewSync; revision: number } {
  if (input.revision <= 0 || input.revision !== sync.pendingRevision) return { sync, revision: 0 };
  return canvasPreviewAdvance(
    { ...sync, ackedSignature: sync.sentSignature, pendingRevision: 0 },
    { signature: input.signature, shownRevision: input.revision },
  );
}

function canvasPreviewMarkSent(sync: CanvasPreviewSync, signature: string, revision: number) {
  return {
    sync: { ...sync, pendingRevision: revision, sentRevision: revision, sentSignature: signature },
    revision,
  };
}

export function canvasFrameSize(viewportWidth: number, viewportHeight: number, pageLength?: number) {
  const width = viewportWidth > 0 ? viewportWidth : canvasCardWidth;
  const viewport = viewportHeight > 0 ? viewportHeight : 800;
  const height = pageLength && pageLength > 0 ? pageLength : viewport;
  const scale = canvasCardWidth / width;
  return {
    width,
    height,
    scale,
    displayHeight: Math.round(height * scale),
  };
}

type CanvasComparisonSize = {
  key: string;
  viewportWidth: number;
  height: number;
  cardWidth: number;
};

export function canvasComparisonPositions<T extends CanvasComparisonSize>(anchor: CanvasComparisonSize, others: readonly T[], anchorX: number, gap: number) {
  const compareSize = (a: CanvasComparisonSize, b: CanvasComparisonSize) =>
    a.viewportWidth - b.viewportWidth || a.height - b.height || a.key.localeCompare(b.key);
  const ordered = [...others].sort(compareSize);
  const left = ordered.filter((item) => compareSize(item, anchor) < 0);
  const right = ordered.slice(left.length);
  let x = anchorX - left.reduce((width, item) => width + item.cardWidth + gap, 0);
  const place = (item: T) => {
    const position = { item, x };
    x += item.cardWidth + gap;
    return position;
  };
  const before = left.map(place);
  x = anchorX + anchor.cardWidth + gap;
  return [...before, ...right.map(place)];
}
