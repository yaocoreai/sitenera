import type { ThemeViewportCategory } from "../../contract/viewport.ts";
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Plus, Search } from "lucide-react";
import { Button } from "@admin/common/ui/button";
import { Input } from "@admin/common/ui/input";
import { cmsPreviewUrl } from "../../site/lib/public-url";
import { canPlaceSection, matchesSlotGroups, themeSlotScopeLabel, type SectionDefinition, type SlotDefinition } from "../data/settings";
import { resolvePreviewFrameGeometry } from "../data/viewport";
import type { EnqueueCanvasPreview } from "../canvas/preview-load-queue";
import { useWebEditorTicket } from "../hooks/use-web-editor-ticket";
import { SidebarEmptyState, SidebarHeader } from "./editor-primitives";
import { t, useUiText, msg } from "@admin/common/i18n";


const previewOrigin = new URL(cmsPreviewUrl).origin;

function createSectionPreviewUrl(sectionKey: string, ticket: string, preview: { key: string; category: ThemeViewportCategory; width: number; height: number }) {
  const url = new URL(cmsPreviewUrl);
  url.search = "";
  url.searchParams.set("type", "section");
  url.searchParams.set("key", sectionKey);
  url.searchParams.set("ticket", ticket);
  url.searchParams.set("viewport", preview.key);
  url.searchParams.set("viewportCategory", preview.category);
  url.searchParams.set("vw", String(preview.width));
  url.searchParams.set("vh", String(preview.height));
  return url.href;
}

export const sectionPreviewFallbackHeight = 160;

export const ComponentPreview = memo(function ComponentPreview({
  bare = false,
  designWidth,
  enqueuePreview,
  onAdd,
  prioritized = false,
  keyboardSelected = false,
  previewKey,
  viewportCategory,
  refreshKey = 0,
  section,
  sectionInstance,
  sectionCount,
  slot,
  slotAvailable,
  ticket,
  viewportHeight,
  viewportWidth,
}: {
  bare?: boolean;
  designWidth: number;
  enqueuePreview?: EnqueueCanvasPreview;
  onAdd?: (sectionId: string) => void;
  prioritized?: boolean;
  keyboardSelected?: boolean;
  previewKey: string;
  viewportCategory: ThemeViewportCategory;
  refreshKey?: number;
  section: SectionDefinition;
  sectionInstance?: { id?: string; key: string; setting: Record<string, unknown>; settingBinds?: Record<string, unknown>; messages?: Record<string, unknown> };
  sectionCount: number;
  slot?: SlotDefinition;
  slotAvailable: boolean;
  ticket?: string;
  viewportHeight: number;
  viewportWidth: number;
}) {
  const uiText = useUiText();
  const frameId = useId();
  const src = ticket && designWidth > 0 ? createSectionPreviewUrl(section.key, ticket, { key: previewKey, category: viewportCategory, width: designWidth, height: viewportHeight }) : undefined;
  const frameKey = src ? `${src}\0${refreshKey}` : undefined;
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const submittedSection = useRef("");
  const pendingSection = useRef("");
  const frameReady = useRef(false);
  const mountedFrame = useRef(frameKey);
  const [containerWidth, setContainerWidth] = useState(0);
  const [measurement, setMeasurement] = useState<{ source: string; frameKey: string; height?: number }>();
  const loaded = frameKey !== undefined && measurement?.frameKey === frameKey;
  const height = (measurement?.source === src ? measurement?.height : undefined) ?? sectionPreviewFallbackHeight;
  const availableWidth = containerWidth > 0 ? containerWidth : 0;
  const geometry = availableWidth > 0 && designWidth > 0
    ? resolvePreviewFrameGeometry({ availableWidth, designWidth, viewportWidth })
    : { scale: 1, visibleWidth: 0 };
  const scale = bare && availableWidth > 0 && designWidth > 0
    ? availableWidth / designWidth
    : geometry.scale;
  const visibleWidth = bare && availableWidth > 0
    ? availableWidth
    : geometry.visibleWidth;
  const [admittedFrame, setAdmittedFrame] = useState<string>();
  const pendingLoad = useRef<{ frameKey: string; complete: () => void }>(undefined);
  const loadNow = !enqueuePreview || prioritized || refreshKey > 0;
  const hasGeometry = visibleWidth > 0;
  const showFrame = loadNow || admittedFrame === frameKey;

  useEffect(() => {
    if (!frameKey || !hasGeometry) return;
    if (loadNow) {
      if (enqueuePreview) setAdmittedFrame(frameKey);
      return;
    }
    if (admittedFrame === frameKey) return;
    return enqueuePreview?.((complete) => {
      pendingLoad.current = { frameKey, complete };
      setAdmittedFrame(frameKey);
    });
  }, [enqueuePreview, frameKey, hasGeometry, loadNow]);

  const completeLoad = () => {
    const pending = pendingLoad.current;
    if (!pending || pending.frameKey !== frameKey) return;
    pendingLoad.current = undefined;
    pending.complete();
  };

  const frameHeight = Math.max(height, viewportHeight);

  const sectionValue = useMemo(
    () => sectionInstance?.key === section.key ? JSON.stringify({ section: sectionInstance }) : "",
    [section.key, sectionInstance],
  );
  const submitSection = () => {
    const frame = iframeRef.current;
    if (!frameReady.current || submittedSection.current || !frame?.contentWindow || !src || !sectionValue) return;
    const submission = `${src}\0${sectionValue}`;
    if (pendingSection.current !== submission) return;
    const form = document.createElement("form");
    form.method = "post";
    form.action = src;
    form.target = frame.name;
    form.hidden = true;
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = "preview";
    input.value = sectionValue;
    form.append(input);
    document.body.append(form);
    submittedSection.current = submission;
    pendingSection.current = "";
    frameReady.current = false;
    form.submit();
    form.remove();
  };

  useLayoutEffect(() => {
    if (mountedFrame.current !== frameKey) {
      mountedFrame.current = frameKey;
      frameReady.current = false;
    }
    pendingSection.current = src && sectionValue ? `${src}\0${sectionValue}` : "";
    if (frameReady.current) submitSection();
  }, [frameKey, sectionValue, src]);

  const onSectionPreviewLoad = () => {
    if (!src || !frameKey) return;
    completeLoad();
    setMeasurement((current) => current?.frameKey === frameKey ? current : {
      frameKey,
      source: src,
      height: current?.source === src ? current.height : undefined,
    });
    frameReady.current = true;
    submittedSection.current = "";
    submitSection();
  };

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width > 0) setContainerWidth(width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!src || !frameKey) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== previewOrigin || !event.source || event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { type?: string; version?: number; height?: unknown };
      const height = data?.height;
      if (data?.version !== 1 || data.type !== "cms.preview.resize" || typeof height !== "number" || !Number.isFinite(height) || height <= 0) return;
      completeLoad();
      setMeasurement((current) => current?.frameKey === frameKey && current.height === height ? current : { frameKey, source: src, height });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameKey, src]);

  return (
    <div className={bare ? "relative overflow-hidden bg-muted" : "overflow-hidden rounded-md border bg-muted/5 p-2"}>
      <div className={bare ? "overflow-hidden" : "overflow-hidden rounded-sm border bg-background"} ref={containerRef}>
        {src && visibleWidth > 0 ? (
          <div className="relative overflow-clip" style={{ width: `${visibleWidth}px`, height: `${Math.ceil(height * scale)}px` }}>
            <div
              className="absolute top-0 left-0"
              style={{
                width: `${designWidth}px`,
                height: `${frameHeight}px`,
                transform: scale === 1 ? "none" : `scale(${scale})`,
                transformOrigin: "left top",
                visibility: loaded ? "visible" : "hidden",
              }}
            >
              {showFrame ? <iframe
                key={frameKey}
                className="pointer-events-none block border-0"
                data-section={section.key}
                data-viewport={previewKey}
                inert
                loading={prioritized || refreshKey > 0 ? "eager" : "lazy"}
                ref={iframeRef}
                name={`section-preview-${frameId}`}
                onLoad={onSectionPreviewLoad}
                scrolling="no"
                src={src}
                style={{ width: "100%", height: "100%" }}
                tabIndex={-1}
                title={uiText(section.label)}
              /> : null}
            </div>
            {!loaded ? <div className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">{t("Loading preview…")}</div> : null}
          </div>
        ) : (
          <div className="grid h-40 place-items-center text-xs text-muted-foreground">{src ? t("Loading preview…") : t("Authorizing preview…")}</div>
        )}
      </div>
      {!bare ? <div className="flex items-center justify-between gap-2 pt-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium">{uiText(section.label)}</div>
          <div className="truncate text-[10px] text-muted-foreground">{section.key}</div>
        </div>
        {onAdd ? (
          <Button
            aria-label={t("Add {label}", { label: uiText(section.label) })}
            className="size-6 scroll-mt-16 rounded-sm"
            aria-current={keyboardSelected || undefined}
            disabled={!slotAvailable || (slot ? !canPlaceSection(section, slot, sectionCount) : false)}
            onClick={() => onAdd(section.key)}
            size="icon"
            type="button"
            variant="outline"
          >
            <Plus className="size-4" />
          </Button>
        ) : null}
      </div> : null}
    </div>
  );
});

export function AddComponentSidebar({
  designWidth,
  onAdd,
  onClose,
  previewKey,
  viewportCategory,
  sectionCount,
  sections,
  slot,
  slotAvailable = true,
  viewportHeight,
  viewportWidth,
}: {
  designWidth: number;
  onAdd: (sectionId: string) => void;
  onClose: () => void;
  previewKey: string;
  viewportCategory: ThemeViewportCategory;
  sectionCount: number;
  sections: SectionDefinition[];
  slot?: SlotDefinition;
  slotAvailable?: boolean;
  viewportHeight: number;
  viewportWidth: number;
}) {
  const access = useWebEditorTicket();
  const uiText = useUiText();
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const revealActiveResult = useRef(false);
  const query = search.trim().toLowerCase();
  const availableSections = sections.filter((section) => !slot || matchesSlotGroups(section, slot));
  const filteredSections = availableSections.filter((section) => section.label.toLowerCase().includes(query) || uiText(section.label).toLowerCase().includes(query) || section.key.toLowerCase().includes(query));

  const enabledSections = slotAvailable ? filteredSections.filter((section) => !slot || canPlaceSection(section, slot, sectionCount)) : [];
  const index = Math.min(activeIndex, enabledSections.length - 1);
  const activeSection = enabledSections[index];
  useLayoutEffect(() => {
    if (!revealActiveResult.current) return;
    revealActiveResult.current = false;
    listRef.current?.querySelector('button[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [activeSection?.key, search]);

  return (
    <aside className="w-full" onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      event.preventDefault();
      onClose();
    }}>
      <SidebarHeader
        closeLabel={msg("Close component picker")}
        description={
          slot
            ? [
                `${scopeName(slot.scope)} / ${uiText(slot.label)}`,
                slot.max === undefined ? null : t("Maximum {count}/{max}", { count: sectionCount, max: slot.max }),
                slotAvailable ? null : t("Unavailable at this viewport"),
              ]
                .filter(Boolean)
                .join(" · ")
            : undefined
        }
        onClose={onClose}
        title={t("Add component")}
      />
      <div className="space-y-4 p-4 pb-8">
        <div className="sticky top-0 z-10 bg-background py-2">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={t("Search component name or ID...")}
            autoFocus
            data-component-search
            className="h-8 pl-8"
            onChange={(event) => {
              revealActiveResult.current = true;
              setSearch(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !activeSection) return;
              if (event.key === "Enter") {
                event.preventDefault();
                onAdd(activeSection.key);
              } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const next = (index + (event.key === "ArrowDown" ? 1 : -1) + enabledSections.length) % enabledSections.length;
                if (next === index) return;
                revealActiveResult.current = true;
                setActiveIndex(next);
              }
            }}
            placeholder={t("Search component name or ID...")}
            value={search}
          />
        </div>
        <div className="flex flex-col gap-3" ref={listRef}>
          {filteredSections.map((section) => (
            <div
              className={section === activeSection ? "rounded-md ring-1 ring-ring" : undefined}
              data-component-key={section.key}
              key={section.key}
            >
              <ComponentPreview
                keyboardSelected={section === activeSection}
                designWidth={designWidth}
                onAdd={onAdd}
                previewKey={previewKey}
                viewportCategory={viewportCategory}
                section={section}
                sectionCount={sectionCount}
                slot={slot}
                slotAvailable={slotAvailable}
                ticket={access.ticket?.ticket}
                viewportHeight={viewportHeight}
                viewportWidth={viewportWidth}
              />
            </div>
          ))}
          {filteredSections.length === 0 ? (
            <SidebarEmptyState className="border-none bg-transparent py-12" />
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function scopeName(scope: SlotDefinition["scope"]) {
  return t(themeSlotScopeLabel(scope));
}
