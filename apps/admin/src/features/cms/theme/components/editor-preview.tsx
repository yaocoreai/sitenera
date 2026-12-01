import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { cn } from "@admin/common/utils/style";
import { previewEditorPath } from "../../site/lib/locale-path";
import { cmsPreviewHostname, cmsPreviewUrl } from "../../site/lib/public-url";
import { useCmsSite } from "../../site/site-state";
import { useWebEditorTicket } from "../hooks/use-web-editor-ticket";
import { loadEditorPageDocument } from "../data/page-document";
import { previewDraftSources, previewStatus, readPagePreview } from "../data/preview-page";
import { modulePageListChanging } from "../editor/lifecycle";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { useEditorSession } from "../store/editor-session";
import {
  appendPreviewEnvironment,
  resolvePreviewFrameGeometry,
  type PreviewEnvironmentInput,
} from "../data/viewport";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { SidebarEmptyState } from "./editor-primitives";
import { type DiyViewport, type ViewportOption } from "./types";
import { cmsModuleKindEntryPage } from "../../contract/module-kind.ts";
import { t, msg } from "@admin/common/i18n";

export const previewDraftPauseMs = 400;
const previewResponseTimeoutMs = 15_000;

type TemplateTarget = { type: "template"; key: string };
type PreviewMessage =
  | { type: "cms.preview.connect"; version: 1; target: TemplateTarget; initialRevision?: number }
  | { type: "cms.preview.ready"; version: 1; target: TemplateTarget; initialRevision: number }
  | { type: "cms.preview.rendered"; version: 1; revision: number }
  | { type: "cms.preview.history"; version: 1; revision: number; direction: "undo" | "redo" }
  | { type: "cms.preview.section.select"; version: 1; revision: number; sectionId: string }
  | { type: "cms.preview.scroll.position"; version: 1; revision: number; requestId: number; top: number; left: number };

function previewRoutePath(path: string | undefined) {
  const raw = path?.trim() ?? "";
  if (!raw || raw.startsWith("//") || raw.includes("?") || raw.includes("#") || raw.includes("\\") || raw.includes("..")) return "/";
  const rooted = raw.startsWith("/") ? raw : `/${raw}`;
  return rooted.length > 1 && rooted.endsWith("/") ? rooted.slice(0, -1) : rooted;
}

export function createTemplatePreviewUrl(previewBaseUrl: string, editorOrigin: string, ticket: string, environment?: PreviewEnvironmentInput, path?: string, kind?: "error") {
  const url = new URL(previewBaseUrl, editorOrigin);
  url.search = "";
  url.searchParams.set("type", "template");
  url.searchParams.set("key", kind === "error" ? errorTemplateKey : "page");
  url.searchParams.set("content", "sections");
  url.searchParams.set("ticket", ticket);
  url.searchParams.set("path", previewRoutePath(path));
  if (kind === "error") url.searchParams.set("kind", "error");
  if (environment) appendPreviewEnvironment(url, environment);
  return url.href;
}

export function createPagePreviewValue(input: {
  layout: unknown;
  page?: unknown;
  pagePath?: string;
  template: unknown;
  templateKey: string;
}) {
  return {
    route: { path: previewRoutePath(input.pagePath), query: {} },
    layout: { contentJson: input.layout },
    template: { templateKey: input.templateKey, contentJson: input.template },
    ...(input.page === undefined ? {} : { page: { contentJson: input.page } }),
  };
}

export function previewUpdateMessage(input: {
  activeSection?: string;
  revision: number;
  target: { type: "template" | "theme"; key: string };
  value: unknown;
}) {
  return {
    type: "cms.preview.update" as const,
    version: 1 as const,
    revision: input.revision,
    target: input.target,
    value: input.value,
    presentation: {
      content: "sections" as const,
      ...(input.activeSection ? { activeSection: input.activeSection } : {}),
    },
  };
}

export function isPreviewMessageSource(event: Pick<MessageEvent, "origin" | "source">, previewOrigin: string, previewWindow: Window | null) {
  return event.origin === previewOrigin && event.source === previewWindow;
}

export function EditorPreview({
  activeSectionId = null,
  addedSectionId,
  revealRequest,
  onHistoryShortcut,
  className,
  onSelectSection,
  viewport,
  viewportError,
  viewportOption,
}: {
  activeSectionId?: string | null;
  addedSectionId?: string | null;
  revealRequest?: number;
  onHistoryShortcut?: (direction: "undo" | "redo") => boolean;
  className?: string;
  onSelectSection?: (sectionId: string) => void;
  viewport: DiyViewport;
  viewportError?: string;
  viewportOption?: ViewportOption;
}) {
  const phase = useEditorSession((state) => state.phase);
  const themeContent = useEditorSession((state) => state.theme?.contentJson);
  const templateContent = useEditorSession((state) => state.templates.find((item) => item.id === state.selectedTemplateId)?.contentJson);
  const templateKey = useEditorSession((state) => state.templates.find((item) => item.id === state.selectedTemplateId)?.key);
  const pageRequired = useEditorSession((state) => cmsModuleKindEntryPage(state.modules.find((item) => item.id === state.selectedModuleId)?.type ?? "") !== "forbidden");
  const errorPreview = templateKey === errorTemplateKey;
  const previewTarget = useMemo<TemplateTarget>(() => ({ type: "template", key: errorPreview ? errorTemplateKey : "page" }), [errorPreview]);
  const pageId = useEditorSession((state) => state.pages.find((item) => item.id === state.selectedPageId)?.pageId);
  const modulePageLoading = useEditorSession((state) => modulePageListChanging(state.pagesLoading, state.pagesOwnerId, state.selectedModuleId));
  const pagesError = useEditorSession((state) => state.pagesError);
  const pagePath = useEditorSession((state) => state.pages.find((item) => item.id === state.selectedPageId)?.path);
  const contentLocale = useEditorSession((state) => state.contentLocale) ?? "";
  const { activeSite } = useCmsSite();
  const requestPath = useMemo(() => previewRequestPath(pagePath, contentLocale, activeSite), [activeSite, contentLocale, pagePath]);
  const access = useWebEditorTicket();
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [pageState, setPageState] = useState<{ pageId: string; locale: string; content?: string; error?: string }>();
  const currentPageState = pageState?.pageId === pageId && pageState?.locale === contentLocale ? pageState : undefined;
  const pageContent = currentPageState?.content;
  const pageError = pageContent ? undefined : currentPageState?.error;
  const themeId = useEditorSession((state) => state.theme?.id);
  const templateId = useEditorSession((state) => state.selectedTemplateId);
  const draftIdentity = useEditorContentDraft((state) => state.identity);
  const draftStatus = useEditorContentDraft((state) => state.status);
  const draftLayout = useEditorContentDraft((state) => state.layoutJson);
  const draftTemplate = useEditorContentDraft((state) => state.templateJson);
  const draftPage = useEditorContentDraft((state) => state.pageJson);
  const draftPageId = useEditorContentDraft((state) => state.pageId);
  const draftPageLocale = useEditorContentDraft((state) => state.pageLocale);
  const previewSources = previewDraftSources({
    contentLocale,
    draftIdentity,
    draftLayout,
    draftPage,
    draftPageId,
    draftPageLocale,
    draftStatus,
    draftTemplate,
    pageContent,
    pageId,
    templateContent,
    templateId,
    templateKey,
    themeContent,
    themeId,
  });
  const previewThemeContent = previewSources.layout;
  const previewTemplateContent = previewSources.template;
  const previewPageContent = previewSources.page;
  const previewPageError = previewPageContent ? undefined : pageError;
  useEffect(() => {
    if (!pageId) return;
    let active = true;
    void loadEditorPageDocument(pageId, contentLocale).then((document) => {
      if (active) setPageState({ pageId, locale: contentLocale, content: document.contentJson });
    }).catch((error: unknown) => {
      if (!active) return;
      const message = error instanceof Error ? error.message : msg("Page content is missing");
      setPageState((current) => ({
        pageId,
        locale: contentLocale,
        ...(current?.pageId === pageId && current.locale === contentLocale && current.content ? { content: current.content } : {}),
        error: message,
      }));
    });
    return () => {
      active = false;
    };
  }, [contentLocale, pageId]);

  const preview = useMemo(() => {
    const read = readPagePreview({
      pageContent: previewPageContent,
      pageId,
      templateContent: previewTemplateContent,
      templateKey,
      themeContent: previewThemeContent,
    });
    if (!read || "error" in read) return read;
    return {
      empty: read.empty,
      sectionCount: read.sectionCount,
      value: createPagePreviewValue({
        layout: read.layout,
        page: read.page,
        pagePath: requestPath,
        template: read.template,
        templateKey: templateKey ?? "",
      }),
    };
  }, [pageId, previewPageContent, previewTemplateContent, previewThemeContent, requestPath, templateKey]);
  const payload = preview && "value" in preview ? preview.value : undefined;
  const previewStamp = useRef({ layout: "", template: "", page: "", path: "", key: "", id: 0 });
  let signature = "";
  if (payload) {
    const current = previewStamp.current;
    const layout = previewThemeContent ?? "";
    const template = previewTemplateContent ?? "";
    const page = previewPageContent ?? "";
    const path = requestPath ?? "";
    const key = templateKey ?? "";
    if (
      current.layout !== layout
      || current.template !== template
      || current.page !== page
      || current.path !== path
      || current.key !== key
    ) {
      current.layout = layout;
      current.template = template;
      current.page = page;
      current.path = path;
      current.key = key;
      current.id += 1;
    }
    signature = String(current.id);
  }
  const previewUrl = useMemo(
    () => access.ticket && viewportOption ? createTemplatePreviewUrl(cmsPreviewUrl, window.location.origin, access.ticket.ticket, {
      viewportId: viewport,
      viewportCategory: viewportOption.category,
      viewportWidth: viewportOption.designWidth,
      viewportHeight: viewportOption.height,
      canvasWidth: viewportOption.viewportWidth,
      canvasHeight: viewportOption.height,
    }, requestPath, errorPreview ? "error" : undefined) : undefined,
    [access.ticket, errorPreview, requestPath, viewport, viewportOption],
  );
  const previewOrigin = useMemo(() => previewUrl ? new URL(previewUrl).origin : undefined, [previewUrl]);
  const pageStillLoading = Boolean(pageId) && !previewPageContent && !previewPageError;
  const previewGate = previewStatus({
    empty: Boolean(preview && "empty" in preview && preview.empty),
    pageError: previewPageError,
    pageId,
    pageLoading: false,
    pagesError,
    modulePageLoading,
    pageRequired,
    phase,
    previewError: preview && "error" in preview ? preview.error : undefined,
    templateContent: previewTemplateContent,
    templateKey,
    themeContent: previewThemeContent,
    viewportError,
    viewportOption,
  });
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      setContainerWidth(rect.width);
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const availableWidth = Math.max(0, containerWidth);
  const designWidth = viewportOption?.designWidth ?? 0;
  const { scale, visibleWidth } = viewportOption
    ? resolvePreviewFrameGeometry({ availableWidth, designWidth, viewportWidth: viewportOption.viewportWidth })
    : { scale: 1, visibleWidth: 0 };
  const isCentering = availableWidth >= visibleWidth && visibleWidth > 0;

  return (
    <section
      className={cn("relative h-full min-h-0 min-w-0 overflow-hidden bg-muted/20 p-4", isCentering ? "flex justify-center" : "block", className)}
      ref={containerRef}
    >
      {previewGate ? (
        <SidebarEmptyState className="border-none bg-transparent py-12" description={t(previewGate.description)} title={t(previewGate.title)} />
      ) : previewUrl && previewOrigin ? (
        <PreviewSurface
          key={previewUrl}
          activeSectionId={activeSectionId}
          addedSectionId={addedSectionId}
          designWidth={designWidth}
          onHistoryShortcut={onHistoryShortcut}
          onSelectSection={onSelectSection}
          origin={previewOrigin}
          payload={pageStillLoading ? undefined : payload}
          revealRequest={revealRequest}
          scale={scale}
          signature={signature}
          target={previewTarget}
          url={previewUrl}
          visibleWidth={visibleWidth}
        />
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
          {access.error ? null : <Spinner className="size-6" />}
          {access.error ? t(access.error) : t("Authorizing preview…")}
        </div>
      )}
    </section>
  );
}

type ScrollPosition = { top: number; left: number };
type PreviewDelivery = {
  revision: number;
  signature: string;
  addedSectionId?: string | null;
  activeSectionId: string | null;
  revealRequest?: number;
  scroll?: ScrollPosition;
};

const PreviewSurface = memo(function PreviewSurface({
  activeSectionId,
  addedSectionId,
  designWidth,
  onHistoryShortcut,
  onSelectSection,
  origin,
  payload,
  revealRequest,
  scale,
  signature,
  target,
  url,
  visibleWidth,
}: {
  activeSectionId: string | null;
  addedSectionId?: string | null;
  designWidth: number;
  onHistoryShortcut?: (direction: "undo" | "redo") => boolean;
  onSelectSection?: (sectionId: string) => void;
  origin: string;
  payload: unknown;
  revealRequest?: number;
  scale: number;
  signature: string;
  target: TemplateTarget;
  url: string;
  visibleWidth: number;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const responseTimer = useRef<number | undefined>(undefined);
  const [renderedRevision, setRenderedRevision] = useState(0);
  const shown = useRef<PreviewDelivery | undefined>(undefined);
  const submitted = useRef<PreviewDelivery | undefined>(undefined);
  const receiveScroll = useRef<((position: ScrollPosition) => void) | undefined>(undefined);
  const nextRevision = useRef(0);
  const revealedSection = useRef<string | null>(null);
  const selection = useRef({ activeSectionId, addedSectionId, onHistoryShortcut, onSelectSection, revealRequest });
  selection.current = { activeSectionId, addedSectionId, onHistoryShortcut, onSelectSection, revealRequest };

  const send = useCallback((message: object) => {
    iframe.current?.contentWindow?.postMessage(message, origin);
  }, [origin]);

  const connect = useCallback(() => {
    send({ type: "cms.preview.connect", version: 1, target });
  }, [send, target]);

  const activate = useCallback((reveal: boolean) => {
    send({
      type: "cms.preview.section.activate",
      version: 1,
      sectionId: selection.current.activeSectionId ?? "",
      reveal,
    });
  }, [send]);

  useEffect(() => {
    const onMessage = (event: MessageEvent<PreviewMessage>) => {
      if (!isPreviewMessageSource(event, origin, iframe.current?.contentWindow ?? null)) return;
      const data = event.data;
      if (!data || typeof data !== "object" || data.version !== 1) return;
      if (data.type === "cms.preview.connect" || data.type === "cms.preview.ready") {
        if (data.target?.type === target.type && data.target?.key === target.key && !data.initialRevision) {
          setReady(true);
          setFailed(false);
        }
        return;
      }
      if (data.type === "cms.preview.rendered") {
        const delivery = submitted.current;
        if (!delivery || delivery.revision !== data.revision) return;
        window.clearTimeout(responseTimer.current);
        setFailed(false);
        const firstRender = !shown.current;
        shown.current = delivery;
        submitted.current = undefined;
        const added = delivery.addedSectionId;
        const revealAdded = Boolean(added && added === selection.current.activeSectionId && added !== revealedSection.current);
        if (revealAdded && added) revealedSection.current = added;
        const reveal = firstRender || revealAdded || delivery.activeSectionId !== selection.current.activeSectionId
          || delivery.revealRequest !== selection.current.revealRequest;
        if (delivery.scroll && !reveal) {
          send({ type: "cms.preview.scroll.restore", version: 1, revision: delivery.revision, ...delivery.scroll });
        }
        activate(reveal);
        setRenderedRevision(delivery.revision);
        return;
      }
      if (data.revision !== shown.current?.revision) return;
      if (data.type === "cms.preview.scroll.position" && data.requestId === nextRevision.current
        && Number.isFinite(data.top) && Number.isFinite(data.left)) {
        receiveScroll.current?.({ top: data.top, left: data.left });
      }
      if (data.type === "cms.preview.section.select" && data.sectionId) selection.current.onSelectSection?.(data.sectionId);
      if (data.type === "cms.preview.history" && (data.direction === "undo" || data.direction === "redo")) {
        selection.current.onHistoryShortcut?.(data.direction);
      }
    };
    window.addEventListener("message", onMessage);
    connect();
    return () => window.removeEventListener("message", onMessage);
  }, [activate, connect, origin, send, target]);

  useEffect(() => {
    if (ready) return;
    const timer = window.setTimeout(() => setFailed(true), previewResponseTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [attempt, ready]);

  useEffect(() => () => window.clearTimeout(responseTimer.current), []);

  useEffect(() => {
    if (!addedSectionId) revealedSection.current = null;
  }, [addedSectionId]);

  useEffect(() => {
    if (shown.current) activate(true);
  }, [activate, activeSectionId, revealRequest]);

  useEffect(() => {
    if (payload === undefined || !ready || failed || submitted.current || shown.current?.signature === signature) return;
    let scrollTimeout: number | undefined;
    const debounce = window.setTimeout(() => {
      const revision = ++nextRevision.current;
      const submit = (scroll?: ScrollPosition) => {
        window.clearTimeout(scrollTimeout);
        receiveScroll.current = undefined;
        const { activeSectionId, addedSectionId, revealRequest } = selection.current;
        submitted.current = { revision, signature, addedSectionId, activeSectionId, revealRequest, scroll };
        responseTimer.current = window.setTimeout(() => setFailed(true), previewResponseTimeoutMs);
        send(previewUpdateMessage({ revision, target, value: payload, activeSection: activeSectionId ?? undefined }));
      };
      if (!shown.current) {
        submit();
        return;
      }
      receiveScroll.current = submit;
      scrollTimeout = window.setTimeout(submit, 350);
      send({
        type: "cms.preview.scroll.read",
        version: 1,
        revision: shown.current.revision,
        requestId: revision,
      });
    }, previewDraftPauseMs);
    return () => {
      window.clearTimeout(debounce);
      window.clearTimeout(scrollTimeout);
      receiveScroll.current = undefined;
    };
  }, [failed, payload, ready, renderedRevision, send, signature, target]);

  const retry = () => {
    window.clearTimeout(responseTimer.current);
    shown.current = undefined;
    submitted.current = undefined;
    setReady(false);
    setRenderedRevision(0);
    setFailed(false);
    setAttempt((current) => current + 1);
  };

  const waiting = renderedRevision === 0 || failed;
  return (
    <div style={{ width: `${visibleWidth}px`, height: "100%", position: "relative", overflow: "hidden" }}>
      <iframe
        aria-hidden={waiting}
        className="block border-0 bg-background shadow-lg outline-1 -outline-offset-1 outline-border"
        key={attempt}
        onLoad={connect}
        ref={iframe}
        src={url}
        style={{
          width: `${designWidth}px`,
          height: scale > 0 && scale < 1 ? `calc(100% / ${scale})` : "100%",
          transform: scale < 1 ? `scale(${scale})` : "none",
          transformOrigin: "left top",
        }}
        tabIndex={waiting ? -1 : undefined}
        title={t("Theme preview")}
      />
      {waiting ? (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background text-sm text-muted-foreground">
          {failed ? (
            <>
              {t("Preview did not respond.")}
              <Button onClick={retry} size="sm" type="button" variant="outline">{t("Try again")}</Button>
            </>
          ) : (
            <>
              <Spinner className="size-6" />
              {t("Loading preview…")}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
});

function previewRequestPath(
  pagePath: string | undefined,
  locale: string,
  site: ReturnType<typeof useCmsSite>["activeSite"],
) {
  if (!pagePath || !site) return pagePath;
  return previewEditorPath(pagePath, locale, site.domains, cmsPreviewHostname, site);
}
