import type { ThemeViewportCategory } from "../../contract/viewport.ts";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import { TransformComponent, TransformWrapper, useControls, useTransformContext } from "react-zoom-pan-pinch";
import { Columns2, Copy, LayoutGrid, LogIn, Minus, Plus, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { Spinner } from "@admin/common/ui/spinner";
import { t, useUiText, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { cn } from "@admin/common/utils/style";
import { cmsPreviewHostname, cmsPreviewUrl } from "../../site/lib/public-url";
import { previewEditorPath } from "../../site/lib/locale-path";
import { createThemePreviewUrl } from "../data/preview-publish";
import type { WebEditorTicket } from "../data/editor-ticket";
import { readDocumentJson } from "../data/document-json";
import { loadEditorPageDocument } from "../data/page-document";
import { previewDraftSources, previewDraftSuppliesPage, readPagePreview } from "../data/preview-page";
import { listModulePages, type EditorModule, type EditorPage } from "../data/template-instances";
import { useWebEditorTicket } from "../hooks/use-web-editor-ticket";
import type { SectionDefinition } from "../data/settings";
import type { PreviewEnvironmentInput } from "../data/viewport";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { useEditorSession } from "../store/editor-session";
import {
  createPagePreviewValue,
  createTemplatePreviewUrl,
  previewDraftPauseMs,
  previewUpdateMessage,
} from "./editor-preview";
import {
  canvasAddPage,
  canvasFocusRow,
  canvasFlowRows,
  canvasKeepFirstPage,
  canvasMoveRow,
  canvasPageModuleIds,
  canvasRemoveRow,
  type CanvasBoard,
} from "../canvas/board";
import { canvasCardWidth, canvasCenteredRowView, canvasComparisonPositions, canvasFitBoardView, canvasFrameSize, canvasOpeningView, canvasPageLength, canvasPreviewAdvance, canvasPreviewRendered, canvasPreviewSync } from "../canvas/frame";
import { createCanvasPreviewLoadQueue, type EnqueueCanvasPreview } from "../canvas/preview-load-queue";
import { canvasPageListModules, shareModulePageList } from "../canvas/page-list";
import { canvasDebugUrl, canvasModeUrl } from "../canvas/session";
import { PageSwitchMedia, pageSwitchLabel } from "./editor-page-switch-list";
import { ComponentPreview, sectionPreviewFallbackHeight } from "./editor-add-component-sidebar";
import { SidebarEmptyState, TooltipIconButton } from "./editor-primitives";
import type { ViewportOption } from "./types";

type CanvasEditorAccess = Readonly<{ ticket?: WebEditorTicket; error?: string }>;

const canvasControlSelector = ["button", "a", "input", "textarea", "select", "label"];
const canvasControlTargets = canvasControlSelector.join(", ");
const selectedWindowClass = "canvas-window-selected";
const canvasPreviewTarget = { type: "template" as const, key: "page" };
const canvasThemePreviewTarget = { type: "theme" as const, key: "theme" };
const canvasPreviewRefreshMs = 60;

type PageList = {
  error?: string;
  loading: boolean;
  pages: ReadonlyMap<string, EditorPage>;
};

type CanvasPreviewSite = Parameters<typeof createThemePreviewUrl>[0]["site"];
type CanvasCameraRequest = { id: number; kind: "center"; rowId: string } | { id: number; kind: "fit" };

export type CanvasElementSelection =
  | { type: "page"; moduleId: string; pageId: string }
  | { type: "component"; componentKey: string }
  | { type: "theme" };

export const EditorCanvas = memo(function EditorCanvas({
  board,
  comparisonViewports,
  componentRequest,
  debugColumns,
  designWidth,
  gallerySections,
  locale,
  initialWindowKey,
  modules,
  onBoardChange,
  onOpenPage,
  onSelectElement,
  previewKey,
  viewportCategory,
  site,
  siteId,
  themeId,
  viewportHeight,
  viewportWidth,
}: {
  board: CanvasBoard;
  comparisonViewports: readonly ViewportOption[];
  componentRequest?: { key: string };
  debugColumns?: number;
  designWidth: number;
  gallerySections: readonly SectionDefinition[];
  locale?: string;
  initialWindowKey?: string;
  modules: readonly EditorModule[];
  onBoardChange: (update: (board: CanvasBoard) => CanvasBoard) => void;
  onOpenPage: (moduleId: string, pageId: string) => void;
  onSelectElement: (selection: CanvasElementSelection) => void;
  previewKey: string;
  viewportCategory: ThemeViewportCategory;
  site?: CanvasPreviewSite;
  siteId?: string;
  themeId?: string;
  viewportHeight: number;
  viewportWidth: number;
}) {
  const access = useWebEditorTicket();
  const enqueuePreview = useMemo(() => createCanvasPreviewLoadQueue(), []);
  const { lists, loadPages, rememberPages } = useCanvasPageLists();
  const heightsRef = useRef<Record<string, number>>({});
  const canvasRef = useRef<HTMLDivElement>(null);
  const pendingLayout = useRef(0);
  const layoutMode = useRef<"initial" | "automatic" | "manual">("initial");
  const autoCamera = useRef<{ kind: "center"; rowId: string } | { kind: "fit" } | null>(null);
  const cameraRequestId = useRef(0);
  const requestCamera = useCallback((request: { kind: "center"; rowId: string } | { kind: "fit" }) => {
    autoCamera.current = request;
    cameraRequestId.current += 1;
    setCameraRequest({ ...request, id: cameraRequestId.current });
  }, []);
  const arrangeRows = useCallback((columns?: number) => {
    const heights = { ...heightsRef.current };
    onBoardChange((current) => canvasFlowRows(current, heights, columns));
  }, [onBoardChange]);
  const rememberHeight = useCallback((rowId: string, height: number) => {
    if (height <= 0 || heightsRef.current[rowId] === height) return;
    heightsRef.current[rowId] = height;
    const shouldArrange = () => layoutMode.current === "automatic" || (layoutMode.current === "initial" && debugColumns !== undefined);
    if (pendingLayout.current || (!autoCamera.current && !shouldArrange())) return;
    pendingLayout.current = requestAnimationFrame(() => {
      pendingLayout.current = 0;
      if (shouldArrange()) arrangeRows(debugColumns);
      if (autoCamera.current) requestCamera(autoCamera.current);
    });
  }, [arrangeRows, debugColumns, requestCamera]);
  useLayoutEffect(() => () => {
    cancelAnimationFrame(pendingLayout.current);
    pendingLayout.current = 0;
  }, [debugColumns]);
  const modulesById = useMemo(() => new Map(modules.map((module) => [module.id, module])), [modules]);
  const sectionsByKey = useMemo(() => new Map(gallerySections.map((section) => [section.key, section])), [gallerySections]);
  const [opening] = useState(() => {
    const initialWindow = initialWindowKey ? board.rows.find((row) => row.componentKey === initialWindowKey) : undefined;
    const session = useEditorSession.getState();
    return {
      row: initialWindow ?? canvasFocusRow(board.rows, session.selectedModuleId, session.selectedPageId),
      selectedId: initialWindow?.id ?? null,
    };
  });
  const openingPosition = debugColumns
    ? board.rows.find((row) => layoutMode.current === "initial" && row.id === opening.row?.id)
    : opening.row;
  const [selectedRowId, setSelectedRowId] = useState(opening.selectedId);
  const [comparisonRowId, setComparisonRowId] = useState<string | null>(null);
  const [cameraRequest, setCameraRequest] = useState<CanvasCameraRequest | null>(null);
  const completeCameraRequest = useCallback((id: number) => {
    setCameraRequest((current) => current?.id === id ? null : current);
  }, []);
  const previousRows = useRef(board.rows);
  const handledComponentRequest = useRef<typeof componentRequest>(undefined);
  const canvasPressRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const beginCanvasPress = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    autoCamera.current = null;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest(`article, ${canvasControlTargets}`)) return;
    canvasPressRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const endCanvasPress = (event: ReactPointerEvent<HTMLElement>) => {
    const press = canvasPressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    canvasPressRef.current = null;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 4) return;
    if (!comparisonRowId) setSelectedRowId(null);
  };
  const selectedRow = board.rows.find((row) => row.id === selectedRowId);
  const comparing = Boolean(selectedRow && selectedRow.id === comparisonRowId && comparisonViewports.length);
  const comparisonRows = useMemo(() => {
    if (!comparing || !selectedRow) return [];
    const cardWidth = (width: number) => selectedRow.componentKey ? componentWindowWidth(width) : canvasCardWidth;
    const others = comparisonViewports.map((viewport) => ({ ...viewport, cardWidth: cardWidth(viewport.viewportWidth) }));
    return canvasComparisonPositions({
      key: previewKey,
      viewportWidth,
      height: viewportHeight,
      cardWidth: cardWidth(viewportWidth),
    }, others, selectedRow.x, 32).map(({ item: viewport, x }) => ({
      row: { ...selectedRow, id: `${selectedRow.id}:compare:${viewport.key}`, x },
      viewport,
    }));
  }, [comparing, comparisonViewports, previewKey, selectedRow, viewportHeight, viewportWidth]);
  const rowViewports = useMemo(() => new Map(comparisonRows.map(({ row, viewport }) => [row.id, viewport])), [comparisonRows]);
  const visibleBoard = useMemo(() => comparing && selectedRow
    ? { rows: [selectedRow, ...comparisonRows.map(({ row }) => row)].sort((a, b) => a.x - b.x) }
    : board, [board, comparing, comparisonRows, selectedRow]);
  const toggleComparison = useCallback(() => {
    layoutMode.current = "manual";
    setComparisonRowId((current) => current === selectedRowId ? null : selectedRowId);
    if (comparing) {
      requestCamera({ kind: "fit" });
      autoCamera.current = null;
    }
  }, [comparing, requestCamera, selectedRowId]);
  useLayoutEffect(() => {
    if (!comparing) return;
    requestCamera({ kind: "fit" });
    autoCamera.current = null;
  }, [comparing, comparisonViewports, previewKey, requestCamera, viewportHeight, viewportWidth]);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!comparing || !canvas) return;
    let width = canvas.clientWidth;
    let height = canvas.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextWidth = canvas.clientWidth;
      const nextHeight = canvas.clientHeight;
      if (width === nextWidth && height === nextHeight) return;
      width = nextWidth;
      height = nextHeight;
      requestCamera({ kind: "fit" });
      autoCamera.current = null;
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [comparing, requestCamera]);
  useEffect(() => {
    if (!comparisonRowId || comparing) return;
    setComparisonRowId(null);
    requestCamera({ kind: "fit" });
    autoCamera.current = null;
  }, [comparing, comparisonRowId, requestCamera]);

  const openRow = useCallback((row: CanvasBoard["rows"][number]) => {
    if (row.themePreview) {
      onSelectElement({ type: "theme" });
      return;
    }
    if (row.componentKey) {
      onSelectElement({ type: "component", componentKey: row.componentKey });
      return;
    }
    const pageId = row.pageIds[0];
    if (pageId) onSelectElement({ type: "page", moduleId: row.moduleId, pageId });
  }, [onSelectElement]);

  useEffect(() => {
    if (selectedRow) openRow(selectedRow);
  }, [openRow, selectedRow?.themePreview, selectedRow?.componentKey, selectedRow?.id, selectedRow?.moduleId, selectedRow?.pageIds]);

  useEffect(() => {
    const session = useEditorSession.getState();
    const listed = new Set(Object.keys(lists));
    for (const moduleId of canvasPageListModules(board.rows.filter((row) => !row.componentKey && !row.themePreview).map((row) => row.moduleId), listed)) {
      if (session.pagesOwnerId === moduleId && !session.pagesLoading && !session.pagesError) {
        rememberPages(moduleId, session.pages);
        continue;
      }
      void loadPages(moduleId).catch(() => undefined);
    }
  }, [board.rows, lists, loadPages, rememberPages]);

  const moveRow = useCallback((rowId: string, x: number, y: number) => {
    layoutMode.current = "manual";
    onBoardChange((current) => canvasMoveRow(current, rowId, x, y));
  }, [onBoardChange]);
  const reloadModule = useCallback((moduleId: string) => {
    void loadPages(moduleId).catch(() => undefined);
  }, [loadPages]);
  const removeRow = useCallback((rowId: string) => {
    onBoardChange((current) => canvasRemoveRow(current, rowId));
  }, [onBoardChange]);
  const reselectRow = useCallback(() => {
    if (selectedRow) openRow(selectedRow);
  }, [openRow, selectedRow]);
  useLayoutEffect(() => {
    const previous = previousRows.current;
    if (previous === board.rows) return;
    previousRows.current = board.rows;
    const previousById = new Map(previous.map((row) => [row.id, row]));
    if (board.rows.some((row) => !previousById.has(row.id))) {
      setComparisonRowId(null);
      layoutMode.current = "automatic";
      arrangeRows(debugColumns);
      requestCamera({ kind: "fit" });
      return;
    }
    if (layoutMode.current === "automatic" || cameraRequest?.kind === "fit") return;
    const filled = board.rows.filter((row) =>
      previousById.get(row.id)?.pageIds.length === 0 && row.pageIds.length > 0);
    if (filled.length === 1) requestCamera({ kind: "center", rowId: filled[0]!.id });
  }, [arrangeRows, board.rows, cameraRequest?.kind, debugColumns, requestCamera]);
  useLayoutEffect(() => {
    if (!componentRequest || handledComponentRequest.current === componentRequest) return;
    const row = board.rows.find((item) => item.componentKey === componentRequest.key);
    if (!row) return;
    handledComponentRequest.current = componentRequest;
    if (selectedRowId === row.id) openRow(row);
    else setSelectedRowId(row.id);
    requestCamera({ kind: "center", rowId: row.id });
  }, [board.rows, componentRequest, openRow, requestCamera, selectedRowId]);

  useEffect(() => {
    autoCamera.current = null;
  }, [previewKey, viewportHeight, viewportWidth]);
  const emptyModuleIds = board.rows.filter((row) => !row.componentKey && !row.themePreview && row.pageIds.length === 0).map((row) => row.moduleId).join("\0");
  useEffect(() => {
    onBoardChange((current) => canvasKeepFirstPage(current));
  }, [board, onBoardChange]);
  useEffect(() => {
    if (!emptyModuleIds) return;
    onBoardChange((current) => {
      let next = current;
      for (const row of current.rows) {
        if (row.componentKey || row.themePreview || row.pageIds.length > 0) continue;
        const list = lists[row.moduleId];
        const first = list && !list.loading && !list.error ? list.pages.values().next().value?.id : undefined;
        if (!first) continue;
        next = canvasAddPage(next, row.moduleId, first);
      }
      return next;
    });
  }, [emptyModuleIds, lists, onBoardChange]);
  useEffect(() => {
    if (!selectedRowId || board.rows.some((row) => row.id === selectedRowId)) return;
    setSelectedRowId(null);
  }, [board.rows, selectedRowId]);

  if (board.rows.length === 0 && canvasPageModuleIds(modules).length === 0) {
    return (
      <SidebarEmptyState
        className="h-full select-none bg-transparent"
        description={t("This theme has no page modules to show on the canvas.")}
        title={t("No page modules")}
      />
    );
  }

  return (
    <div
      className="relative h-full min-h-0 min-w-0 select-none bg-muted/40"
      ref={canvasRef}
      onPointerCancel={() => {
        canvasPressRef.current = null;
      }}
      onPointerDown={beginCanvasPress}
      onPointerUp={endCanvasPress}
      style={{
        backgroundImage: "radial-gradient(circle, hsl(var(--border)) 1px, transparent 1px)",
        backgroundSize: "20px 20px",
      }}
    >
      <TransformWrapper
        autoAlignment={{ disabled: true }}
        centerOnInit={false}
        doubleClick={{ disabled: true, excluded: canvasControlSelector }}
        limitToBounds={false}
        maxScale={2}
        minScale={0.01}
        panning={{ excluded: [...canvasControlSelector, selectedWindowClass], velocityDisabled: true }}
        wheel={{ excluded: canvasControlSelector }}
      >
        <TransformComponent
          contentStyle={{ display: "flex", flexDirection: "row", flexWrap: "nowrap", width: "max-content", height: "max-content" }}
          wrapperClass="!absolute !inset-0 !h-full !w-full cursor-grab active:cursor-grabbing"
          wrapperStyle={{ width: "100%", height: "100%" }}
        >
          <div
            className="relative"
            style={{
              width: visibleBoard.rows.reduce((width, row) => Math.max(width, row.x + canvasCardWidth), 0) + 32,
              height: visibleBoard.rows.reduce((height, row) => Math.max(height, row.y), 0) + 32,
            }}
          >
            {visibleBoard.rows.map((row) => {
              const option = rowViewports.get(row.id);
              const readOnly = Boolean(option);
              const dimensions = `${option?.viewportWidth ?? viewportWidth} × ${option?.height ?? viewportHeight}`;
              const device = option?.category ?? viewportCategory;
              const deviceLabel = device === "mobile" ? t("Mobile") : device === "tablet" ? t("Tablet") : t("Desktop");
              const sizeLabel = comparing ? `${deviceLabel} · ${dimensions}` : undefined;
              const selectRow = comparing || row.id === selectedRowId ? reselectRow : setSelectedRowId;
              const pageId = row.pageIds[0] ?? null;
              const list = lists[row.moduleId];
              const page = pageId ? list?.pages.get(pageId) : undefined;
              const showComparison = row.id === selectedRowId && comparisonViewports.length > 0 &&
                (comparing || row.componentKey || row.themePreview || page?.path);
              if (row.componentKey) {
                const definition = sectionsByKey.get(row.componentKey);
                if (!definition) return null;
                return (
                  <CanvasComponentCard
                    designWidth={option?.designWidth ?? designWidth}
                    enqueuePreview={enqueuePreview}
                    key={row.id}
                    onHeight={rememberHeight}
                    onMoveRow={moveRow}
                    onRemoveRow={readOnly ? undefined : removeRow}
                    onToggleComparison={showComparison ? toggleComparison : undefined}
                    comparing={comparing}
                    sizeLabel={sizeLabel}
                    previewKey={option?.key ?? previewKey}
                    viewportCategory={option?.category ?? viewportCategory}
                    row={row}
                    section={definition}
                    selected={row.id === selectedRowId}
                    onSelectRow={selectRow}
                    ticket={access.ticket?.ticket}
                    viewportHeight={option?.height ?? viewportHeight}
                    viewportWidth={option?.viewportWidth ?? viewportWidth}
                  />
                );
              }
              return (
                <CanvasCard
                  access={access}
                  themePreview={row.themePreview}
                  key={row.id}
                  list={list}
                  locale={locale}
                  module={modulesById.get(row.moduleId)}
                  moduleId={row.moduleId}
                  onHeight={rememberHeight}
                  onMoveRow={moveRow}
                  onOpenPage={row.id === selectedRowId && !row.themePreview ? onOpenPage : undefined}
                  onReloadModule={reloadModule}
                  onRemoveRow={readOnly ? undefined : removeRow}
                  onToggleComparison={showComparison ? toggleComparison : undefined}
                  comparing={comparing}
                  sizeLabel={sizeLabel}
                  onSelectRow={selectRow}
                  page={page}
                  selected={row.id === selectedRowId}
                  rowId={row.id}
                  x={row.x}
                  y={row.y}
                  site={site}
                  siteId={siteId}
                  themeId={themeId}
                  viewportCategory={option?.category ?? viewportCategory}
                  viewportHeight={option?.height ?? viewportHeight}
                  viewportWidth={option?.designWidth ?? designWidth}
                  deviceWidth={option?.viewportWidth ?? viewportWidth}
                  viewportKey={option?.key ?? previewKey}
                />
              );
            })}
          </div>
        </TransformComponent>
        {openingPosition ? (
          <CanvasOpeningView
            width={openingPosition.componentKey ? componentWindowWidth(viewportWidth) : canvasCardWidth}
            x={openingPosition.x}
            y={openingPosition.y}
          />
        ) : null}
        <CanvasCameraController
          board={visibleBoard}
          comparing={comparing}
          rowViewports={rowViewports}
          heights={heightsRef.current}
          onComplete={completeCameraRequest}
          request={cameraRequest}
          viewportWidth={viewportWidth}
        />
        <CanvasCornerControls
          canArrange={board.rows.length > 0}
          onArrange={() => {
            requestCamera({ kind: "fit" });
            if (comparing) return;
            layoutMode.current = "manual";
            arrangeRows();
          }}
        />
      </TransformWrapper>
    </div>
  );
});

function CanvasCameraController({
  board,
  comparing,
  heights,
  onComplete,
  request,
  rowViewports,
  viewportWidth,
}: {
  board: CanvasBoard;
  comparing: boolean;
  heights: Readonly<Record<string, number>>;
  onComplete: (id: number) => void;
  request: CanvasCameraRequest | null;
  rowViewports: ReadonlyMap<string, ViewportOption>;
  viewportWidth: number;
}) {
  const { instance, setTransform } = useControls();
  const setTransformRef = useRef(setTransform);
  const beforeComparison = useRef<{ x: number; y: number; scale: number } | undefined>(undefined);
  setTransformRef.current = setTransform;
  useLayoutEffect(() => {
    if (!request) return;
    const place = () => {
      const wrapper = instance.wrapperComponent;
      if (!wrapper) return;
      const viewport = { width: wrapper.clientWidth, height: wrapper.clientHeight };
      const dimensions = (row: CanvasBoard["rows"][number]) => ({
        x: row.x,
        y: row.y,
        height: comparing ? canvasCardWidth : heights[row.id] || canvasCardWidth,
        width: row.componentKey ? componentWindowWidth(rowViewports.get(row.id)?.viewportWidth ?? viewportWidth) : canvasCardWidth,
      });
      if (request.kind === "fit") {
        const previous = beforeComparison.current;
        if (comparing && !previous) {
          const { positionX, positionY, scale } = instance.state;
          beforeComparison.current = { x: positionX, y: positionY, scale };
        } else if (!comparing) {
          beforeComparison.current = undefined;
        }
        const view = !comparing && previous ? previous : canvasFitBoardView(viewport, board.rows.map(dimensions));
        if (view) void setTransformRef.current(view.x, view.y, view.scale, comparing || previous ? 0 : 200);
      } else {
        if (!comparing) beforeComparison.current = undefined;
        const row = board.rows.find((item) => item.id === request.rowId);
        if (row) {
          const view = canvasCenteredRowView(viewport, dimensions(row), instance.state.scale);
          void setTransformRef.current(view.x, view.y, view.scale, 200);
        }
      }
      onComplete(request.id);
    };
    if (comparing || beforeComparison.current) {
      place();
      return;
    }
    const frame = requestAnimationFrame(place);
    return () => cancelAnimationFrame(frame);
  }, [board.rows, comparing, heights, instance, onComplete, request, rowViewports, viewportWidth]);
  return null;
}

function CanvasOpeningView({ width: cardWidth, x, y }: { width: number; x: number; y: number }) {
  const { instance, setTransform } = useControls();
  const setTransformRef = useRef(setTransform);
  const interacted = useRef(false);
  setTransformRef.current = setTransform;
  useLayoutEffect(() => {
    if (interacted.current) return;
    let cancelled = false;
    let observer: ResizeObserver | undefined;
    let frame = 0;
    let timer = 0;
    let wrapper: HTMLDivElement | null = null;
    const finish = () => {
      cancelled = true;
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
      if (timer) window.clearTimeout(timer);
    };
    const stopFollowing = () => {
      interacted.current = true;
      finish();
    };
    const place = () => {
      if (cancelled || !wrapper) return;
      const width = wrapper.clientWidth;
      if (width <= 0) return;
      const scale = instance.state.scale > 0 ? instance.state.scale : 1;
      const view = canvasOpeningView(width, { x, y, width: cardWidth }, scale);
      void setTransformRef.current(view.x, view.y, scale, 0);
    };
    const attach = () => {
      if (cancelled) return;
      wrapper = instance.wrapperComponent;
      if (!wrapper) {
        frame = requestAnimationFrame(attach);
        return;
      }
      place();
      observer = new ResizeObserver(place);
      observer.observe(wrapper);
      wrapper.addEventListener("pointerdown", stopFollowing);
      wrapper.addEventListener("wheel", stopFollowing, { passive: true });
      timer = window.setTimeout(finish, 400);
    };
    attach();
    return () => {
      finish();
      wrapper?.removeEventListener("pointerdown", stopFollowing);
      wrapper?.removeEventListener("wheel", stopFollowing);
    };
  }, [cardWidth, instance, x, y]);
  return null;
}

function CanvasCornerControls({
  canArrange,
  onArrange,
}: {
  canArrange: boolean;
  onArrange: () => void;
}) {
  const { zoomIn, zoomOut } = useControls();
  return (
    <div className="absolute right-3 bottom-3 z-10 flex items-center gap-1">
      <TooltipIconButton
        label={msg("Copy URL")}
        onClick={() => {
          const url = canvasDebugUrl(canvasModeUrl(window.location.href, true));
          void copyTextToClipboard(url).then(
            () => toast.success(t("Copied")),
            () => toast.error(t("Copy failed")),
          );
        }}
        size="icon-sm"
      >
        <Copy className="size-4" />
      </TooltipIconButton>
      <TooltipIconButton label="Zoom out" onClick={() => { void zoomOut(); }} size="icon-sm">
        <Minus className="size-4" />
      </TooltipIconButton>
      <TooltipIconButton label="Zoom in" onClick={() => { void zoomIn(); }} size="icon-sm">
        <Plus className="size-4" />
      </TooltipIconButton>
      <TooltipIconButton
        disabled={!canArrange}
        label={msg("Arrange canvas")}
        onClick={onArrange}
        size="icon-sm"
      >
        <LayoutGrid className="size-4" />
      </TooltipIconButton>
    </div>
  );
}

const cardMeasurements = new WeakMap<Element, (height: number) => void>();
let cardResizeObserver: ResizeObserver | undefined;

function useCanvasWindow({
  rowId,
  width,
  x,
  y,
  selected,
  onHeight,
  onMoveRow,
  onSelectRow,
}: {
  rowId: string;
  width?: number;
  x: number;
  y: number;
  selected: boolean;
  onHeight: (rowId: string, height: number) => void;
  onMoveRow: (rowId: string, x: number, y: number) => void;
  onSelectRow: (rowId: string) => void;
}) {
  const articleRef = useRef<HTMLElement>(null);
  const transform = useTransformContext();
  const pressRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    drag?: { x: number; y: number; dx: number; dy: number; moved: boolean };
  } | null>(null);
  const frameRef = useRef(0);

  const cancelFrame = useCallback(() => {
    if (!frameRef.current) return;
    cancelAnimationFrame(frameRef.current);
    frameRef.current = 0;
  }, []);
  useEffect(() => cancelFrame, [cancelFrame]);

  useEffect(() => {
    const node = articleRef.current;
    if (!node) return;
    const observer = cardResizeObserver ??= new ResizeObserver((entries) => {
      for (const entry of entries) {
        const measurement = cardMeasurements.get(entry.target);
        if (measurement) {
          const height = entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight;
          measurement(Math.round(height));
        }
      }
    });
    cardMeasurements.set(node, (height) => onHeight(rowId, height));
    observer.observe(node, { box: "border-box" });
    return () => {
      observer.unobserve(node);
      cardMeasurements.delete(node);
    };
  }, [onHeight, rowId]);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || pressRef.current?.drag) return;
    if (event.target instanceof Element && event.target.closest(canvasControlTargets)) return;
    pressRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      drag: selected ? { x, y, dx: 0, dy: 0, moved: false } : undefined,
    };
    if (selected) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const press = pressRef.current;
    if (!press?.drag || press.pointerId !== event.pointerId) return;
    const { drag } = press;
    const dx = event.clientX - press.clientX;
    const dy = event.clientY - press.clientY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;

    const { scale } = transform.state;
    drag.moved = true;
    drag.dx = dx / (scale > 0 ? scale : 1);
    drag.dy = dy / (scale > 0 ? scale : 1);
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const node = articleRef.current;
      if (!node) return;
      node.style.zIndex = "20";
      node.style.willChange = "transform";
      node.style.transform = `translate(${drag.dx}px, ${drag.dy}px)`;
    });
  };

  const finishPress = (event: ReactPointerEvent<HTMLElement>) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    pressRef.current = null;
    const released = event.type === "pointerup";
    const { drag } = press;
    if (released && !drag?.moved && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) < 4) {
      onSelectRow(rowId);
    }
    if (!drag) return;

    cancelFrame();
    const { style } = event.currentTarget;
    style.transform = "";
    style.willChange = "";
    style.zIndex = "";
    if (released && drag.moved) {
      const nextX = drag.x + drag.dx;
      const nextY = drag.y + drag.dy;
      style.left = `${Math.round(nextX)}px`;
      style.top = `${Math.round(nextY)}px`;
      onMoveRow(rowId, nextX, nextY);
    }
  };

  return {
    ref: articleRef,
    "data-canvas-row": rowId,
    className: cn(
      "absolute flex flex-col overflow-hidden rounded-xl border bg-background",
      selected ? [selectedWindowClass, "z-10 cursor-grab touch-none border-primary ring-2 ring-primary active:cursor-grabbing"] : "cursor-pointer",
    ),
    style: { left: x, top: y, width: width ?? canvasCardWidth },
    onDragStart: (event: React.DragEvent<HTMLElement>) => event.preventDefault(),
    onLostPointerCapture: finishPress,
    onPointerCancel: finishPress,
    onPointerDown,
    onPointerMove,
    onPointerUp: finishPress,
  };
}

const previewVisibility = new WeakMap<Element, (visible: boolean) => void>();
let previewObserver: IntersectionObserver | undefined;

function useCanvasPreviewVisibility(articleRef: RefObject<HTMLElement | null>, once = false) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    const observer = previewObserver ??= new IntersectionObserver((entries) => {
      for (const entry of entries) previewVisibility.get(entry.target)?.(entry.isIntersecting);
    }, { rootMargin: "240px" });
    previewVisibility.set(article, (intersecting) => {
      if (once && !intersecting) return;
      setVisible(intersecting);
      if (once) {
        observer.unobserve(article);
        previewVisibility.delete(article);
      }
    });
    observer.observe(article);
    return () => {
      observer.unobserve(article);
      previewVisibility.delete(article);
    };
  }, [articleRef, once]);
  return visible;
}

const CanvasComponentCard = memo(function CanvasComponentCard({
  designWidth,
  enqueuePreview,
  onHeight,
  onMoveRow,
  onRemoveRow,
  onToggleComparison,
  comparing,
  sizeLabel,
  previewKey,
  viewportCategory,
  row,
  section,
  selected,
  onSelectRow,
  ticket,
  viewportHeight,
  viewportWidth,
}: {
  designWidth: number;
  enqueuePreview: EnqueueCanvasPreview;
  onHeight: (rowId: string, height: number) => void;
  onMoveRow: (rowId: string, x: number, y: number) => void;
  onRemoveRow?: (rowId: string) => void;
  onToggleComparison?: () => void;
  comparing: boolean;
  sizeLabel?: string;
  previewKey: string;
  viewportCategory: ThemeViewportCategory;
  row: CanvasBoard["rows"][number];
  section: SectionDefinition;
  selected: boolean;
  onSelectRow: (rowId: string) => void;
  ticket?: string;
  viewportHeight: number;
  viewportWidth: number;
}) {
  const uiText = useUiText();
  const sectionInstance = useEditorContentDraft((state) => state.canvasPreviewSections[section.key]);
  const [refreshToken, setRefreshToken] = useState(0);
  const width = componentWindowWidth(viewportWidth);
  const windowProps = useCanvasWindow({ rowId: row.id, width, x: row.x, y: row.y, selected, onHeight, onMoveRow, onSelectRow });
  const seen = useCanvasPreviewVisibility(windowProps.ref, true);
  const showPreview = comparing || selected || seen;
  const placeholderHeight = ticket && designWidth > 0
    ? Math.ceil(sectionPreviewFallbackHeight * (width - 2) / designWidth)
    : sectionPreviewFallbackHeight;
  return (
    <article {...windowProps}>
      <CanvasWindowHeader
        sizeLabel={sizeLabel}
        description={section.agentDescription ? `${section.key} - ${uiText(section.agentDescription)}` : section.key}
        icon={<PageSwitchMedia label={uiText(section.label)} />}
        title={uiText(section.label)}
        actions={
          <>
            {onToggleComparison ? <CanvasCompareButton comparing={comparing} onClick={onToggleComparison} /> : null}
            <TooltipIconButton
              label={msg("Refresh preview")}
              onClick={(event) => {
                event.stopPropagation();
                setRefreshToken((token) => token + 1);
              }}
              size="icon-xs"
              variant="ghost"
            >
              <RefreshCw className="size-4" />
            </TooltipIconButton>
            {onRemoveRow ? (
              <TooltipIconButton
                label={msg("Remove component")}
                onClick={(event) => {
                  event.stopPropagation();
                  onRemoveRow(row.id);
                }}
                size="icon-xs"
                variant="ghost"
              >
                <X className="size-4" />
              </TooltipIconButton>
            ) : null}
          </>
        }
      />
      {showPreview ? (
        <ComponentPreview
          bare
          designWidth={designWidth}
          enqueuePreview={enqueuePreview}
          prioritized={selected}
          previewKey={previewKey}
          viewportCategory={viewportCategory}
          refreshKey={refreshToken}
          section={section}
          sectionInstance={sectionInstance}
          sectionCount={0}
          slotAvailable={false}
          ticket={ticket}
          viewportHeight={viewportHeight}
          viewportWidth={viewportWidth}
        />
      ) : <div aria-hidden className="bg-muted" style={{ height: placeholderHeight }} />}
    </article>
  );
});

const CanvasCard = memo(function CanvasCard({
  access,
  themePreview = false,
  list,
  locale,
  module,
  moduleId,
  onHeight,
  onMoveRow,
  onOpenPage,
  onReloadModule,
  onRemoveRow,
  onToggleComparison,
  comparing,
  sizeLabel,
  onSelectRow,
  page,
  rowId,
  selected,
  site,
  siteId,
  themeId,
  deviceWidth,
  viewportKey,
  viewportCategory,
  viewportHeight,
  viewportWidth,
  x,
  y,
}: {
  access: CanvasEditorAccess;
  themePreview?: boolean;
  list?: PageList;
  locale?: string;
  module?: EditorModule;
  moduleId: string;
  onHeight: (rowId: string, height: number) => void;
  onMoveRow: (rowId: string, x: number, y: number) => void;
  onOpenPage?: (moduleId: string, pageId: string) => void;
  onReloadModule: (moduleId: string) => void;
  onRemoveRow?: (rowId: string) => void;
  onToggleComparison?: () => void;
  comparing: boolean;
  sizeLabel?: string;
  onSelectRow: (rowId: string) => void;
  page?: EditorPage;
  rowId: string;
  selected: boolean;
  site?: CanvasPreviewSite;
  siteId?: string;
  themeId?: string;
  deviceWidth: number;
  viewportKey: string;
  viewportCategory: ThemeViewportCategory;
  viewportHeight: number;
  viewportWidth: number;
  x: number;
  y: number;
}) {
  const windowProps = useCanvasWindow({ rowId, x, y, selected, onHeight, onMoveRow, onSelectRow });
  const visible = useCanvasPreviewVisibility(windowProps.ref);
  const [reloadToken, setReloadToken] = useState(0);
  const templateName = useEditorSession((state) => state.templates.find((item) => item.key === page?.templateKey)?.name);
  const frameKey = `${themePreview ? "theme" : page?.path ?? ""}\0${locale ?? ""}\0${viewportKey}\0${deviceWidth}\0${viewportWidth}\0${viewportHeight}\0${viewportCategory}`;
  const [pageLengthState, setPageLengthState] = useState<{ key: string; height?: number }>({ key: frameKey });
  if (pageLengthState.key !== frameKey) setPageLengthState({ key: frameKey });
  const pageLength = pageLengthState.key === frameKey ? pageLengthState.height : undefined;
  const handlePageLength = useCallback((height: number) => {
    setPageLengthState((current) => current.key === frameKey && current.height === height ? current : { key: frameKey, height });
  }, [frameKey]);
  const awaitingPage = !themePreview && !page && (!list || list.loading);
  const pageLabel = themePreview ? t("Theme style guide") : page
    ? pageSwitchLabel(page)
    : awaitingPage
      ? t("Loading pages")
      : t("No page");
  const moduleLabel = module?.name || t("No module");

  return (
    <article {...windowProps}>
      <CanvasWindowHeader
        sizeLabel={sizeLabel}
        description={themePreview ? t("Theme appearance") : `${moduleLabel} - ${templateName || page?.templateKey || t("No template")}`}
        icon={<PageSwitchMedia label={pageLabel} moduleKey={module?.key} pageId={page?.id} />}
        title={pageLabel}
        actions={
          <>
            {onOpenPage ? (
              <TooltipIconButton
                disabled={!page?.path}
                label={msg("Enter page")}
                onClick={(event) => {
                  event.stopPropagation();
                  if (page?.path) onOpenPage(moduleId, page.id);
                }}
                size="icon-xs"
                variant="ghost"
              >
                <LogIn aria-hidden="true" className="size-4" />
              </TooltipIconButton>
            ) : null}
            {onToggleComparison ? <CanvasCompareButton comparing={comparing} onClick={onToggleComparison} /> : null}
            <TooltipIconButton
              label={themePreview ? msg("Refresh preview") : msg("Refresh page")}
              onClick={(event) => {
                event.stopPropagation();
                if (!themePreview) onReloadModule(moduleId);
                setReloadToken((token) => token + 1);
              }}
              size="icon-xs"
              variant="ghost"
            >
              <RefreshCw className="size-4" />
            </TooltipIconButton>
            {onRemoveRow ? (
              <TooltipIconButton
                label={themePreview ? msg("Remove preview") : msg("Remove page")}
                onClick={(event) => {
                  event.stopPropagation();
                  onRemoveRow(rowId);
                }}
                size="icon-xs"
                variant="ghost"
              >
                <X className="size-4" />
              </TooltipIconButton>
            ) : null}
          </>
        }
      />
      {list?.error && !page ? (
        <div className="space-y-3 p-4">
          <SidebarEmptyState className="py-8" description={t(list.error)} title={t("Pages unavailable")} />
          <Button onClick={() => onReloadModule(moduleId)} size="sm" type="button" variant="outline">{t("Retry")}</Button>
        </div>
      ) : (
        <div
          className="relative overflow-hidden bg-muted"
          style={{ height: canvasFrameSize(viewportWidth, viewportHeight, pageLength).displayHeight }}
        >
          {awaitingPage ? (
            <div className="absolute inset-0 grid place-items-center">
              <Spinner className="size-6" />
            </div>
          ) : (
            <CanvasFrame
              themePreview={themePreview}
              access={access}
              enabled={comparing || visible}
              key={reloadToken}
              frameKey={frameKey}
              locale={locale}
              onPageLength={handlePageLength}
              pageLength={pageLength}
              path={page?.path}
              page={page}
              site={site}
              siteId={siteId}
              themeId={themeId}
              title={pageLabel}
              deviceWidth={deviceWidth}
              viewportKey={viewportKey}
              viewportCategory={viewportCategory}
              viewportHeight={viewportHeight}
              viewportWidth={viewportWidth}
            />
          )}
        </div>
      )}
    </article>
  );
});

function CanvasCompareButton({ comparing, onClick }: { comparing: boolean; onClick: () => void }) {
  return (
    <TooltipIconButton
      label={comparing ? msg("Close size comparison") : msg("Compare sizes")}
      onClick={onClick}
      pressed={comparing}
      size="icon-xs"
      variant="ghost"
    >
      <Columns2 aria-hidden="true" className="size-4" />
    </TooltipIconButton>
  );
}

function CanvasWindowHeader({
  actions,
  description,
  icon,
  sizeLabel,
  title,
}: {
  actions: ReactNode;
  description: string;
  icon: ReactNode;
  sizeLabel?: string;
  title: string;
}) {
  return (
    <div className="flex items-center gap-2 border-b px-2.5 py-2.5">
      {icon}
      <div className="flex min-w-0 flex-1 flex-col leading-none">
        <span className="truncate text-xs font-medium" title={title}>{title}</span>
        <span className="truncate text-[10px] text-muted-foreground" title={description}>{description}</span>
      </div>
      {sizeLabel ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{sizeLabel}</span> : null}
      <div className="flex shrink-0 items-center" onPointerDown={(event) => event.stopPropagation()}>
        {actions}
      </div>
    </div>
  );
}

function componentWindowWidth(viewportWidth: number) {
  return viewportWidth > 0 ? Math.min(canvasCardWidth, viewportWidth + 2) : canvasCardWidth;
}

const CanvasFrame = memo(function CanvasFrame({
  access,
  themePreview = false,
  enabled,
  frameKey,
  locale,
  onPageLength,
  page,
  pageLength,
  path,
  site,
  siteId,
  themeId,
  title,
  deviceWidth,
  viewportKey,
  viewportCategory,
  viewportHeight,
  viewportWidth,
}: {
  access: CanvasEditorAccess;
  themePreview?: boolean;
  enabled: boolean;
  frameKey: string;
  locale?: string;
  onPageLength: (height: number) => void;
  page?: EditorPage;
  pageLength?: number;
  path?: string;
  site?: CanvasPreviewSite;
  siteId?: string;
  themeId?: string;
  title: string;
  deviceWidth: number;
  viewportKey: string;
  viewportCategory: ThemeViewportCategory;
  viewportHeight: number;
  viewportWidth: number;
}) {
  const themeContent = useEditorSession((state) => {
    if (!enabled) return undefined;
    const theme = state.theme;
    if (!theme || theme.id !== themeId) return undefined;
    return theme.contentJson;
  });
  const template = useEditorSession((state) => enabled ? state.templates.find((item) => item.themeId === themeId && item.key === page?.templateKey) : undefined);
  const documentLocale = useEditorSession((state) => state.contentLocale) ?? "";
  const [pageContent, setPageContent] = useState<{ id: string; locale: string; content?: string; error?: boolean }>();
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [readyKey, setReadyKey] = useState("");
  const frame = canvasFrameSize(viewportWidth, viewportHeight, pageLength);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const onPageLengthRef = useRef(onPageLength);
  onPageLengthRef.current = onPageLength;
  const syncRef = useRef(canvasPreviewSync());
  const loadedPage = useRef("");
  const documentId = page?.pageId ?? "";
  const draftSuppliesPage = useEditorContentDraft((state) => enabled && previewDraftSuppliesPage({
    contentLocale: documentLocale,
    draftPage: state.pageJson,
    draftPageId: state.pageId,
    draftPageLocale: state.pageLocale,
    draftStatus: state.status,
    pageId: documentId,
  }));
  const savedPage = pageContent && pageContent.id === documentId && pageContent.locale === documentLocale && !pageContent.error ? pageContent.content : undefined;
  const previewDomains = useMemo(
    () => site?.domains.map((domain) => ({ ...domain, id: domain.host })),
    [site?.domains],
  );
  const requestPath = site && path && previewDomains ? previewEditorPath(path, locale ?? "", previewDomains, cmsPreviewHostname, site) : path;
  const templateKey = page?.templateKey;
  const sources = useEditorContentDraft(useShallow((state) => {
    if (!enabled) return { layout: undefined, template: undefined, page: savedPage };
    return previewDraftSources({
      contentLocale: documentLocale,
      draftIdentity: state.identity,
      draftLayout: state.layoutJson,
      draftPage: state.pageJson,
      draftPageId: state.pageId,
      draftPageLocale: state.pageLocale,
      draftStatus: state.status,
      draftTemplate: state.templateJson,
      pageContent: savedPage,
      pageId: documentId,
      templateContent: template?.contentJson,
      templateId: template?.id,
      templateKey,
      themeContent,
      themeId,
    });
  }));
  const preview = useMemo(() => sources.layout && sources.template && sources.page && templateKey ? readPagePreview({
    pageContent: sources.page,
    pageId: documentId,
    templateContent: sources.template,
    templateKey,
    themeContent: sources.layout,
  }) : undefined, [documentId, sources.layout, sources.page, sources.template, templateKey]);
  const themePayload = useMemo(() => {
    if (!themePreview || !sources.layout) return undefined;
    try {
      return { layout: { contentJson: readDocumentJson(sources.layout) } };
    } catch {
      return undefined;
    }
  }, [sources.layout, themePreview]);
  const pagePayload = useMemo(() => preview && !("error" in preview) && templateKey ? createPagePreviewValue({
    layout: preview.layout,
    page: preview.page,
    pagePath: requestPath,
    template: preview.template,
    templateKey,
  }) : undefined, [preview, requestPath, templateKey]);
  const payload = themePreview ? themePayload : pagePayload;
  const target = themePreview ? canvasThemePreviewTarget : canvasPreviewTarget;
  const previewIdentity = useRef({ layout: "", template: "", page: "", key: "", path: "", id: 0 });
  let signature = "";
  if (payload && sources.layout && sources.template && sources.page && templateKey) {
    const current = previewIdentity.current;
    const nextPath = requestPath ?? "";
    if (current.layout !== sources.layout || current.template !== sources.template || current.page !== sources.page || current.key !== templateKey || current.path !== nextPath) {
      current.layout = sources.layout;
      current.template = sources.template;
      current.page = sources.page;
      current.key = templateKey;
      current.path = nextPath;
      current.id += 1;
    }
    signature = String(current.id);
  }
  if (themePreview && payload && sources.layout) signature = sources.layout;
  const editorUrl = access.ticket && (themePreview || requestPath) && viewportWidth > 0
    ? canvasEditorPreviewUrl(access.ticket.ticket, requestPath ?? "/", {
        viewportId: viewportKey,
        viewportCategory,
        viewportWidth,
        viewportHeight,
        canvasWidth: deviceWidth,
        canvasHeight: viewportHeight,
      }, themePreview)
    : undefined;

  useEffect(() => {
    if (!enabled || !documentId) return;
    if (draftSuppliesPage) {
      loadedPage.current = "";
      return;
    }
    const loadKey = `${documentId}\0${documentLocale}`;
    if (loadedPage.current === loadKey) return;
    let active = true;
    setPageContent({ id: documentId, locale: documentLocale });
    void loadEditorPageDocument(documentId, documentLocale).then((document) => {
      if (!active) return;
      loadedPage.current = loadKey;
      setPageContent({ id: documentId, locale: documentLocale, content: document.contentJson });
    }).catch(() => {
      if (!active) return;
      loadedPage.current = loadKey;
      setPageContent({ id: documentId, locale: documentLocale, error: true });
    });
    return () => {
      active = false;
    };
  }, [documentId, documentLocale, draftSuppliesPage, enabled]);

  useEffect(() => {
    if (!enabled) return;
    if (editorUrl) {
      setFailed(false);
      setUrl((current) => current === editorUrl ? current : editorUrl);
      return;
    }
    if (themePreview || !path || !site || !siteId || !themeId || !access.error || (!savedPage && !draftSuppliesPage)) return;
    let active = true;
    void createThemePreviewUrl({
      siteId,
      themeId,
      path,
      ...(locale ? { locale } : {}),
      site,
    }).then((issued) => {
      if (active) setUrl(issued.url);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [themePreview, access.error, draftSuppliesPage, editorUrl, enabled, locale, path, savedPage, site, siteId, themeId]);

  useEffect(() => {
    syncRef.current = canvasPreviewSync();
    setReadyKey("");
  }, [editorUrl, url]);

  const payloadRef = useRef(payload);
  const signatureRef = useRef(signature);
  payloadRef.current = payload;
  signatureRef.current = signature;

  useEffect(() => {
    const iframe = iframeRef.current;
    const origin = url ? previewOrigin(url) : "";
    if (!iframe || !url || !origin) return;
    const editing = Boolean(editorUrl) && url === editorUrl;
    const post = (revision: number) => {
      const value = payloadRef.current;
      if (!revision || !value) return;
      iframe.contentWindow?.postMessage(previewUpdateMessage({
        revision,
        target,
        value,
      }), origin);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || event.origin !== origin) return;
      const height = canvasPageLength(event.data);
      if (height) {
        onPageLengthRef.current(height);
        setReadyKey(frameKey);
      }
      if (!editing || !signatureRef.current) return;
      const message = event.data as { type?: unknown; version?: unknown; revision?: unknown; initialRevision?: unknown };
      if (message?.version !== 1) return;
      if (message.type === "cms.preview.rendered" && typeof message.revision === "number") {
        const next = canvasPreviewRendered(syncRef.current, { revision: message.revision, signature: signatureRef.current });
        syncRef.current = next.sync;
        post(next.revision);
        return;
      }
      if (message.type !== "cms.preview.ready" && message.type !== "cms.preview.connect") return;
      const next = canvasPreviewAdvance(syncRef.current, {
        signature: signatureRef.current,
        ...(typeof message.initialRevision === "number" ? { shownRevision: message.initialRevision } : {}),
      });
      syncRef.current = next.sync;
      post(next.revision);
    };
    window.addEventListener("message", onMessage);
    const timer = editing ? window.setTimeout(() => {
      iframe.contentWindow?.postMessage({ type: "cms.preview.connect", version: 1, target }, origin);
    }, canvasPreviewRefreshMs) : undefined;
    return () => {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
    };
  }, [editorUrl, frameKey, target, url]);

  useEffect(() => {
    if (!signature || !editorUrl || url !== editorUrl) return;
    const timer = window.setTimeout(() => {
      const iframe = iframeRef.current;
      const origin = url ? previewOrigin(url) : "";
      if (!iframe || !origin) return;
      if (syncRef.current.sentRevision < 1) {
        iframe.contentWindow?.postMessage({ type: "cms.preview.connect", version: 1, target }, origin);
        return;
      }
      const next = canvasPreviewAdvance(syncRef.current, { signature: signatureRef.current });
      syncRef.current = next.sync;
      const value = payloadRef.current;
      if (!next.revision || !value) return;
      iframe.contentWindow?.postMessage(previewUpdateMessage({
        revision: next.revision,
        target,
        value,
      }), origin);
    }, previewDraftPauseMs);
    return () => window.clearTimeout(timer);
  }, [editorUrl, signature, target, url]);

  if (!themePreview && !path) return null;
  if (themePreview && (access.error || (sources.layout && !themePayload))) {
    return <p className="p-4 text-sm text-muted-foreground">{t("The theme preview could not be loaded.")}</p>;
  }
  if (failed || pageContent?.error || (preview && "error" in preview)) {
    return <p className="p-4 text-sm text-muted-foreground">{t("The page preview could not be loaded.")}</p>;
  }
  const loading = readyKey !== frameKey && (enabled || Boolean(url));
  return (
    <>
      {url ? (
        <CanvasPreviewFrame
          editorUrl={editorUrl}
          frameKey={frameKey}
          height={frame.height}
          iframeRef={iframeRef}
          loading={loading}
          onReady={setReadyKey}
          scale={frame.scale}
          title={title}
          url={url}
          width={frame.width}
        />
      ) : null}
      {loading ? (
        <div className="absolute inset-0 grid place-items-center">
          <Spinner className="size-6" />
        </div>
      ) : null}
    </>
  );
});

const CanvasPreviewFrame = memo(function CanvasPreviewFrame({
  editorUrl,
  frameKey,
  height,
  iframeRef,
  loading,
  onReady,
  scale,
  title,
  url,
  width,
}: {
  editorUrl?: string;
  frameKey: string;
  height: number;
  iframeRef: { current: HTMLIFrameElement | null };
  loading: boolean;
  onReady: (frameKey: string) => void;
  scale: number;
  title: string;
  url: string;
  width: number;
}) {
  return (
    <iframe
      className={cn("pointer-events-none absolute top-0 left-0 border-0 bg-background", loading && "opacity-0")}
      key={frameKey}
      onLoad={() => {
        if (!editorUrl) onReady(frameKey);
      }}
      ref={iframeRef}
      scrolling="no"
      src={url}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        transform: `scale(${scale})`,
        transformOrigin: "0 0",
      }}
      tabIndex={-1}
      title={title}
    />
  );
});

function canvasEditorPreviewUrl(ticket: string, path: string, environment: PreviewEnvironmentInput, themePreview: boolean) {
  const url = new URL(createTemplatePreviewUrl(cmsPreviewUrl, window.location.origin, ticket, environment, path));
  if (themePreview) {
    url.searchParams.set("type", "theme");
    url.searchParams.set("key", "theme");
  }
  url.searchParams.set("measure", "page");
  return url.href;
}

function previewOrigin(url: string) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function useCanvasPageLists() {
  const [lists, setLists] = useState<Record<string, PageList>>({});
  const requests = useRef(new Map<string, number>());
  const loadPages = useCallback(async (moduleId: string) => {
    const request = (requests.current.get(moduleId) ?? 0) + 1;
    requests.current.set(moduleId, request);
    setLists((current) => ({
      ...current,
      [moduleId]: { pages: current[moduleId]?.pages ?? new Map(), loading: true },
    }));
    try {
      const pages = await shareModulePageList(moduleId, () => listModulePages(moduleId));
      if (requests.current.get(moduleId) !== request) return pages;
      const byId = new Map(pages.map((page) => [page.id, page]));
      setLists((current) => ({ ...current, [moduleId]: { pages: byId, loading: false } }));
      return pages;
    } catch (error) {
      const message = error instanceof Error ? error.message : msg("Unable to load pages");
      if (requests.current.get(moduleId) === request) {
        setLists((current) => ({
          ...current,
          [moduleId]: { pages: current[moduleId]?.pages ?? new Map(), loading: false, error: message },
        }));
      }
      throw new Error(message);
    }
  }, []);
  const rememberPages = useCallback((moduleId: string, pages: EditorPage[]) => {
    setLists((current) => current[moduleId] ? current : {
      ...current,
      [moduleId]: { pages: new Map(pages.map((page) => [page.id, page])), loading: false },
    });
  }, []);
  return { lists, loadPages, rememberPages };
}
