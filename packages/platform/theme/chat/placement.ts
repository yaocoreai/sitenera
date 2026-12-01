export type PanelSide = "left" | "right";
type Bounds = { left: number; right: number; top: number; bottom: number };

export const dockEdge = 16;
export const dockButton = 56;
export const compactDockButton = 44;
export const panelGap = 12;

export function floatingViewport() {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  return {
    left: left + dockEdge,
    right: left + (viewport?.width ?? document.documentElement.clientWidth) - dockEdge,
    top: top + dockEdge,
    bottom: top + (viewport?.height ?? window.innerHeight) - dockEdge,
  };
}

function overlaps(first: Bounds, second: Bounds, gap = panelGap) {
  return first.left < second.right + gap && first.right > second.left - gap
    && first.top < second.bottom + gap && first.bottom > second.top - gap;
}

export function placeLauncher(left: number, top: number, viewport: Bounds, obstacles: Bounds[], size = dockButton) {
  const maxLeft = Math.max(viewport.left, viewport.right - size);
  const maxTop = Math.max(viewport.top, viewport.bottom - size);
  left = Math.min(maxLeft, Math.max(viewport.left, left));
  top = Math.min(maxTop, Math.max(viewport.top, top));
  const launcher = { left, right: left + size, top, bottom: top + size };
  // The preferred gap guides relocation once the requested position overlaps.
  if (!obstacles.some((rect) => overlaps(launcher, rect, 0))) return { left, top };

  const edges = [left, left < (maxLeft + viewport.left) / 2 ? maxLeft : viewport.left];
  for (const gap of [panelGap, 0]) {
    const positions = [top, ...obstacles.flatMap((rect) => [rect.top - gap - size, rect.bottom + gap])]
      .filter((y) => y >= viewport.top && y <= maxTop)
      .sort((a, b) => Math.abs(a - top) - Math.abs(b - top));
    for (const x of edges) {
      const y = positions.find((value) => !obstacles.some((rect) => overlaps({
        left: x, right: x + size, top: value, bottom: value + size,
      }, rect, gap)));
      if (y !== undefined) return { left: x, top: y };
    }
  }
  return { left, top };
}

export function placeBubble(anchor: Bounds, viewport: Bounds, obstacles: Bounds[], height = 76, requestedMaxWidth = 288): {
  side: PanelSide | "above" | "below";
  left: number;
  top: number;
  width: number;
  height: number;
} | undefined {
  const maxWidth = Number.isFinite(requestedMaxWidth) ? Math.min(480, Math.max(120, Math.trunc(requestedMaxWidth))) : 288;
  const minWidth = Math.min(176, maxWidth);
  const top = Math.max(viewport.top, Math.min(
    (anchor.top + anchor.bottom - height) / 2,
    viewport.bottom - height,
  ));
  const preferred = anchor.left + anchor.right >= viewport.left + viewport.right ? "left" : "right";
  const alternate = preferred === "left" ? "right" : "left";
  const blockers = obstacles.filter((rect) => top < rect.bottom + panelGap && top + height > rect.top - panelGap);
  for (const side of [preferred, alternate] as const) {
    const leftSide = side === "left";
    const edge = leftSide ? anchor.left - panelGap : anchor.right + panelGap;
    const boundary = blockers.reduce((available, rect) => {
      if (leftSide && rect.left - panelGap < edge) return Math.max(available, rect.right + panelGap);
      if (!leftSide && rect.right + panelGap > edge) return Math.min(available, rect.left - panelGap);
      return available;
    }, leftSide ? viewport.left : viewport.right);
    const width = Math.min(maxWidth, leftSide ? edge - boundary : boundary - edge);
    const left = leftSide ? edge - width : edge;
    if (width >= minWidth && top + height <= viewport.bottom) {
      return { side, left, top, width, height };
    }
  }
  const width = Math.min(maxWidth, viewport.right - viewport.left);
  const left = Math.max(viewport.left, Math.min((anchor.left + anchor.right - width) / 2, viewport.right - width));
  const above = anchor.top - panelGap - height;
  const below = anchor.bottom + panelGap;
  for (const top of [above, below]) {
    const bounds = { left, top, right: left + width, bottom: top + height };
    if (width >= minWidth && top >= viewport.top && bounds.bottom <= viewport.bottom && !obstacles.some((rect) => overlaps(bounds, rect))) {
      return { side: top === above ? "above" : "below", left, top, width, height };
    }
  }
}

export function placePanel(
  anchor: Bounds,
  viewport: Bounds,
  obstacles: Bounds[],
  preference: PanelSide | "auto",
  currentSide?: PanelSide,
  compact = false,
) {
  const minWidth = 288;
  const minHeight = 232;
  const preferredWidth = compact ? 352 : 400;
  const availableHeight = Math.max(0, viewport.bottom - viewport.top);
  const height = compact && availableHeight >= 360
    ? Math.min(464, Math.round(availableHeight * 0.7))
    : Math.min(576, availableHeight);
  const width = Math.max(0, viewport.right - viewport.left);
  const bottomAligned = Math.max(viewport.top, Math.min(anchor.bottom - height, viewport.bottom - height));
  const preferred = preference === "auto"
    ? (anchor.left + anchor.right >= viewport.left + viewport.right ? "left" : "right")
    : preference;
  const other = preferred === "left" ? "right" : "left";
  const sides = compact && width < 568 ? [] : [preferred, other] as const;
  const candidates = sides.map((side) => {
    const edge = side === "left" ? anchor.left - panelGap : anchor.right + panelGap;
    const tops = [bottomAligned, ...obstacles.flatMap((rect) => [rect.top - panelGap - height, rect.bottom + panelGap])]
      .filter((top) => top >= viewport.top && top + height <= viewport.bottom && top <= anchor.bottom && top + height >= anchor.top);
    return tops.map((top) => {
      const blockers = obstacles.filter((rect) => top < rect.bottom + panelGap && top + height > rect.top - panelGap);
      const available = side === "left" ? edge - viewport.left : viewport.right - edge;
      const nearEdge = blockers.reduce((near, rect) => {
        if (side === "left" && rect.right + panelGap >= edge && rect.left - panelGap < edge) return Math.min(near, rect.left - panelGap);
        if (side === "right" && rect.left - panelGap <= edge && rect.right + panelGap > edge) return Math.max(near, rect.right + panelGap);
        return near;
      }, edge);
      const farEdge = blockers.reduce((far, rect) => {
        if (side === "left" && rect.right + panelGap <= nearEdge) return Math.max(far, rect.right + panelGap);
        if (side === "right" && rect.left - panelGap >= nearEdge) return Math.min(far, rect.left - panelGap);
        return far;
      }, side === "left" ? viewport.left : viewport.right);
      const width = Math.min(preferredWidth, available, (side === "left" ? nearEdge - farEdge : farEdge - nearEdge));
      const clear = Math.abs(nearEdge - edge) <= anchor.right - anchor.left;
      const left = side === "left" ? nearEdge - width : nearEdge;
      const bounds = { left, right: left + width, top, bottom: top + height };
      const fits = clear && !blockers.some((rect) => overlaps(bounds, rect));
      return { mode: side, left, top, width: fits ? width : 0, height };
    }).filter((panel) => panel.width >= minWidth && panel.height >= minHeight)
      .sort((a, b) => b.width - a.width).at(0);
  }).filter((panel) => panel !== undefined);
  return candidates.find((panel) => panel.mode === currentSide)
    ?? candidates.find((panel) => panel.width >= preferredWidth)
    ?? candidates.sort((a, b) => b.width - a.width).at(0)
    ?? { mode: "sheet" as const, left: viewport.left + (width - Math.min(width, preferredWidth)) / 2,
      top: viewport.bottom - height, width: Math.min(width, preferredWidth), height };
}
