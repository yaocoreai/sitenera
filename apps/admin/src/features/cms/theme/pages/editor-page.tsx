import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { templateRendersLayoutSlots } from "../../contract/manifest.ts";
import { t, msg } from "@admin/common/i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { Monitor, MonitorUp, Smartphone, Tablet } from "lucide-react";
import { cn } from "@admin/common/utils/style";
import { ScrollArea } from "@admin/common/ui/scroll-area";
import { TooltipProvider } from "@admin/common/ui/tooltip";
import { AccessPageGuard } from "@admin/common/access";
import { usePageAgent, type PageActionResult } from "@admin/common/agent/runtime";
import { FormDraftGuardContext } from "@admin/common/form/agent";
import { languageOptionsForCodes } from "@admin/common/utils/languages";
import { cmsSiteQueryKey, useCmsSite } from "../../site/site-state";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { EditorInitOverlay } from "../components/editor-init";
import { EditorThemeTexts } from "../components/editor-theme-text";
import { SidebarEmptyState } from "../components/editor-primitives";
import { EditorPageNavigation, useEditorPageNavigation } from "../components/editor-page-navigation";
import { EditorPreview } from "../components/editor-preview";
import { EditorCanvas, type CanvasElementSelection } from "../components/editor-canvas";
import {
  EditorToolbar,
  type EditorSidebar,
  type EditorSurface,
} from "../components/editor-toolbar";
import { canvasAddAllComponents, canvasAddAllModules, canvasAddThemePreview, canvasAddComponent, canvasClearBoard, canvasFlowRows, canvasInitialBoard, canvasPageModuleIds, canvasPlacePage, canvasRestoreBoard, type CanvasBoard } from "../canvas/board";
import { canvasDebugOptions, canvasModeEnabled, canvasStoredBoardIsEmpty, clearCanvasStoredPages, persistCanvasStoredPages, readCanvasStoredPages, replaceCanvasMode, writeCanvasStoredPages } from "../canvas/session";
import { PageEditorSidebar } from "../components/editor-page-sidebar";
import { PageLocaleSidebar } from "../components/editor-page-locale-sidebar";
import { PageSwitchSidebar } from "../components/editor-page-switch-sidebar";
import { openThemePreview } from "../components/editor-preview-open";
import { useWarmRun } from "../../warm/warm-report";
import { persistEditorLayout, PublishSidebar } from "../components/editor-publish-sidebar";
import { ModuleEditorSidebar } from "../components/editor-module-sidebar";
import { TemplateEditorSidebar } from "../components/editor-template-sidebar";
import { TemplateSlotsSidebar } from "../components/editor-template-slots-sidebar";
import { AddComponentSidebar } from "../components/editor-add-component-sidebar";
import { appliedLayoutContent, LayoutEditorSidebar } from "../components/editor-layout-sidebar";
import { SectionEditorSidebar } from "../components/editor-section-sidebar";
import {
  type DiyViewport,
  type ViewportOption,
} from "../components/types";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { sectionKey } from "../data/slot-navigation";
import { orderPagesForNavigation, pageNavigationTargets } from "../lib/page-switch-window";
import { THEME_MENU_NODE_KEY } from "../lib/theme";
import { draftEditorPaused, draftLocaleMatches, editorClearsSection, editorDocumentPanel, editorTemplateChanged, moduleButtonLabel, modulePageListChanging, publicPreviewUnavailable, selectedEditorDraftIdentity } from "../editor/lifecycle";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { useEditorSession } from "../store/editor-session";
import { canPlaceSection, peekThemeManifest, type SectionDefinition, type SlotDefinition } from "../data/settings";
import type { EditorAgentPanel, ThemeEditorAgentState } from "../agent/context";
import {
  isSlotAvailableAtWidth,
  resolveEditorViewportOption,
  resolveEditorViewportPresets,
  resolveThemeViewportWidth,
} from "../data/viewport";

const emptySectionTypes: SectionDefinition[] = [];

const viewportIcons: Record<string, typeof Monitor> = {
  large: MonitorUp,
  desktop: Monitor,
  tablet: Tablet,
  mobile: Smartphone,
};

export default function ThemeEditorPage() {
  return <AccessPageGuard nodeKey={THEME_MENU_NODE_KEY}><ThemeEditorWorkspace /></AccessPageGuard>;
}

function ThemeEditorWorkspace() {
  const { themeId } = useParams<{ themeId: string }>();
  const { activeSite, activeSiteId, error: siteError, isLoading: sitesLoading } = useCmsSite();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const siteMissing = !sitesLoading && !activeSiteId;
  const phase = useEditorSession((state) => state.phase);
  const themeViewport = useEditorSession((state) => state.themeViewport);
  const initError = useEditorSession((state) => state.error);
  const init = useEditorSession((state) => state.init);
  const modules = useEditorSession((state) => state.modules);
  const selectedModuleId = useEditorSession((state) => state.selectedModuleId);
  const moduleName = useEditorSession((state) => moduleButtonLabel(
    state.modules.find((item) => item.id === state.selectedModuleId),
  ));
  const contentLocale = useEditorSession((state) => state.contentLocale);
  const pages = useEditorSession((state) => state.pages);
  const selectedPageId = useEditorSession((state) => state.selectedPageId);
  const { title: pageName, remark: pageRemark, path: pagePath } = pages.find((page) => page.id === selectedPageId) ?? {};
  const pagesError = useEditorSession((state) => state.pagesError);
  const canNavigatePages = useEditorSession((state) => state.phase === "ready" && !state.pagesLoading && !state.pagesError && state.pagesOwnerId === state.selectedModuleId);
  const orderedPages = useMemo(() => orderPagesForNavigation(pages), [pages]);
  const pageIndex = canNavigatePages ? orderedPages.findIndex((page) => page.id === selectedPageId) : -1;
  const { firstPage, previousPage, nextPage } = pageNavigationTargets(orderedPages, canNavigatePages ? selectedPageId : null);
  const switchPage = useEditorSession((state) => state.switchPage);
  const selectedModuleType = useEditorSession((state) => state.modules.find((item) => item.id === state.selectedModuleId)?.type);
  const selectedTemplateKey = useEditorSession((state) => state.templates.find((item) => item.id === state.selectedTemplateId)?.key);
  const navigationLabel = selectedTemplateKey === errorTemplateKey ? "Template navigation" : "Page navigation";
  const configurableTemplateId = useEditorSession((state) => {
    const current = state.templates.find((item) => item.id === state.selectedTemplateId);
    if (current?.key === errorTemplateKey) return current.id;
    const module = state.modules.find((item) => item.id === state.selectedModuleId);
    if (!module || !cmsModuleKindHasPages(module.type) || !module.defaultTemplateKey) return null;
    return state.templates.find((item) => item.key === module.defaultTemplateKey)?.id ?? null;
  });
  const localeCode = (contentLocale || activeSite?.defaultLocale || "").trim().toLowerCase();
  const localeLabel = localeCode ? languageOptionsForCodes([localeCode])[0]?.label || localeCode : undefined;
  const pageEditable = useEditorSession((state) => {
    const module = state.modules.find((item) => item.id === state.selectedModuleId);
    const templateKey = state.templates.find((item) => item.id === state.selectedTemplateId)?.key;
    return Boolean(module && cmsModuleKindHasPages(module.type) && templateKey !== errorTemplateKey);
  });
  const pageListChanging = useEditorSession((state) => modulePageListChanging(state.pagesLoading, state.pagesOwnerId, state.selectedModuleId));
  const [surface, setSurface] = useState<EditorSurface>(() => canvasModeEnabled(window.location.search) ? "canvas" : "editor");
  const [board, setBoard] = useState<CanvasBoard | null>(null);
  const updateBoard = useCallback((update: (board: CanvasBoard) => CanvasBoard) => {
    setBoard((current) => current ? update(current) : current);
  }, []);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(false);
  const [rightSidebar, setRightSidebar] = useState<EditorSidebar | null>(null);
  const formDrafts = useRef(new Set<() => boolean>());
  const registerFormDraft = useCallback((isUnsaved: () => boolean) => {
    formDrafts.current.add(isUnsaved);
    return () => { formDrafts.current.delete(isUnsaved); };
  }, []);
  const hasUnsubmittedForm = useCallback(() => [...formDrafts.current].some((isUnsaved) => isUnsaved()), []);
  const [canvasModuleTarget, setCanvasModuleTarget] = useState<string | null>(null);
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const navigation = useEditorPageNavigation({ enabled: surface === "editor", selectedSectionId, onSelectedSectionChange: setSelectedSectionId });
  const [locatedSlot, setLocatedSlot] = useState<{ templateKey: string; slot: string; label: string } | null>(null);
  const [componentTarget, setComponentTarget] = useState<{
    sections: SectionDefinition[];
    slot?: SlotDefinition;
    canvas?: boolean;
  } | null>(null);
  const pickerTrigger = useRef<HTMLElement | null>(null);
  const restorePickerFocus = useRef(false);
  const reopenPickerNavigation = useRef(false);
  const [addedSectionId, setAddedSectionId] = useState<string | null>(null);
  const [previewReveal, setPreviewReveal] = useState(0);
  const [navigationReveal, setNavigationReveal] = useState(0);
  const [canvasComponentRequest, setCanvasComponentRequest] = useState<{ key: string }>();
  const [historyRevision, setHistoryRevision] = useState(0);
  const [saveFailure, setSaveFailure] = useState<{ context: string; message: string }>();
  const [saving, setSaving] = useState(false);
  const pageWarm = useWarmRun();
  const saveInProgress = useRef(false);
  const saveContext = useEditorSession((state) => `${surface}:${selectedEditorDraftIdentity(state)}:${state.contentLocale ?? ""}`);
  const saveError = saveFailure?.context === saveContext ? saveFailure.message : undefined;
  const canUndo = useEditorContentDraft((state) => state.history.undo.length > 0);
  const canRedo = useEditorContentDraft((state) => state.history.redo.length > 0);
  const runSave = async (save: () => Promise<void>) => {
    if (saveInProgress.current) return;
    saveInProgress.current = true;
    setSaving(true);
    setSaveFailure(undefined);
    try {
      await save();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : msg("Unable to save content");
      setSaveFailure({ context: saveContext, message });
      toast.error(t(message));
    } finally {
      saveInProgress.current = false;
      setSaving(false);
    }
  };
  const sessionThemeId = useEditorSession((state) => state.theme?.id);
  const draftLayoutDirty = useEditorContentDraft((state) => state.status === "ready" && Boolean(sessionThemeId) && state.identity?.startsWith(`${sessionThemeId}:`) && state.layoutJson !== state.baseline.layout);
  const [viewport, setViewport] = useState<DiyViewport>("desktop");
  const search = window.location.search;
  const canvasDebug = useMemo(() => canvasDebugOptions(search), [search]);
  const [isSmallScreen, setIsSmallScreen] = useState(false);
  const viewportReady = phase === "ready";
  const viewportOptions = useMemo<ViewportOption[]>(
    () =>
      viewportReady
        ? resolveEditorViewportPresets(themeViewport).map((preset) => ({
            ...preset,
            icon: viewportIcons[preset.key] ?? Monitor,
            width: `${preset.width}px`,
            viewportWidth: preset.width,
            designWidth: resolveThemeViewportWidth(themeViewport, preset.width),
          }))
        : [],
    [themeViewport, viewportReady],
  );
  const selectedViewport = resolveEditorViewportOption(viewportOptions, viewport);
  const activeViewport = selectedViewport?.key ?? viewport;
  const comparisonViewports = useMemo(
    () => viewportOptions.filter((option) => option.key !== activeViewport),
    [activeViewport, viewportOptions],
  );

  const seenDocumentKey = useRef<string | null>(null);
  const agentDraft = useRef<{ state: ReturnType<typeof useEditorContentDraft.getState>; revision: string } | null>(null);
  const editorInitSeen = useRef(false);
  const documentKey = useEditorSession(selectedEditorDraftIdentity);
  const componentSectionCount = useEditorContentDraft((state) => {
    return componentTarget?.slot ? state.sectionCount(componentTarget.slot) : 0;
  });

  const selectCanvasElement = useCallback((selection: CanvasElementSelection) => {
    if (selection.type === "theme") {
      setCanvasModuleTarget(null);
      setSelectedSectionId(null);
      setRightSidebar("layout");
      setRightOpen(true);
      return;
    }
    if (selection.type === "page") {
      setCanvasModuleTarget(null);
      setSelectedSectionId(null);
      useEditorSession.getState().switchModule(selection.moduleId, selection.pageId);
      setRightSidebar("page");
      setRightOpen(true);
      if (window.innerWidth < 1200) setLeftOpen(false);
      return;
    }
    setCanvasModuleTarget(null);
    setRightSidebar(null);
    setSelectedSectionId(`preview:${selection.componentKey}`);
    setRightOpen(true);
    if (window.innerWidth < 1200) setLeftOpen(false);
  }, []);

  useEffect(() => {
    if (sitesLoading || !activeSiteId) return;
    void init(activeSiteId, themeId ?? "");
  }, [activeSiteId, init, sitesLoading, themeId]);

  useEffect(() => {
    if (activeViewport !== viewport) setViewport(activeViewport);
  }, [activeViewport, viewport]);

  useEffect(() => {
    if (phase !== "ready" || !canvasDebug?.viewport) return;
    if (viewportOptions.some((option) => option.key === canvasDebug.viewport)) setViewport(canvasDebug.viewport);
  }, [canvasDebug?.viewport, phase, viewportOptions]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1199px)");
    const apply = () => setIsSmallScreen(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  const panelRef = useRef({ open: rightOpen, sidebar: rightSidebar });
  panelRef.current = { open: rightOpen, sidebar: rightSidebar };

  useEffect(() => {
    if (pageEditable) return;
    if (rightSidebar === "page" || rightSidebar === "page-locale" || rightSidebar === "page-switch") {
      setRightSidebar(null);
      setRightOpen(false);
    }
  }, [pageEditable, rightSidebar]);

  useEffect(() => {
    if (phase !== "ready") return;
    if (new URLSearchParams(window.location.search).get("preview") !== "error") return;
    setRightSidebar((current) => current ?? "template");
    setRightOpen(true);
  }, [phase]);

  useEffect(() => {
    if (phase === "init") editorInitSeen.current = true;
  }, [phase]);

  useEffect(() => {
    if (phase !== "ready") return;
    if (seenDocumentKey.current === null) {
      seenDocumentKey.current = documentKey;
      return;
    }
    if (seenDocumentKey.current === documentKey) return;
    setAddedSectionId(null);
    const previousKey = seenDocumentKey.current;
    seenDocumentKey.current = documentKey;
    const templateChanged = editorTemplateChanged(previousKey, documentKey);
    const section = useEditorContentDraft.getState().sections.find((item) => sectionKey(item.scope, item.slot, item.id) === selectedSectionId);
    const clearSection = editorClearsSection(previousKey, documentKey, section?.scope);
    const panel = editorDocumentPanel({
      sidebar: panelRef.current.sidebar,
      templateChanged,
      sectionSelected: Boolean(selectedSectionId),
      clearSection,
    });
    if (clearSection) setSelectedSectionId(null);
    if (panelRef.current.sidebar === "add-component") setComponentTarget(null);
    if (templateChanged && panelRef.current.sidebar === "template-slots") setLocatedSlot(null);
    if (panel.sidebar !== panelRef.current.sidebar) setRightSidebar(panel.sidebar);
    if (panel.close) setRightOpen(false);
  }, [documentKey, phase, selectedSectionId]);

  useLayoutEffect(() => {
    if (surface !== "canvas" || !board || !selectedSectionId?.startsWith("preview:")) return;
    const componentKey = selectedSectionId.slice("preview:".length);
    if (board.rows.some((row) => row.componentKey === componentKey)) return;
    setSelectedSectionId(null);
    if (rightSidebar === null) setRightOpen(false);
  }, [board, rightSidebar, selectedSectionId, surface]);

  useEffect(() => {
    if (selectedSectionId) {
      setRightSidebar(null);
      setRightOpen(true);
      if (window.innerWidth < 1200) setLeftOpen(false);
      return;
    }
    if (panelRef.current.sidebar === null && panelRef.current.open) setRightOpen(false);
  }, [selectedSectionId]);

  useEffect(() => {
    if (!editorInitSeen.current || phase !== "ready" || !pageEditable || !pagesError || selectedPageId) return;
    setRightSidebar("page-switch");
    setRightOpen(true);
  }, [pageEditable, pagesError, phase, selectedPageId]);

  const handleEditorOpen = (sidebar: EditorSidebar, toggle = true) => {
    if (toggle && rightSidebar === sidebar && rightOpen) {
      setRightOpen(false);
      setRightSidebar(null);
      return;
    }
    if (sidebar !== "add-component") setSelectedSectionId(null);
    setCanvasModuleTarget(null);
    setRightSidebar(sidebar);
    setRightOpen(true);
  };

  const focusPickerTrigger = () => {
    if (!restorePickerFocus.current) return;
    restorePickerFocus.current = false;
    const triggerId = pickerTrigger.current?.id;
    const trigger = pickerTrigger.current?.isConnected ? pickerTrigger.current : triggerId ? document.getElementById(triggerId) : null;
    (trigger ?? document.querySelector<HTMLElement>("[data-editor-navigation-toggle]"))?.focus();
  };

  useLayoutEffect(() => {
    if (!rightOpen && !isSmallScreen) focusPickerTrigger();
  }, [isSmallScreen, leftOpen, rightOpen]);

  const closeRightSidebar = () => {
    if (rightSidebar === "add-component") {
      setComponentTarget(null);
      restorePickerFocus.current = true;
      if (reopenPickerNavigation.current) setLeftOpen(true);
    }
    setSelectedSectionId(null);
    setCanvasModuleTarget(null);
    setRightSidebar(null);
    setRightOpen(false);
  };

  const changeHistory = useCallback((direction: "undo" | "redo") => {
    if (surface !== "editor" || !navigation.draftLoaded || saveInProgress.current || hasUnsubmittedForm()) return false;
    const draft = useEditorContentDraft.getState();
    const session = useEditorSession.getState();
    if (draft.identity !== selectedEditorDraftIdentity(session) || !draftLocaleMatches(draft.pageLocale, session.contentLocale)) return false;
    if (!draft.restoreEdit(direction)) return false;
    setHistoryRevision((value) => value + 1);
    setAddedSectionId(null);
    const sections = useEditorContentDraft.getState().sections;
    if (!sections.some((section) => sectionKey(section.scope, section.slot, section.id) === selectedSectionId)) {
      setSelectedSectionId(null);
    }
    return true;
  }, [hasUnsubmittedForm, navigation.draftLoaded, selectedSectionId, surface]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "z") return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
      if (changeHistory(event.shiftKey ? "redo" : "undo")) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [changeHistory]);

  usePageAgent<ThemeEditorAgentState>((page) => {
    if (page.feature !== "cms.theme.editor" || !activeSiteId || page.siteId !== activeSiteId || !themeId) return;
    const session = useEditorSession.getState();
    const theme = session.theme;
    const ready = session.phase === "ready" && theme?.id === themeId && theme.siteId === activeSiteId;
    const draft = useEditorContentDraft.getState();
    const pagesChanging = modulePageListChanging(session.pagesLoading, session.pagesOwnerId, session.selectedModuleId);
    const draftTarget = selectedEditorDraftIdentity(session);
    const draftMatchesTarget = ready && surface === "editor" && !pagesChanging && draft.status === "ready" &&
      Boolean(draftTarget) && draft.identity === draftTarget && draftLocaleMatches(draft.pageLocale, session.contentLocale);
    const draftReady = draftMatchesTarget && navigation.draftLoaded;
    if (draftReady && agentDraft.current?.state !== draft) agentDraft.current = { state: draft, revision: crypto.randomUUID() };
    const draftRevision = draftReady ? agentDraft.current?.revision : undefined;
    const formDraftUnsaved = hasUnsubmittedForm();
    const canListPages = ready && !pagesChanging && !session.pagesError && Boolean(session.selectedModuleId);
    const pageTemplateKey = canListPages ? session.pages.find((item) => item.id === session.selectedPageId)?.templateKey : undefined;
    const selectedTemplateKey = ready && !pagesChanging ? session.templates.find((item) => item.id === session.selectedTemplateId)?.key : undefined;
    const panels: EditorAgentPanel[] = ready ? ["layout", "module", "publish"] : [];
    if (ready && !pagesChanging && session.selectedTemplateId) panels.push("template");
    if (ready && surface === "editor" && pageEditable && !pagesChanging) {
      panels.push("page-switch");
      if (session.selectedPageId) panels.push("page", "page-locale");
    }
    const visibleSections = draftReady ? draft.sections : [];
    const availableSlots = draftReady ? draft.slots.filter((slot) =>
      (slot.scope !== "page" || draft.pageJson !== undefined) && isSlotAvailableAtWidth(slot, selectedViewport?.viewportWidth ?? 0)) : [];
    const slotId = (slot: SlotDefinition) => `${slot.scope}:${slot.key}`;
    const sectionCount = draft.sectionCount;
    const sectionTypeItem = ({ key, label, groups, agentDescription }: SectionDefinition) => ({ id: key, label, detail: groups.join(", "), agentDescription });
    const manifest = ready ? peekThemeManifest() : undefined;
    const selectableKinds = ready && surface === "editor"
      ? ["modules", "pages", "templates", "sections", "viewports", "surfaces"] as const
      : ready ? ["viewports", "surfaces"] as const : [];
    return {
      context: {
        siteId: activeSiteId,
        themeId,
        themeName: ready ? theme.name.slice(0, 160) : null,
        phase: ready ? "ready" : session.phase === "failed" ? "failed" : "loading",
        surface,
        selectedModuleId: ready ? session.selectedModuleId : null,
        selectedPageId: canListPages ? session.selectedPageId : null,
        selectedTemplateId: ready && !pagesChanging ? session.selectedTemplateId : null,
        selectedTemplateKey: selectedTemplateKey ?? null,
        pageTemplateKey: pageTemplateKey ?? null,
        selectedSectionId: draftReady ? selectedSectionId : null,
        contentLocale: ready ? (session.contentLocale || activeSite?.defaultLocale || "").trim().toLowerCase() : null,
        viewport: ready ? activeViewport : null,
        panel: rightOpen ? rightSidebar ?? "section" : null,
        availablePanels: panels,
        selectableKinds,
        pagesLoading: ready && pagesChanging,
        draft: draftRevision ? { revision: draftRevision, dirty: draft.dirty() } : null,
        formDraftUnsaved,
      },
      catalog: ready ? {
        modules: session.modules.map(({ id, name, key, type }) => ({ id, label: name, detail: key, scope: type })),
        pages: canListPages ? session.pages.map(({ id, title, path }) => ({ id, label: title, detail: path })) : undefined,
        layout: manifest && [{ id: manifest.layout.key, label: manifest.layout.label, agentDescription: manifest.layout.agentDescription }],
        templates: session.templates.map(({ id, name, key, definitionKey }) => {
          const definition = manifest?.templates.find((item) => item.key === definitionKey);
          return {
            id, label: name, detail: key,
            ...(manifest && definition ? {
              agentDescription: definition.agentDescription,
              rendersLayoutSlots: templateRendersLayoutSlots(key, manifest.templateSeeds, definition.layout),
            } : {}),
          };
        }),
        viewports: viewportOptions.map(({ key, label, width }) => ({ id: key, label, detail: width })),
        surfaces: [{ id: "editor", label: "Editor" }, { id: "canvas", label: "Canvas" }],
        canvasBlocks: surface === "canvas" ? (board?.rows ?? []).map((row) => ({
          id: row.id, scope: row.moduleId, label: session.modules.find((item) => item.id === row.moduleId)?.name ?? row.moduleId,
          detail: row.pageIds[0],
        })) : undefined,
        sections: draftReady ? visibleSections.map(({ scope, slot, id, label, key }) => ({ id: sectionKey(scope, slot, id), label, detail: key, scope })) : undefined,
        slots: draftReady ? availableSlots.map((slot) => ({ id: slotId(slot), label: slot.label, detail: slot.key, scope: slot.scope })) : undefined,
        sectionTypes: manifest?.sections.map(sectionTypeItem),
      } : {},
      sectionTypesForSlot: (id) => {
        const slot = availableSlots.find((item) => slotId(item) === id);
        if (!slot) return;
        const count = sectionCount(slot);
        return draft.catalog.filter((definition) => canPlaceSection(definition, slot, count)).map(sectionTypeItem);
      },
      selectableKinds,
      panels,
      formDraftUnsaved,
      openPanel: (panel) => {
        if (hasUnsubmittedForm()) return false;
        handleEditorOpen(panel, false);
        return true;
      },
      select: (kind, id) => {
        if (kind !== "viewports" && hasUnsubmittedForm()) return false;
        if (draftMatchesTarget && draft.dirty() && (kind === "modules" || kind === "pages" || kind === "templates")) return false;
        if (kind === "surfaces") {
          if (id === surface) return true;
          if (id === "canvas") showCanvas();
          else if (id === "editor") showEditor(true);
          else return false;
        } else if (kind === "viewports") setViewport(id);
        else if (kind === "modules") session.switchModule(id);
        else if (kind === "pages" && canListPages) session.switchPage(id);
        else if (kind === "templates" && !pagesChanging) {
          session.focusTemplate(id);
          handleEditorOpen("template", false);
        } else if (kind === "sections" && draftReady) {
          setCanvasModuleTarget(null);
          setRightSidebar(null);
          setRightOpen(true);
          setSelectedSectionId(id);
        } else return false;
        return true;
      },
      draftRevision,
      addSection: (id, key, revision): PageActionResult => {
        if (hasUnsubmittedForm()) return { status: "unavailable", output: { reason: "unsaved_form_draft" } };
        if (agentDraft.current?.revision !== revision || useEditorContentDraft.getState() !== draft || useEditorSession.getState() !== session) {
          return { status: "unavailable", output: { reason: "draft_changed" } };
        }
        const slot = availableSlots.find((item) => slotId(item) === id);
        const definition = draft.catalog.find((item) => item.key === key);
        if (!slot || !definition) return { status: "unavailable" };
        if (!canPlaceSection(definition, slot, sectionCount(slot))) return { status: "unavailable", output: { reason: "section_not_allowed_in_slot" } };
        const sectionId = draft.addSection({ definition, slot, selectedSectionId });
        setSelectedSectionId(sectionId);
        return { status: "ok", output: { sectionId, slotId: id, saved: false } };
      },
    };
  });

  const addComponent = (sectionKey: string) => {
    const target = componentTarget;
    const definition = target?.sections.find((section) => section.key === sectionKey);
    if (!target || !definition) return;
    if (target.canvas) {
      addCanvasComponents((current) => canvasAddComponent(current, sectionKey));
      setCanvasComponentRequest({ key: sectionKey });
      setComponentTarget(null);
      setRightSidebar(null);
      toast.success(t("Component added"));
      return;
    }
    if (!target.slot) return;
    const session = useEditorSession.getState();
    if (modulePageListChanging(session.pagesLoading, session.pagesOwnerId, session.selectedModuleId)) return;
    try {
      const id = useEditorContentDraft.getState().addSection({
        definition,
        selectedSectionId,
        slot: target.slot,
      });
      setAddedSectionId(id);
      setSelectedSectionId(id);
      setComponentTarget(null);
      setRightSidebar(null);
      toast.success(t("Component added"));
    } catch (error) {
      toast.error(error instanceof Error ? t(error.message) : t("Unable to add component"));
    }
  };

  const showRightSidebar = rightOpen && !isSmallScreen;
  const showLeftSidebar = surface === "editor" && leftOpen && !isSmallScreen;
  const allSectionTypes = (phase === "ready" ? peekThemeManifest()?.sections : undefined) ?? emptySectionTypes;
  const addCanvasComponents = (add: (current: CanvasBoard) => CanvasBoard) => {
    setBoard((current) => add(current ?? { rows: [] }));
  };
  const addAllComponentsToCanvas = () => addCanvasComponents((current) => canvasAddAllComponents(current, allSectionTypes.map((section) => section.key)));

  const restoredCanvasBoard = () => {
    const session = useEditorSession.getState();
    const sectionKeys = new Set((peekThemeManifest()?.sections ?? []).map((section) => section.key));
    if (canvasDebug?.sections) {
      const requestedSections = canvasDebug.sections.filter((key) => sectionKeys.has(key));
      if (canvasDebug.window && sectionKeys.has(canvasDebug.window) && !requestedSections.includes(canvasDebug.window)) {
        requestedSections.push(canvasDebug.window);
      }
      const board = canvasAddAllComponents(
        { rows: [] },
        requestedSections,
      );
      return canvasFlowRows(board, {}, canvasDebug.columns ?? board.rows.length);
    }
    if (themeId && canvasStoredBoardIsEmpty(sessionStorage, themeId)) return { rows: [] };
    const stored = themeId ? readCanvasStoredPages(sessionStorage, themeId) : [];
    let board = canvasRestoreBoard(stored, session.modules, [...sectionKeys], peekThemeManifest()?.preview) ?? canvasInitialBoard({
      modules: session.modules,
      pagesOwnerId: session.pagesOwnerId,
      phase: session.phase,
      selectedModuleId: session.selectedModuleId,
      selectedPageId: session.selectedPageId,
    });
    if (board && canvasDebug?.window && sectionKeys.has(canvasDebug.window)
      && !board.rows.some((row) => row.componentKey === canvasDebug.window)) {
      board = canvasAddComponent(board, canvasDebug.window);
    }
    return board && canvasDebug?.columns ? canvasFlowRows(board, {}, canvasDebug.columns) : board;
  };

  useEffect(() => {
    if (surface !== "canvas" || board || phase !== "ready") return;
    replaceCanvasMode(true);
    setBoard(restoredCanvasBoard());
    handleEditorOpen("layout", false);
  }, [board, phase, surface, themeId]);

  const boardThemeId = useRef<string | null>(null);
  const cancelStoredPagesWrite = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (surface !== "canvas" || !board || !themeId || canvasDebug || boardThemeId.current !== themeId) return;
    const cancel = persistCanvasStoredPages(sessionStorage, themeId, board);
    cancelStoredPagesWrite.current = cancel;
    return () => {
      cancel();
      if (cancelStoredPagesWrite.current === cancel) cancelStoredPagesWrite.current = null;
    };
  }, [board, canvasDebug, surface, themeId]);
  useEffect(() => {
    if (boardThemeId.current === themeId) return;
    const previous = boardThemeId.current;
    boardThemeId.current = themeId ?? null;
    if (previous !== null) {
      setBoard(null);
    }
  }, [themeId]);

  const showCanvas = () => {
    replaceCanvasMode(true);
    setBoard((current) => current ?? restoredCanvasBoard());
    handleEditorOpen("layout", false);
    setSurface("canvas");
  };

  const leaveCanvas = useCallback(() => {
    cancelStoredPagesWrite.current?.();
    cancelStoredPagesWrite.current = null;
    if (themeId) clearCanvasStoredPages(sessionStorage, themeId);
    replaceCanvasMode(false);
    setCanvasComponentRequest(undefined);
    setBoard(null);
  }, [themeId]);

  const openCanvasPage = useCallback((moduleId: string, pageId: string) => {
    useEditorSession.getState().switchModule(moduleId, pageId);
    setSelectedSectionId(null);
    leaveCanvas();
    setSurface("editor");
  }, [leaveCanvas]);

  const showEditor = (preserveBoard = false) => {
    if (preserveBoard) {
      cancelStoredPagesWrite.current?.();
      cancelStoredPagesWrite.current = null;
      if (themeId && board && boardThemeId.current === themeId) writeCanvasStoredPages(sessionStorage, themeId, board);
      replaceCanvasMode(false);
    } else {
      leaveCanvas();
    }
    setSurface("editor");
  };

  const saveCanvasTheme = () => runSave(async () => {
    if (!draftLayoutDirty) return;
    const content = appliedLayoutContent();
    if (!content) return;
    if (await persistEditorLayout(content)) toast.success(t("Content saved"));
  });

  const leftSidebarContent = (
    <EditorPageNavigation
      navigation={navigation}
      onClose={() => setLeftOpen(false)}
      onAddComponent={(target, trigger) => {
        pickerTrigger.current = trigger;
        reopenPickerNavigation.current = window.innerWidth < 1200;
        setComponentTarget({ sections: target.sections, slot: target.slot });
        if (window.innerWidth < 1200) setLeftOpen(false);
        handleEditorOpen("add-component", false);
      }}
      onSelectedSectionChange={(id) => {
        setSelectedSectionId(id);
        if (id) setPreviewReveal((value) => value + 1);
      }}
      selectedSectionId={selectedSectionId}
      revealSectionRequest={navigationReveal}
      selectedSlotId={rightSidebar === "template-slots" ? locatedSlot?.slot ?? null : null}
      onLocateSlot={(slot) => {
        setLocatedSlot(slot);
        if (window.innerWidth < 1200) setLeftOpen(false);
        handleEditorOpen("template-slots", false);
      }}
      viewportWidth={selectedViewport?.viewportWidth ?? 0}
    />
  );

  const rightSidebarContent = draftEditorPaused(pageListChanging, rightSidebar, Boolean(selectedSectionId)) ? (
    <SidebarEmptyState className="py-12" description={t("Template and page edits open again after the module change.")} title={t("Loading pages")} />
  ) : rightSidebar === "layout" ? (
      <LayoutEditorSidebar key={historyRevision} onClose={closeRightSidebar} />
    ) : rightSidebar === "template" ? (
      <TemplateEditorSidebar key={historyRevision} onClose={closeRightSidebar} />
    ) : rightSidebar === "module" ? (
      <ModuleEditorSidebar
        onClose={closeRightSidebar}
      />
    ) : rightSidebar === "page" ? (
      <FormDraftGuardContext.Provider value={registerFormDraft}>
        <PageEditorSidebar onClose={closeRightSidebar} />
      </FormDraftGuardContext.Provider>
    ) : rightSidebar === "page-locale" ? (
      <PageLocaleSidebar onClose={closeRightSidebar} />
    ) : rightSidebar === "page-switch" ? (
      <PageSwitchSidebar onClose={closeRightSidebar} />
    ) : rightSidebar === "canvas-page" && canvasModuleTarget ? (
      <PageSwitchSidebar
        key={canvasModuleTarget}
        moduleId={canvasModuleTarget}
        onClose={closeRightSidebar}
        onSwitch={(pageId) => {
          const session = useEditorSession.getState();
          const base = board ?? canvasInitialBoard({
            modules: session.modules,
            pagesOwnerId: session.pagesOwnerId,
            phase: session.phase,
            selectedModuleId: session.selectedModuleId,
            selectedPageId: session.selectedPageId,
          }) ?? { rows: [] };
          const next = canvasPlacePage(base, canvasModuleTarget, pageId);
          if (next === base) return;
          setBoard(next);
          setSurface("canvas");
          closeRightSidebar();
        }}
        purpose="add"
        title={t("Add a specific page")}
      />
    ) : rightSidebar === "publish" ? (
      <PublishSidebar pageWarm={pageWarm} publishedThemeId={activeSite?.publishedThemeId} draftLoaded={navigation.draftLoaded} error={saveError} onClose={closeRightSidebar} runSave={runSave} saving={saving} />
    ) : rightSidebar === "template-slots" && locatedSlot ? (
      <TemplateSlotsSidebar
        onClose={closeRightSidebar}
        onSelectSlot={(slot, label) => setLocatedSlot((current) => current ? { ...current, slot, label: label || slot } : current)}
        slotId={locatedSlot.slot}
        slotName={locatedSlot.label}
        templateKey={locatedSlot.templateKey}
        viewport={selectedViewport}
      />
    ) : rightSidebar === "add-component" && componentTarget ? (
      <AddComponentSidebar
        designWidth={selectedViewport?.designWidth ?? 0}
        onAdd={(sectionKey) => { addComponent(sectionKey); }}
        onClose={closeRightSidebar}
        previewKey={activeViewport}
        viewportCategory={selectedViewport?.category ?? "desktop"}
        sectionCount={componentSectionCount}
        sections={componentTarget.sections}
        slot={componentTarget.slot}
        slotAvailable={!componentTarget.slot || isSlotAvailableAtWidth(componentTarget.slot, selectedViewport?.viewportWidth ?? 0)}
        viewportHeight={selectedViewport?.height ?? 0}
        viewportWidth={selectedViewport?.viewportWidth ?? 0}
      />
    ) : selectedSectionId ? (
      <SectionEditorSidebar
        key={`${selectedSectionId}:${historyRevision}`}
        onClose={closeRightSidebar}
        sectionId={selectedSectionId}
      />
    ) : null;

  const columns = cn(
    "grid min-h-0 flex-1 transition-[grid-template-columns] duration-200",
    showLeftSidebar && showRightSidebar
      ? "grid-cols-[minmax(260px,320px)_minmax(0,1fr)_minmax(260px,320px)]"
      : showLeftSidebar
        ? "grid-cols-[minmax(260px,320px)_minmax(0,1fr)_0]"
        : showRightSidebar
          ? "grid-cols-[0_minmax(0,1fr)_minmax(260px,320px)]"
          : "grid-cols-[0_minmax(0,1fr)_0]",
  );

  return (
    <EditorThemeTexts>
      <TooltipProvider>
        <main className="flex h-dvh flex-col overflow-hidden bg-muted/40">
          <EditorToolbar
            activeSidebar={rightSidebar}
            isSaving={saving}
            isNavigationOpen={leftOpen}
            navigationLabel={navigationLabel}
            localeLabel={localeLabel}
            pageName={pageName}
            pageRemark={pageRemark}
            pagePosition={pageIndex >= 0 ? { current: pageIndex + 1, total: orderedPages.length } : undefined}
            onFirstPage={firstPage ? () => switchPage(firstPage.id) : undefined}
            onPreviousPage={previousPage ? () => switchPage(previousPage.id) : undefined}
            onNextPage={nextPage ? () => switchPage(nextPage.id) : undefined}
            showPageControls={pageEditable}
            moduleName={moduleName}
            modules={modules}
            selectedModuleId={selectedModuleId}
            errorTemplateSelected={selectedTemplateKey === errorTemplateKey}
            canvasAddDisabled={phase !== "ready" || !board}
            allSectionTypes={allSectionTypes}
            canvasElementCount={board?.rows.length ?? 0}
            onAddAllComponents={addAllComponentsToCanvas}
            onAddThemePreview={peekThemeManifest()?.preview ? () => addCanvasComponents(canvasAddThemePreview) : undefined}
            onOpenComponentPicker={() => {
              pickerTrigger.current = document.querySelector<HTMLElement>("[data-canvas-picker-trigger]");
              reopenPickerNavigation.current = false;
              setComponentTarget({ sections: [...allSectionTypes], canvas: true });
              setSelectedSectionId(null);
              handleEditorOpen("add-component", false);
              setSurface("canvas");
            }}
            canvasModuleIds={board?.rows.map((row) => row.moduleId) ?? []}
            configureTemplateDisabled={!configurableTemplateId}
            onAddAllModules={() => {
              const session = useEditorSession.getState();
              const pageIdByModule: Record<string, string | null> = {};
              if (session.selectedModuleId && session.pagesOwnerId === session.selectedModuleId && session.selectedPageId) {
                pageIdByModule[session.selectedModuleId] = session.selectedPageId;
              }
              setBoard((current) => canvasAddAllModules(
                current ?? canvasInitialBoard({
                  modules: session.modules,
                  pagesOwnerId: session.pagesOwnerId,
                  phase: session.phase,
                  selectedModuleId: session.selectedModuleId,
                  selectedPageId: session.selectedPageId,
                }) ?? { rows: [] },
                canvasPageModuleIds(session.modules),
                pageIdByModule,
              ));
              if (rightSidebar === "template" || rightSidebar === "page-locale") {
                setRightSidebar(null);
                setRightOpen(false);
              }
              setSurface("canvas");
            }}
            onClearCanvas={() => {
              setBoard((current) => current ? canvasClearBoard(current) : { rows: [] });
              if (rightSidebar === "canvas-page") {
                setCanvasModuleTarget(null);
                setRightSidebar(null);
                setRightOpen(false);
              }
            }}
            onChooseCanvasModule={(moduleId) => {
              setCanvasModuleTarget(moduleId);
              setSelectedSectionId(null);
              setRightSidebar("canvas-page");
              setRightOpen(true);
              setSurface("canvas");
            }}
            onConfigureTemplate={() => {
              if (!configurableTemplateId) return;
              useEditorSession.getState().focusTemplate(configurableTemplateId);
              handleEditorOpen("template", false);
            }}
            onSelectModule={(moduleId) => {
              useEditorSession.getState().switchModule(moduleId);
            }}
            onSelectErrorTemplate={() => {
              const template = useEditorSession.getState().templates.find((item) => item.key === errorTemplateKey);
              if (!template) {
                toast.error(t("Error template is missing"));
                return;
              }
              useEditorSession.getState().focusTemplate(template.id);
              handleEditorOpen("template", false);
            }}
            onEditorOpen={handleEditorOpen}
            onPreview={() => {
              const reason = publicPreviewUnavailable({
                moduleType: selectedModuleType,
                templateKey: selectedTemplateKey,
                pagePath,
                siteId: activeSiteId || undefined,
                themeId,
              });
              if (reason || !activeSite || !activeSiteId || !themeId || !pagePath) {
                toast.error(t(reason || msg("Select a page before creating a preview.")));
                return;
              }
              openThemePreview({
                siteId: activeSiteId,
                themeId,
                path: pagePath,
                locale: localeCode,
                site: activeSite,
              });
            }}
            onNavigationToggle={() => setLeftOpen((open) => !open)}
            canvasSaveDisabled={phase !== "ready" || !draftLayoutDirty}
            canvasSaving={saving}
            onUndo={surface === "editor" ? () => { changeHistory("undo"); } : undefined}
            onRedo={surface === "editor" ? () => { changeHistory("redo"); } : undefined}
            undoDisabled={!canUndo || saving || !navigation.draftLoaded}
            redoDisabled={!canRedo || saving || !navigation.draftLoaded}
            onCanvasSave={() => { void saveCanvasTheme(); }}
            onReturn={() => {
              leaveCanvas();
              navigate("/cms/themes");
            }}
            onSurfaceToggle={() => {
              if (surface === "canvas") {
                showEditor();
                return;
              }
              showCanvas();
            }}
            surface={surface}
            onViewportChange={setViewport}
            viewport={activeViewport}
            viewportOptions={viewportOptions}
          />
          <div className="relative flex min-h-0 flex-1 flex-col">
          <div className={columns}>
            <aside className="min-w-0 overflow-hidden border-r bg-background">
              <ScrollArea className="h-full w-full">
                <div className="w-[min(320px,100vw)]">
                  {showLeftSidebar ? leftSidebarContent : null}
                </div>
              </ScrollArea>
            </aside>
            {surface === "canvas" && board ? (
              <EditorCanvas
                board={board}
                comparisonViewports={comparisonViewports}
                componentRequest={canvasComponentRequest}
                debugColumns={canvasDebug?.columns}
                designWidth={selectedViewport?.designWidth ?? 0}
                initialWindowKey={canvasDebug?.window}
                gallerySections={allSectionTypes}
                locale={localeCode}
                modules={modules}
                onBoardChange={updateBoard}
                onOpenPage={openCanvasPage}
                onSelectElement={selectCanvasElement}
                site={activeSite ?? undefined}
                siteId={activeSiteId || undefined}
                themeId={themeId}
                previewKey={activeViewport}
                viewportCategory={selectedViewport?.category ?? "desktop"}
                viewportHeight={selectedViewport?.height ?? 0}
                viewportWidth={selectedViewport?.viewportWidth ?? 0}
              />
            ) : (
              <EditorPreview
                activeSectionId={selectedSectionId}
                addedSectionId={addedSectionId}
                revealRequest={previewReveal}
                onSelectSection={(id) => {
                  if (!useEditorContentDraft.getState().sections.some((section) => sectionKey(section.scope, section.slot, section.id) === id)) return;
                  if (!isSmallScreen) setLeftOpen(true);
                  setRightSidebar(null);
                  setRightOpen(true);
                  setSelectedSectionId(id);
                  setNavigationReveal((value) => value + 1);
                }}
                onHistoryShortcut={changeHistory}
                viewport={activeViewport}
                viewportOption={selectedViewport}
              />
            )}
            <aside className="min-w-0 overflow-hidden border-l bg-background">
              <ScrollArea className="h-full w-full">
                <div className="w-[min(320px,100vw)]">
                  {!isSmallScreen && rightOpen ? rightSidebarContent : null}
                </div>
              </ScrollArea>
            </aside>
          </div>

          {siteMissing || phase !== "ready" ? (
            <EditorInitOverlay
              error={siteMissing ? (siteError?.message ?? msg("Site is required")) : initError}
              onRetry={() => {
                if (!activeSiteId) {
                  void queryClient.invalidateQueries({ queryKey: cmsSiteQueryKey });
                  return;
                }
                void init(activeSiteId, themeId ?? "");
              }}
              phase={siteMissing || phase === "failed" ? "failed" : "init"}
            />
          ) : null}
          </div>

          {isSmallScreen && surface === "editor" ? (
            <PageSheet
              open={leftOpen}
              agentLabel="theme-editor-navigation"
              onOpenChange={setLeftOpen}
              className="p-0 sm:max-w-sm"
              headerClassName="sr-only"
              showCloseButton={false}
              side="left"
              title={t("Left configuration panel")}
              description={t("Contains page navigation and component positioning.")}
            >
              {leftSidebarContent}
            </PageSheet>
          ) : null}
          {isSmallScreen ? (
            <PageSheet
              open={rightOpen}
              onOpenAutoFocus={(event) => {
                if (rightSidebar !== "add-component") return;
                event.preventDefault();
                document.querySelector<HTMLElement>("[data-component-search]")?.focus();
              }}
              onCloseAutoFocus={(event) => {
                if (!restorePickerFocus.current) return;
                event.preventDefault();
                requestAnimationFrame(focusPickerTrigger);
              }}
              agentLabel="theme-editor-properties"
              agentClose={{ blocked: () => hasUnsubmittedForm() ? "unsaved_form_draft" : undefined }}
              onOpenChange={(open) => {
                if (!open) closeRightSidebar();
              }}
              className="p-0 sm:max-w-sm"
              headerClassName="sr-only"
              showCloseButton={false}
              title={t("Right properties panel")}
              description={t("Edit the theme, template, page, or selected component.")}
            >
              {rightSidebarContent}
            </PageSheet>
          ) : null}
        </main>
      </TooltipProvider>
    </EditorThemeTexts>
  );
}
