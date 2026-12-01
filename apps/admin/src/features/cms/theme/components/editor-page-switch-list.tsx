import { useEffect, useMemo, useRef, useState } from "react";
import { Boxes, Plus, Repeat, Search } from "lucide-react";
import { t, msg } from "@admin/common/i18n";
import { ObjectSummaryMedia } from "@admin/common/form/object/object-summary-media";
import { Input } from "@admin/common/ui/input";
import { cmsAssetBrowserUrl } from "../../assets/lib/browser-url";
import { cmsAssetColumnThumbnail } from "../../assets/lib/poster-card";
import { useResolvedCmsAssets, useResolvedCmsModuleEntries } from "../../form/resource-context";
import { scheduleTimeout, throttleLatest } from "@admin/common/utils/throttle";
import type { EditorPage } from "../data/template-instances";
import { normalizedPageSearch, orderedPageSwitchPages, pageSwitchBatches, pageSwitchBatchSize, visiblePageSwitchPages } from "../lib/page-switch-window";
import { openThemePreview } from "./editor-preview-open";
import { PreviewWindowButton } from "./editor-preview-window";
import { SidebarEmptyState, TooltipIconButton } from "./editor-primitives";

const pageSwitchSearchIntervalMs = 200;

export type PageSwitchSite = Parameters<typeof openThemePreview>[0]["site"];

export function PageSwitchPicker({
  activeSite,
  activeSiteId = "",
  contentLocale,
  moduleKey,
  onSwitch,
  pages,
  purpose = "switch",
  selectedPageId,
  themeId,
}: {
  activeSite?: PageSwitchSite;
  activeSiteId?: string;
  contentLocale?: string;
  moduleKey?: string;
  onSwitch: (pageId: string) => void;
  pages: readonly EditorPage[];
  purpose?: "add" | "switch";
  selectedPageId: string | null;
  themeId?: string;
}) {
  const [searchDraft, setSearchDraft] = useState("");
  const searchQuery = useThrottledLatest(searchDraft, pageSwitchSearchIntervalMs);
  const filteredPages = useMemo(
    () => orderedPageSwitchPages(pages, searchQuery, selectedPageId),
    [pages, searchQuery, selectedPageId],
  );

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="h-8 pl-8 text-sm"
          onChange={(event) => setSearchDraft(event.target.value)}
          placeholder={t("Search remark, title, path, or id")}
          value={searchDraft}
        />
      </div>
      <PageSwitchList
        activeSite={activeSite}
        activeSiteId={activeSiteId}
        contentLocale={contentLocale}
        moduleKey={moduleKey}
        onSwitch={onSwitch}
        pages={filteredPages}
        purpose={purpose}
        searchQuery={searchQuery}
        selectedPageId={selectedPageId}
        themeId={themeId}
      />
    </div>
  );
}

function PageSwitchList({
  activeSite,
  activeSiteId,
  contentLocale,
  moduleKey,
  onSwitch,
  pages,
  purpose = "switch",
  searchQuery,
  selectedPageId,
  themeId,
}: {
  activeSite?: PageSwitchSite;
  activeSiteId: string;
  contentLocale?: string;
  moduleKey?: string;
  onSwitch: (pageId: string) => void;
  pages: readonly EditorPage[];
  purpose?: "add" | "switch";
  searchQuery: string;
  selectedPageId: string | null;
  themeId?: string;
}) {
  const normalizedQuery = normalizedPageSearch(searchQuery);
  const windowKey = `${moduleKey ?? ""}\0${normalizedQuery}\0${selectedPageId ?? ""}`;
  const [windowKeySeen, setWindowKeySeen] = useState(windowKey);
  const [visibleCount, setVisibleCount] = useState(pageSwitchBatchSize);
  let shownCount = visibleCount;
  if (windowKeySeen !== windowKey) {
    setWindowKeySeen(windowKey);
    setVisibleCount(pageSwitchBatchSize);
    shownCount = pageSwitchBatchSize;
  }
  const shownPages = visiblePageSwitchPages(pages, shownCount);
  const hasMore = shownPages.length < pages.length;
  const sentinelRef = usePageSwitchSentinel(hasMore, shownCount, () => {
    setVisibleCount((count) => count + pageSwitchBatchSize);
  });
  const batches = pageSwitchBatches(shownPages, pageSwitchBatchSize);

  return (
    <div className="flex flex-col gap-2">
      {batches.map((batch) => (
        <PageSwitchBatch
          activeSite={activeSite}
          activeSiteId={activeSiteId}
          contentLocale={contentLocale}
          key={batch.map((page) => page.id).join("\0")}
          moduleKey={moduleKey}
          onSwitch={onSwitch}
          pages={batch}
          purpose={purpose}
          selectedPageId={selectedPageId}
          themeId={themeId}
        />
      ))}
      {hasMore ? <div aria-hidden className="h-px" ref={sentinelRef} /> : null}
      {pages.length === 0 ? (
        <SidebarEmptyState
          className="py-12"
          description={t("No matching pages were found. Try different keywords.")}
          title={t("No pages found")}
        />
      ) : null}
    </div>
  );
}

function PageSwitchBatch({
  activeSite,
  activeSiteId,
  contentLocale,
  moduleKey,
  onSwitch,
  pages,
  purpose = "switch",
  selectedPageId,
  themeId,
}: {
  activeSite?: PageSwitchSite;
  activeSiteId: string;
  contentLocale?: string;
  moduleKey?: string;
  onSwitch: (pageId: string) => void;
  pages: readonly EditorPage[];
  purpose?: "add" | "switch";
  selectedPageId: string | null;
  themeId?: string;
}) {
  const entryRefs = useMemo(
    () => moduleKey ? pages.map((page) => ({ reference: moduleKey, id: page.id })) : [],
    [moduleKey, pages],
  );
  const entryImages = useResolvedCmsModuleEntries(entryRefs);
  const imageAssetIds = [...entryImages.data.values()].flatMap((entry) => entry.image?.assetId ? [entry.image.assetId] : []);
  const resolvedImages = useResolvedCmsAssets(imageAssetIds);
  const imageSrcByAssetId = useMemo(() => {
    const src = new Map<string, string>();
    for (const asset of resolvedImages.data ?? []) {
      if (asset.kind !== "cmsAsset") continue;
      const thumbnail = cmsAssetColumnThumbnail(asset);
      if (!thumbnail) continue;
      src.set(asset.id, cmsAssetBrowserUrl(thumbnail));
    }
    return src;
  }, [resolvedImages.data]);

  return pages.map((page) => {
    const label = pageSwitchLabel(page);
    const imageAssetId = moduleKey ? entryImages.data.get(`${moduleKey}:${page.id}`)?.image?.assetId : undefined;
    const imageSrc = imageAssetId ? imageSrcByAssetId.get(imageAssetId) : undefined;
    return (
      <PageSwitchRow
        activeSite={activeSite}
        activeSiteId={activeSiteId}
        contentLocale={contentLocale}
        imageSrc={imageSrc}
        key={page.id}
        label={label}
        onSwitch={onSwitch}
        page={page}
        purpose={purpose}
        selected={selectedPageId === page.id}
        themeId={themeId}
      />
    );
  });
}

function PageSwitchRow({
  activeSite,
  activeSiteId,
  contentLocale,
  imageSrc,
  label,
  onSwitch,
  page,
  purpose = "switch",
  selected,
  themeId,
}: {
  activeSite?: PageSwitchSite;
  activeSiteId: string;
  contentLocale?: string;
  imageSrc?: string;
  label: string;
  onSwitch: (pageId: string) => void;
  page: EditorPage;
  purpose?: "add" | "switch";
  selected: boolean;
  themeId?: string;
}) {
  const adding = purpose === "add";
  return (
    <div
      className={`flex w-full items-center gap-3 rounded border p-3 text-left transition-colors ${selected ? "border-primary/80 bg-primary/5" : "hover:border-primary/30 hover:bg-accent"}`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <ObjectSummaryMedia
          fallbackAlt={label}
          icon={<Boxes className="size-4" />}
          image={imageSrc ? { src: imageSrc, alt: label } : undefined}
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="truncate text-sm font-medium" title={label}>{label}</div>
          <div className="truncate text-[11px] text-muted-foreground" title={page.path}>{page.path}</div>
        </div>
      </div>
      <div className="flex items-center gap-1">
        <TooltipIconButton
          className="cursor-pointer"
          disabled={!adding && selected}
          label={adding ? msg("Add page") : msg("Switch to this page")}
          onClick={() => onSwitch(page.id)}
        >
          {adding ? <Plus className="size-3.5" /> : <Repeat className="size-3.5" />}
        </TooltipIconButton>
        <PreviewWindowButton
          disabled={!activeSite || !activeSiteId || !themeId || !page.path}
          onOpen={() => {
            if (!activeSite || !activeSiteId || !themeId || !page.path) return;
            openThemePreview({
              siteId: activeSiteId,
              themeId,
              path: page.path,
              locale: contentLocale || activeSite.defaultLocale,
              site: activeSite,
            });
          }}
        />
      </div>
    </div>
  );
}

function usePageSwitchSentinel(enabled: boolean, version: number, onVisible: () => void) {
  const onVisibleRef = useRef(onVisible);
  onVisibleRef.current = onVisible;
  const [node, setNode] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!enabled || !node) return;
    const root = node.closest("[data-page-switch-scroll], [data-slot='scroll-area-viewport'], [data-slot='sheet-content']");
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onVisibleRef.current();
    }, { root: root instanceof Element ? root : null });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, node, version]);

  return setNode;
}

function useThrottledLatest(value: string, intervalMs: number) {
  const [throttled, setThrottled] = useState(value);
  const throttleRef = useRef<ReturnType<typeof throttleLatest<string>> | null>(null);
  if (throttleRef.current === null) throttleRef.current = throttleLatest(intervalMs, setThrottled, scheduleTimeout);
  useEffect(() => {
    const throttle = throttleRef.current;
    return () => throttle?.cancel();
  }, []);
  useEffect(() => {
    if (value === throttled) {
      throttleRef.current?.cancel();
      return;
    }
    throttleRef.current?.submit(value);
  }, [intervalMs, throttled, value]);
  return throttled;
}

export function pageSwitchLabel(page: EditorPage) {
  return page.remark || (page.title === page.path ? "" : page.title) || page.id;
}

export function PageSwitchMedia({
  label,
  moduleKey,
  pageId,
}: {
  label: string;
  moduleKey?: string;
  pageId?: string;
}) {
  const entryRefs = useMemo(
    () => moduleKey && pageId ? [{ reference: moduleKey, id: pageId }] : [],
    [moduleKey, pageId],
  );
  const entryImages = useResolvedCmsModuleEntries(entryRefs);
  const imageAssetId = moduleKey && pageId ? entryImages.data.get(`${moduleKey}:${pageId}`)?.image?.assetId : undefined;
  const resolvedImages = useResolvedCmsAssets(imageAssetId ? [imageAssetId] : []);
  const asset = resolvedImages.data?.find((item) => item.kind === "cmsAsset" && item.id === imageAssetId);
  const thumbnail = asset && asset.kind === "cmsAsset" ? cmsAssetColumnThumbnail(asset) : undefined;
  const imageSrc = thumbnail ? cmsAssetBrowserUrl(thumbnail) : undefined;
  return (
    <ObjectSummaryMedia
      className="size-6"
      fallbackAlt={label}
      icon={<Boxes className="size-3.5" />}
      image={imageSrc ? { src: imageSrc, alt: label } : undefined}
    />
  );
}
