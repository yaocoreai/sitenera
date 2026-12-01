import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { FieldError } from "@admin/common/ui/field";
import { Textarea } from "@admin/common/ui/textarea";
import { copyTextToClipboard, readTextFromClipboard } from "@admin/common/utils/clipboard";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { sectionKey } from "../data/slot-navigation";
import { isSlotAvailableAtWidth } from "../data/viewport";
import { loadEditorPageDocument } from "../data/page-document";
import { readSectionClipboard, sectionClipboardText, type CopiedSection } from "../data/section-clipboard";
import { loadTemplateNavigation, themeSlotScopeLabel, type SectionDefinition, type SlotDefinition } from "../data/settings";
import { contentSectionOutline, useEditorContentDraft } from "../store/editor-content-draft";
import { draftLocaleMatches, draftPageMatches, editorDraftIdentity, localeSwitchWouldDropEdits, modulePageListChanging, navigationTemplateError, selectedEditorDraftIdentity } from "../editor/lifecycle";
import { useEditorSession } from "../store/editor-session";
import { EditorNavigationSidebar } from "./editor-navigation-sidebar";
import type { DiySection } from "./types";
import { cmsModuleKindEntryPage } from "../../contract/module-kind.ts";
import { t, useUiText, msg } from "@admin/common/i18n";

function currentClipboardDraft() {
  const session = useEditorSession.getState();
  const draft = useEditorContentDraft.getState();
  if (draft.status !== "ready" ||
      modulePageListChanging(session.pagesLoading, session.pagesOwnerId, session.selectedModuleId) ||
      draft.identity !== selectedEditorDraftIdentity(session) ||
      !draftLocaleMatches(draft.pageLocale, session.contentLocale)) return;
  return draft;
}

export function EditorPageNavigation({
  navigation,
  onAddComponent,
  onClose,
  onLocateSlot,
  onSelectedSectionChange,
  selectedSectionId = null,
  revealSectionRequest,
  selectedSlotId = null,
  viewportWidth,
}: {
  navigation: ReturnType<typeof useEditorPageNavigation>;
  onAddComponent: (target: {
    available: boolean;
    sectionCount: number;
    sections: SectionDefinition[];
    slot: SlotDefinition;
  }, trigger: HTMLButtonElement) => void;
  onClose: () => void;
  onLocateSlot: (slot: { templateKey: string; slot: string; label: string }) => void;
  onSelectedSectionChange?: (sectionId: string | null) => void;
  selectedSectionId?: string | null;
  revealSectionRequest?: number;
  selectedSlotId?: string | null;
  viewportWidth: number;
}) {
  const { draftLoaded, error, moduleType, phase, sections, sectionCatalog, slots, template, templateKey, retry } = navigation;
  const uiText = useUiText();
  const pasteInputRef = useRef<HTMLTextAreaElement>(null);
  const pasteErrorId = useId();
  const currentViewportWidth = useRef<number | null>(viewportWidth);
  useLayoutEffect(() => {
    currentViewportWidth.current = viewportWidth;
    return () => { currentViewportWidth.current = null; };
  }, [viewportWidth]);
  const [manualPaste, setManualPaste] = useState<{
    apply: (sections: readonly CopiedSection[]) => void;
    description: string;
    error?: string;
    text: string;
  } | null>(null);

  async function pasteFromClipboard(slotId: string, scope: DiySection["scope"]) {
    const target = currentClipboardDraft();
    if (!draftLoaded || !target) return;
    const targetUrl = window.location.href;
    const getTarget = () => {
      const width = currentViewportWidth.current;
      const draft = currentClipboardDraft();
      return width !== null && draft && draft.slots === target.slots && draft.pageLocale === target.pageLocale && window.location.href === targetUrl
        ? { draft, width }
        : undefined;
    };
    const apply = (sources: readonly CopiedSection[]) => {
      const current = getTarget();
      if (!current) {
        setManualPaste(null);
        toast.error(t("The paste target changed. Select a slot and try again."));
        return;
      }
      const { draft, width } = current;
      const slot = draft.slots.find((item) => item.key === slotId && item.scope === scope);
      if (!slot || !isSlotAvailableAtWidth(slot, width)) {
        throw new Error(msg("Unavailable at this viewport"));
      }
      const result = draft.pasteSections(sources, slotId, scope);
      if (!result) throw new Error(msg("No clipboard components can be pasted into this slot"));
      setManualPaste(null);
      onSelectedSectionChange?.(result.selectedId);
      if (result.inserted < sources.length) {
        toast.warning(t("Pasted {inserted} of {total} components. Some components do not fit this slot.", {
          inserted: result.inserted,
          total: sources.length,
        }));
      }
    };

    const clipboard = await readTextFromClipboard().catch(() => undefined);
    if (!getTarget()) return;
    const sources = clipboard === undefined ? undefined : readSectionClipboard(clipboard);
    if (!sources) {
      setManualPaste({
        apply,
        description: clipboard === undefined
          ? msg("Clipboard access is unavailable. Paste the copied component data below.")
          : msg("No theme components were found on the clipboard. Paste the copied component data below."),
        text: "",
      });
      return;
    }
    try {
      apply(sources);
    } catch (reason) {
      toast.error(reason instanceof Error ? t(reason.message) : t("Unable to paste component"));
    }
  }

  function submitManualPaste() {
    if (!manualPaste) return;
    try {
      const sources = readSectionClipboard(manualPaste.text);
      if (!sources) throw new Error(msg("Clipboard does not contain theme components"));
      manualPaste.apply(sources);
    } catch (reason) {
      const error = reason instanceof Error ? reason.message : msg("Unable to paste component");
      setManualPaste((current) => current && { ...current, error });
      pasteInputRef.current?.focus();
    }
  }

  return (
    <>
      <EditorNavigationSidebar
        closeLabel={template?.key === errorTemplateKey ? msg("Close template navigation") : msg("Close page navigation")}
        definitionError={error}
        description={template?.key === errorTemplateKey ? t("Manage template sections here") : t("Manage page sections here")}
        emptyDescription={moduleType && cmsModuleKindEntryPage(moduleType) === "forbidden" && !template ? t("Model modules do not use a page template.") : undefined}
        emptyTitle={moduleType && cmsModuleKindEntryPage(moduleType) === "forbidden" && !template ? t("No template") : undefined}
        definitionStatus={phase === "ready" && template && !draftLoaded ? "loading" : phase}
        onAddComponent={(slotId, trigger) => {
          const slot = slots.find((item) => item.key === slotId);
          if (!slot) return;
          onAddComponent({
            available: isSlotAvailableAtWidth(slot, viewportWidth),
            sectionCount: useEditorContentDraft.getState().sectionCount(slot),
            sections: sectionCatalog,
            slot,
          }, trigger);
        }}
        onClose={onClose}
        onDeleteSection={(sectionId) => {
          try {
            const next = useEditorContentDraft.getState().removeSection(sectionId, selectedSectionId);
            if (next !== selectedSectionId) onSelectedSectionChange?.(next);
          } catch (reason) {
            toast.error(reason instanceof Error ? t(reason.message) : t("Unable to remove component"));
          }
        }}
        onRemoveSlotSections={(slotId) => {
          try {
            const next = useEditorContentDraft.getState().removeSlotSections(slotId, selectedSectionId);
            if (next !== selectedSectionId) onSelectedSectionChange?.(next);
          } catch (reason) {
            toast.error(reason instanceof Error ? t(reason.message) : t("Unable to remove component"));
          }
        }}
        onLocateSection={(sectionId) => onSelectedSectionChange?.(sectionId)}
        onLocateSlot={(slotId) => {
          const slot = slots.find((item) => item.key === slotId);
          if (!templateKey || !slot) return;
          onLocateSlot({ templateKey, slot: slot.key, label: slot.label || slot.key });
        }}
        onCopySections={async (sections) => {
          try {
            const draft = currentClipboardDraft();
            if (!draftLoaded || !draft) return;
            const live = draft.sections;
            const sources = sections.map(({ scope, slot, id }) => {
              const source = live.find((item) => item.scope === scope && item.slot === slot && item.id === id);
              if (!source) throw new Error(msg("Component is no longer available"));
              return source;
            });
            const text = sectionClipboardText(sources);
            if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(text);
            } else {
              await copyTextToClipboard(text);
            }
            toast.success(t("Copied to clipboard"));
          } catch (reason) {
            toast.error(reason instanceof Error ? t(reason.message) : t("Copy failed"));
          }
        }}
        onPasteSections={pasteFromClipboard}
        onReorderSections={(scope, slotId, ids) => {
          try {
            const next = useEditorContentDraft.getState().reorderSections(scope, slotId, ids, selectedSectionId);
            if (next !== selectedSectionId) onSelectedSectionChange?.(next);
          } catch (reason) {
            toast.error(reason instanceof Error ? t(reason.message) : t("Unable to move component"));
          }
        }}
        onRetryDefinitions={retry}
        onSelect={(sectionId) => onSelectedSectionChange?.(sectionId)}
        sectionOrder={sections.map((section) => sectionKey(section.scope, section.slot, section.id))}
        sections={sections}
        selectedSectionId={selectedSectionId}
        revealSectionRequest={revealSectionRequest}
        selectedSlotId={selectedSlotId}
        title={template?.key === errorTemplateKey ? t("Template navigation") : t("Page navigation")}
        slots={slots.map((slot) => ({
          key: slot.key,
          scope: slot.scope,
          label: `${scopeName(slot.scope)} / ${uiText(slot.label || slot.key)}`,
          ...(slot.max === undefined ? {} : { max: slot.max }),
          available: isSlotAvailableAtWidth(slot, viewportWidth),
        }))}
      />
      <PageDialog
        open={manualPaste !== null}
        onOpenChange={(open) => { if (!open) setManualPaste(null); }}
        title={t("Paste theme components")}
        description={manualPaste && t(manualPaste.description)}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setManualPaste(null)}>{t("Cancel")}</Button>
            <Button type="button" disabled={!manualPaste?.text.trim()} onClick={submitManualPaste}>{t("Paste")}</Button>
          </>
        }
      >
        <Textarea
          ref={pasteInputRef}
          aria-label={t("Copied component data")}
          aria-describedby={manualPaste?.error ? pasteErrorId : undefined}
          aria-invalid={manualPaste?.error ? true : undefined}
          rows={4}
          value={manualPaste?.text ?? ""}
          onChange={(event) => {
            const text = event.target.value;
            setManualPaste((current) => current && { ...current, text, error: undefined });
          }}
        />
        {manualPaste?.error && <FieldError className="mt-2" id={pasteErrorId}>{t(manualPaste.error)}</FieldError>}
      </PageDialog>
    </>
  );
}

export function useEditorPageNavigation({
  enabled,
  selectedSectionId,
  onSelectedSectionChange,
}: {
  enabled: boolean;
  selectedSectionId: string | null;
  onSelectedSectionChange: (id: string | null) => void;
}) {
  const sessionPhase = useEditorSession((state) => state.phase);
  const theme = useEditorSession((state) => state.theme);
  const templateId = useEditorSession((state) => state.selectedTemplateId);
  const moduleType = useEditorSession((state) => state.modules.find((item) => item.id === state.selectedModuleId)?.type);
  const templates = useEditorSession((state) => state.templates);
  const pages = useEditorSession((state) => state.pages);
  const selectedModuleId = useEditorSession((state) => state.selectedModuleId);
  const pagesLoading = useEditorSession((state) => state.pagesLoading);
  const pagesOwnerId = useEditorSession((state) => state.pagesOwnerId);
  const pageListChanging = modulePageListChanging(pagesLoading, pagesOwnerId, selectedModuleId);
  const contentLocale = useEditorSession((state) => state.contentLocale) ?? "";
  const selectedPageId = useEditorSession((state) => state.selectedPageId);
  const template = templates.find((item) => item.id === templateId);
  const page = pages.find((item) => item.id === selectedPageId);
  const outline = useEditorContentDraft((state) => contentSectionOutline(state.sections));
  const sections = useMemo(() => useEditorContentDraft.getState().sections, [outline]);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string>();
  const [slots, setSlots] = useState<SlotDefinition[]>([]);
  const [templateKey, setTemplateKey] = useState<string>();
  const [sectionCatalog, setSectionCatalog] = useState<SectionDefinition[]>([]);
  const [attempt, setAttempt] = useState(0);
  const selectedSectionRef = useRef(selectedSectionId);
  const loadedIdentity = useRef<string | undefined>(undefined);
  selectedSectionRef.current = selectedSectionId;
  const identity = theme && template ? editorDraftIdentity(theme.id, template.id, template.key, page?.pageId) : undefined;
  const loadedKey = identity ? `${identity}@${contentLocale}` : undefined;
  const boundPageId = template?.key === errorTemplateKey ? undefined : page?.pageId;

  useEffect(() => {
    if (!enabled) return;
    if (sessionPhase === "init" || pageListChanging) {
      setPhase("loading");
      setError(undefined);
      return;
    }
    if (!template || !theme) {
      const previewError = new URLSearchParams(window.location.search).get("preview") === "error";
      if (!previewError && moduleType && cmsModuleKindEntryPage(moduleType) === "forbidden" && theme) {
        setPhase("ready");
        setError(undefined);
        setSlots([]);
        setTemplateKey(undefined);
        return;
      }
      setPhase("failed");
      setError(navigationTemplateError({ template: Boolean(template), previewError, page: Boolean(page) }));
      setSlots([]);
      setTemplateKey(undefined);
      return;
    }
    let active = true;
    const quiet = loadedIdentity.current === loadedKey;
    const draft = useEditorContentDraft.getState();
    const keepPage = quiet && draft.identity === identity && draftPageMatches(draft, boundPageId, contentLocale) && draft.pageJson !== undefined && typeof draft.pageEntryId === "string" && Number.isInteger(draft.pageRevision);
    if (!quiet) setPhase("loading");
    setError(undefined);
    void loadNavigation(template.key, keepPage ? undefined : boundPageId, contentLocale).then((loaded) => {
      if (!active) return;
      const live = useEditorContentDraft.getState();
      if (live.identity === identity && localeSwitchWouldDropEdits(live.pageLocale, contentLocale, live.pageJson, live.baseline.page, live.status)) {
        useEditorSession.getState().setContentLocale(live.pageLocale ?? "");
        toast.error(t("Save the page before switching language"));
        setPhase("ready");
        return;
      }
      loadedIdentity.current = loadedKey;
      const pageJson = keepPage ? useEditorContentDraft.getState().pageJson : loaded.page?.contentJson;
      useEditorContentDraft.getState().replaceDocuments({
        catalog: loaded.sectionCatalog,
        identity: identity ?? "",
        labels: loaded.labels,
        layoutJson: theme.contentJson,
        pageLocale: contentLocale,
        slots: loaded.slots,
        templateJson: template.contentJson,
        ...(boundPageId ? { pageId: boundPageId } : {}),
        ...(pageJson ? { pageJson } : {}),
        ...(loaded.page?.entryId ? { pageEntryId: loaded.page.entryId } : {}),
        ...(loaded.page ? { pageRevision: loaded.page.revision } : {}),
      });
      setSlots(loaded.slots);
      setTemplateKey(loaded.templateKey);
      setSectionCatalog(loaded.sectionCatalog);
      const current = selectedSectionRef.current;
      const next = useEditorContentDraft.getState().sections.some((section) => sectionKey(section.scope, section.slot, section.id) === current) ? current : null;
      if (next !== current) onSelectedSectionChange?.(next);
      setPhase("ready");
    }).catch((reason: unknown) => {
      if (!active) return;
      const message = reason instanceof Error ? reason.message : "Unable to load page slots";
      const live = useEditorContentDraft.getState();
      if (live.identity === identity && (live.pageLocale ?? "") !== contentLocale) {
        useEditorSession.getState().setContentLocale(live.pageLocale ?? "");
        toast.error(t(message));
        setPhase("ready");
        return;
      }
      if (quiet && live.identity === identity && draftPageMatches(live, boundPageId, contentLocale)) {
        setError(message);
        setPhase("ready");
        return;
      }
      setPhase("failed");
      setSlots([]);
      setTemplateKey(undefined);
      setError(message);
    });
    return () => {
      active = false;
    };
  }, [attempt, boundPageId, contentLocale, enabled, identity, loadedKey, moduleType, onSelectedSectionChange, page, pageListChanging, sessionPhase, template, theme]);

  const draftLoaded = enabled && phase === "ready" && loadedKey !== undefined && loadedIdentity.current === loadedKey;
  return { draftLoaded, error, moduleType, phase, sections, sectionCatalog, slots, template, templateKey, retry: () => setAttempt((value) => value + 1) };
}

function scopeName(scope: SlotDefinition["scope"]) {
  return t(themeSlotScopeLabel(scope));
}

async function loadNavigation(templateKey: string, pageId: string | undefined, locale: string) {
  const [definition, pageDocument] = await Promise.all([
    loadTemplateNavigation(templateKey),
    pageId ? loadEditorPageDocument(pageId, locale) : undefined,
  ]);
  const slots = [...definition.layoutSlots, ...definition.slots];
  const labels = new Map(definition.sections.map((section) => [section.key, section.label]));
  return {
    labels,
    page: pageDocument,
    templateKey: definition.templateKey,
    slots,
    sectionCatalog: definition.sections,
  };
}
