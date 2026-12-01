import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Maximize2, MessageCircle, Minimize2, X } from "lucide-react";

import { t } from "@admin/common/i18n";
import type { AdminShellIdentity } from "@admin/common/shell/shell";
import { ShellIdentityVisual } from "@admin/common/shell/shell-visual";
import { Button } from "@admin/common/ui/button";
import { observeVisibleViewport } from "@admin/common/ui/visible-viewport";
import { cn } from "@admin/common/utils/style";

const storageKey = "sitenera.admin.assistant.dock";
const edge = 16;
const windowGap = 12;
const launcherSizeRem = 2.75;
const launcherSize = `${launcherSizeRem}rem`;
const defaultInsets = { top: edge, right: edge, bottom: edge, left: edge };
const safeAreaPadding = `max(${edge}px, env(safe-area-inset-top)) max(${edge}px, env(safe-area-inset-right)) max(${edge}px, env(safe-area-inset-bottom)) max(${edge}px, env(safe-area-inset-left))`;
type Dock = { side: "left" | "right"; bottom: number };
type Drag = { left: number; bottom: number };
type Popup = {
  open: boolean;
  id: string;
  closeLabel: string;
  onClose: () => void;
  content: ReactNode;
  headerAction: ReactNode;
  identity: Pick<AdminShellIdentity, "title" | "visual">;
  mark?: string;
};

export function readAssistantOpen(key: string | undefined): boolean {
  if (!key) return false;
  try {
    return window.sessionStorage.getItem(`${key}:open`) === "true";
  } catch {
    return false;
  }
}

export function storeAssistantOpen(key: string | undefined, open: boolean) {
  if (!key) return;
  try {
    if (open) window.sessionStorage.setItem(`${key}:open`, "true");
    else window.sessionStorage.removeItem(`${key}:open`);
  } catch {}
}

export function readAssistantDock(): Dock {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null") as
      { side?: unknown; bottom?: unknown } | null;
    if (stored && (stored.side === "left" || stored.side === "right") &&
      typeof stored.bottom === "number" && Number.isFinite(stored.bottom) && stored.bottom >= edge) {
      return { side: stored.side, bottom: stored.bottom };
    }
  } catch {}
  return { side: "right", bottom: edge };
}

export function AssistantLayer({ host, children }: { host: HTMLElement | null; children: (container: HTMLElement) => ReactNode }) {
  const fallback = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [layer] = useState(() => {
    const element = document.createElement("div");
    element.dataset.slot = "assistant-layer";
    element.className = "pointer-events-none fixed inset-0 z-[120] m-0 size-full max-h-none max-w-none overflow-visible border-0 bg-transparent p-0";
    element.setAttribute("popover", "manual");
    return element;
  });
  useLayoutEffect(() => {
    const target = host ?? fallback.current;
    if (!target || layer.parentElement === target) return;
    target.append(layer);
    layer.showPopover?.();
    setReady(true);
  }, [host, layer]);
  useLayoutEffect(() => () => layer.remove(), [layer]);

  return (
    <div ref={fallback} className="contents">
      {ready && createPortal(children(layer), layer)}
    </div>
  );
}

export function AssistantLauncher({ label, dock, onDockChange, onOpen, buttonRef, popup, expanded, onToggleExpanded }: {
  label: string;
  dock: Dock;
  onDockChange: (dock: Dock) => void;
  onOpen: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  popup: Popup;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const origin = useRef<{ pointerId: number; x: number; y: number; rect: DOMRect } | null>(null);
  const moved = useRef(false);
  const safeArea = useRef<HTMLSpanElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [viewport, setViewport] = useState({ left: 0, bottom: 0, width: 0, height: 0, size: launcherSizeRem * 16, insets: defaultInsets });
  const bindPopup = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const probe = safeArea.current;
    const update = () => {
      const view = window.visualViewport;
      const height = view?.height || window.innerHeight;
      const padding = probe && getComputedStyle(probe);
      setViewport({
        left: view?.offsetLeft ?? 0,
        bottom: Math.max(0, window.innerHeight - (view?.offsetTop ?? 0) - height),
        width: view?.width || window.innerWidth,
        height,
        size: Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * launcherSizeRem,
        insets: padding ? {
          top: Number.parseFloat(padding.paddingTop) || edge,
          right: Number.parseFloat(padding.paddingRight) || edge,
          bottom: Number.parseFloat(padding.paddingBottom) || edge,
          left: Number.parseFloat(padding.paddingLeft) || edge,
        } : defaultInsets,
      });
    };
    const stopViewport = observeVisibleViewport(element, update);
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (probe) observer.observe(probe, { box: "border-box" });
    return () => {
      stopViewport?.();
      observer.disconnect();
    };
  }, []);

  function dragAt(event: PointerEvent<HTMLButtonElement>, start: NonNullable<typeof origin.current>) {
    const view = window.visualViewport;
    const viewportLeft = view?.offsetLeft ?? 0;
    const viewportTop = view?.offsetTop ?? 0;
    const width = view?.width ?? window.innerWidth;
    const height = view?.height ?? window.innerHeight;
    const viewportBottom = Math.max(0, window.innerHeight - viewportTop - height);
    const { insets } = viewport;
    const left = viewportLeft + Math.min(
      Math.max(insets.left, width - start.rect.width - insets.right),
      Math.max(insets.left, start.rect.left + event.clientX - start.x - viewportLeft),
    );
    const bottom = Math.min(
      Math.max(0, height - start.rect.height - insets.top),
      Math.max(insets.bottom, window.innerHeight - start.rect.bottom - (event.clientY - start.y) - viewportBottom),
    );
    return {
      left,
      bottom: viewportBottom + bottom,
      dock: { side: left + start.rect.width / 2 < viewportLeft + width / 2 ? "left" : "right", bottom: Math.max(edge, bottom) } satisfies Dock,
    };
  }

  function cancelDrag(pointerId: number) {
    if (origin.current?.pointerId !== pointerId) return;
    origin.current = null;
    setDrag(null);
  }

  const placementClass = cn(
    "fixed z-40",
    !drag && "transition-[left,bottom] duration-200 ease-out motion-reduce:transition-none",
  );
  const position = {
    width: launcherSize,
    height: launcherSize,
    left: drag?.left ?? (dock.side === "left"
      ? "calc(var(--visible-viewport-left, 0px) + max(16px, env(safe-area-inset-left)))"
      : `calc(100% - var(--visible-viewport-right, 0px) - ${launcherSize} - max(16px, env(safe-area-inset-right)))`),
    bottom: drag?.bottom ?? `calc(var(--visible-viewport-bottom, 0px) + min(max(${dock.bottom}px, env(safe-area-inset-bottom)), max(0px, var(--visible-viewport-height, 100dvh) - ${launcherSize} - max(16px, env(safe-area-inset-top)))))`,
  };
  const button = (
    <Button
      ref={buttonRef}
      type="button"
      aria-label={popup.open ? popup.closeLabel : label}
      aria-controls={popup.open ? popup.id : undefined}
      aria-expanded={popup.open}
      title={popup.open ? popup.closeLabel : label}
      data-slot="assistant-launcher"
      size="icon"
      className={cn(
        "pointer-events-auto relative size-full touch-none select-none rounded-full shadow-lg shadow-primary/25",
        drag ? "cursor-grabbing" : "cursor-grab",
      )}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        moved.current = false;
        origin.current = {
          pointerId: event.pointerId, x: event.clientX, y: event.clientY,
          rect: event.currentTarget.getBoundingClientRect(),
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = origin.current;
        if (!start || start.pointerId !== event.pointerId) return;
        if (!moved.current && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return;
        moved.current = true;
        const { left, bottom } = dragAt(event, start);
        setDrag({ left, bottom });
      }}
      onPointerUp={(event) => {
        const start = origin.current;
        if (!start || start.pointerId !== event.pointerId) return;
        cancelDrag(event.pointerId);
        if (!moved.current) return;
        const next = dragAt(event, start).dock;
        onDockChange(next);
        try {
          window.sessionStorage.setItem(storageKey, JSON.stringify(next));
        } catch {}
      }}
      onPointerCancel={(event) => cancelDrag(event.pointerId)}
      onLostPointerCapture={(event) => cancelDrag(event.pointerId)}
      onClick={(event) => {
        if (event.detail > 0 && moved.current) {
          moved.current = false;
          return;
        }
        if (popup.open) popup.onClose();
        else onOpen();
      }}
    >
      {popup.open ? <X className="size-4" aria-hidden="true" /> : <MessageCircle className="size-4" aria-hidden="true" />}
    </Button>
  );

  const { size, height, left, width, insets } = viewport;
  const bottom = drag ? drag.bottom - viewport.bottom : Math.min(Math.max(dock.bottom, insets.bottom), Math.max(0, height - size - insets.top));
  const above = height - bottom - size - windowGap - insets.top;
  const below = bottom - windowGap - insets.bottom;
  const opensBelow = below > above;
  const availableHeight = Math.max(0, opensBelow ? below : above);
  const availableWidth = Math.max(0, width - insets.left - insets.right);
  const rem = size / launcherSizeRem;
  const compactWidth = 25 * rem;
  const compactHeight = availableWidth <= compactWidth ? availableHeight * 0.8 : availableHeight;
  const windowWidth = Math.min(expanded ? 48 * rem : compactWidth, availableWidth);
  const windowHeight = expanded ? availableHeight : Math.min(36 * rem, compactHeight);
  const dragLeft = drag ? Math.min(
    left + width - windowWidth - insets.right,
    Math.max(left + insets.left, drag.left + size / 2 < left + width / 2 ? drag.left : drag.left + size - windowWidth),
  ) - drag.left : undefined;

  const resizeLabel = expanded ? t("Restore chat window") : t("Enlarge chat window");

  return (
    <div ref={bindPopup} className={cn("pointer-events-none", placementClass)} style={position}>
      <span ref={safeArea} aria-hidden="true" className="invisible absolute" style={{ padding: safeAreaPadding }} />
      {popup.open && (
        <section
          id={popup.id}
          aria-label={label}
          data-slot="assistant-popup"
          className={cn(
            "pointer-events-auto absolute flex min-h-0 flex-col overflow-hidden rounded-lg border bg-background text-sm text-foreground shadow-[0_20px_60px_-12px_rgb(0_0_0/0.28)]",
            opensBelow ? "top-full" : "bottom-full",
          )}
          style={{
            width: windowWidth,
            height: windowHeight,
            ...(opensBelow ? { marginTop: windowGap } : { marginBottom: windowGap }),
            ...(dragLeft !== undefined ? { left: dragLeft } : dock.side === "left" ? { left: 0 } : { right: 0 }),
          }}
        >
          <header className="flex shrink-0 items-center gap-3 bg-primary py-3 ps-4 pe-6 text-primary-foreground">
            <ShellIdentityVisual visual={popup.identity.visual} mark={popup.mark} />
            <div className="min-w-0 flex-1 leading-tight">
              <h2 className="truncate font-semibold">{popup.identity.title}</h2>
              <p className="mt-0.5 truncate text-xs text-primary-foreground/80">{label}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {popup.headerAction}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="rounded-lg hover:bg-primary-foreground/15 hover:text-primary-foreground"
                aria-label={resizeLabel}
                title={resizeLabel}
                onClick={onToggleExpanded}
              >
                {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
              </Button>
            </div>
          </header>
          {popup.content}
        </section>
      )}
      {button}
    </div>
  );
}
