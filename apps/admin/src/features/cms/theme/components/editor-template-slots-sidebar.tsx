import { useCallback, useEffect, useRef, useState } from "react";
import { cmsPreviewUrl } from "../../site/lib/public-url";
import { useWebEditorTicket } from "../hooks/use-web-editor-ticket";
import { useBufferedPreviewFrames } from "./preview-frame-buffer";
import { SidebarHeader } from "./editor-primitives";
import { appendPreviewEnvironment, type PreviewEnvironmentInput } from "../data/viewport";
import { type DiySlot, type ViewportOption } from "./types";
import { t, useUiText, msg } from "@admin/common/i18n";


type TemplateTarget = { type: "template"; key: string };
type PreviewMessage =
  | { type: "cms.preview.connect"; version: 1; target: TemplateTarget }
  | { type: "cms.preview.ready"; version: 1; target: TemplateTarget }
  | { type: "cms.preview.rendered" | "cms.preview.resize"; version: 1; revision: number; width: number; height: number }
  | { type: "cms.preview.slot.select"; version: 1; revision: number; templateKey: string; slot: string; label: string };

export const TEMPLATE_SLOTS_PREVIEW_FALLBACK_HEIGHT = 10;

export function createTemplateSlotsPreviewUrl(
  previewBaseUrl: string,
  editorOrigin: string,
  ticket: string,
  templateKey: string,
  slotId?: DiySlot | null,
  environment?: PreviewEnvironmentInput,
) {
  const url = new URL(previewBaseUrl, editorOrigin);
  url.search = "";
  url.searchParams.set("type", "template");
  url.searchParams.set("key", templateKey);
  url.searchParams.set("content", "slots");
  url.searchParams.set("ticket", ticket);
  if (slotId) url.searchParams.set("slot", slotId);
  if (environment) appendPreviewEnvironment(url, environment);
  return url.href;
}

export function TemplateSlotsSidebar({
  onClose,
  onSelectSlot,
  slotId,
  slotName,
  templateKey,
  viewport,
}: {
  onClose: () => void;
  onSelectSlot: (slot: DiySlot, label?: string) => void;
  slotId?: DiySlot | null;
  slotName?: string;
  templateKey: string;
  viewport?: ViewportOption;
}) {
  const uiText = useUiText();
  const slotText = uiText(slotName ?? slotId ?? "");
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const access = useWebEditorTicket();
  const previewUrl = access.ticket && viewport ? createTemplateSlotsPreviewUrl(
    cmsPreviewUrl,
    window.location.origin,
    access.ticket.ticket,
    templateKey,
    null,
    {
      viewportId: viewport.key,
      viewportCategory: viewport.category,
      viewportWidth: viewport.designWidth,
      viewportHeight: viewport.height,
      canvasWidth: viewport.designWidth,
      canvasHeight: viewport.height,
    },
  ) : undefined;
  const previewOrigin = previewUrl ? new URL(previewUrl).origin : undefined;
  const desiredFrame = previewUrl && viewport ? { identity: previewUrl, url: previewUrl, designWidth: viewport.designWidth } : undefined;
  const buffer = useBufferedPreviewFrames(desiredFrame, TEMPLATE_SLOTS_PREVIEW_FALLBACK_HEIGHT, { releaseInactiveAfterPromote: true });
  const { findFrame, iframeRefs, isActiveFrame, promoteRenderedFrame, setFrameHeight } = buffer;

  const connectPreview = useCallback((frame: number) => {
    if (!previewOrigin) return;
    iframeRefs.current[frame]?.contentWindow?.postMessage(
      { type: "cms.preview.connect", version: 1, target: { type: "template", key: templateKey } },
      previewOrigin,
    );
    iframeRefs.current[frame]?.contentWindow?.postMessage(
      { type: "cms.preview.slot.activate", version: 1, slot: slotId ?? null },
      previewOrigin,
    );
  }, [iframeRefs, previewOrigin, slotId, templateKey]);

  useEffect(() => {
    if (!previewOrigin) return;
    iframeRefs.current.forEach((iframe) => iframe?.contentWindow?.postMessage(
        { type: "cms.preview.slot.activate", version: 1, slot: slotId ?? null },
        previewOrigin,
      ));
  }, [iframeRefs, previewOrigin, slotId]);

  useEffect(() => {
    if (!previewOrigin || !previewUrl) return;
    const onMessage = (event: MessageEvent<PreviewMessage>) => {
      if (event.origin !== previewOrigin) return;
      const frame = findFrame(event.source);
      if (frame < 0) return;
      if (event.data.type === "cms.preview.connect") {
        connectPreview(frame);
        return;
      }
      if (event.data.type === "cms.preview.slot.select") {
        if (!isActiveFrame(frame) || event.data.templateKey !== templateKey || !event.data.slot) return;
        onSelectSlot(event.data.slot, event.data.label);
        return;
      }
      if (
        (event.data.type === "cms.preview.rendered" || event.data.type === "cms.preview.resize")
        && event.data.width > 0 && event.data.height > 0
      ) {
        setFrameHeight(frame, event.data.height);
        if (event.data.type === "cms.preview.rendered") promoteRenderedFrame(frame, previewUrl);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [connectPreview, findFrame, isActiveFrame, onSelectSlot, previewOrigin, previewUrl, promoteRenderedFrame, setFrameHeight, templateKey]);

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setContainerWidth(rect.width);
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const designWidth = buffer.frames[buffer.activeFrame]?.config.designWidth ?? viewport?.designWidth ?? 0;
  const displayWidth = Math.min(containerWidth, designWidth);
  const scale = designWidth > 0 ? displayWidth / designWidth : 1;

  return (
    <aside className="w-full">
      <SidebarHeader
        closeLabel={msg("Close slot preview")}
        description={slotId ? t("Previewing the position of slot [{slot}]", { slot: slotText }) : t("View template slot layout")}
        onClose={onClose}
        title={t("Slot position preview")}
      />
      <div className="p-4 pb-8" ref={containerRef}>
        <div
          className="relative mx-auto w-full overflow-hidden rounded-sm bg-background"
          style={{ height: `${Math.ceil(buffer.activeHeight * scale)}px`, maxWidth: designWidth || undefined }}
        >
          {previewUrl && displayWidth > 0 ? buffer.frames.map((frameState, frame) => frameState ? (
            <iframe
              aria-hidden={frame !== buffer.activeFrame}
              className="absolute left-0 top-0 block rounded-sm border-0 bg-background"
              key={`${frame}-${frameState.requestId}`}
              onLoad={() => connectPreview(frame)}
              ref={(element) => { iframeRefs.current[frame] = element; }}
              scrolling="no"
              src={frameState.config.url}
              style={{
                width: `${frameState.config.designWidth}px`,
                transform: `scale(${Math.min(1, containerWidth / frameState.config.designWidth)})`,
                transformOrigin: "top left",
                height: `${buffer.frameHeights[frame]}px`,
                opacity: frame === buffer.activeFrame ? 1 : 0,
                overflow: "hidden",
                pointerEvents: frame === buffer.activeFrame ? "auto" : "none",
              }}
              tabIndex={frame === buffer.activeFrame ? undefined : -1}
              title={frame === buffer.activeFrame
                ? (slotId ? t("Slot {slot} position preview", { slot: slotText }) : t("Template slot layout preview"))
                : t("Template slot layout preview buffer")}
            />
          ) : null) : (
            <div className="grid h-full place-items-center text-sm text-muted-foreground">
              {access.error ?? (access.ticket ? t("Loading preview…") : t("Authorizing preview…"))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
