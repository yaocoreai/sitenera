import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Copy, Pencil } from "lucide-react";
import { toast } from "sonner";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { Field, FieldLabel } from "@admin/common/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@admin/common/ui/input-group";
import { Textarea } from "@admin/common/ui/textarea";
import { Spinner } from "@admin/common/ui/spinner";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";
import { layoutDraftRecord, layoutFormFields, layoutMessagesDraftRecord, readDocumentSettingBinds, readStringRecord, withDocumentSettingBinds, type LayoutDocument } from "../data/layout-document";
import { loadTemplateNavigation, messageRecord, readDefaults, themeSlotScopeLabel, type SectionDefinition, type SlotDefinition } from "../data/settings";
import { compatibleThemeContent } from "../data/theme-settings";
import { sameJsonValue, sectionAnchor, sectionKey } from "../data/slot-navigation";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { useEditorSession } from "../store/editor-session";
import { sectionEditorTarget, selectedEditorDraftIdentity } from "../editor/lifecycle";
import { EditorDocumentForms } from "./editor-document-forms";
import { SidebarEmptyState, SidebarHeader } from "./editor-primitives";
import { useSettingBindFieldAction } from "./editor-setting-bind-sheet";
import { t, useUiText, msg } from "@admin/common/i18n";

export function SectionEditorSidebar({
  onClose,
  sectionId,
}: {
  onClose: () => void;
  sectionId: string;
}) {
  const sessionPhase = useEditorSession((state) => state.phase);
  const theme = useEditorSession((state) => state.theme);
  const templateKey = useEditorSession((state) => state.templates.find((item) => item.id === state.selectedTemplateId)?.key);
  const sessionTarget = useEditorSession(sectionSessionTarget);
  const draftTarget = useEditorContentDraft(sectionDraftTarget);
  const selectedKey = useEditorContentDraft((state) => state.sections.find((item) => sectionKey(item.scope, item.slot, item.id) === sectionId)?.key);
  const previewOnly = sectionId.startsWith("preview:");
  const previewComponentKey = previewOnly ? sectionId.slice("preview:".length) : "";
  const targetKey = sectionEditorTarget(sessionTarget, draftTarget, previewOnly);
  const retry = useEditorSession((state) => state.retry);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string>();
  const [definition, setDefinition] = useState<SectionDefinition>();
  const [document, setDocument] = useState<LayoutDocument>();
  const [scope, setScope] = useState<SlotDefinition["scope"]>("page");
  const [slotLabel, setSlotLabel] = useState("");
  const [componentKey, setComponentKey] = useState("");
  const [title, setTitle] = useState("");
  const [storedId, setStoredId] = useState("");
  const [anchorDialogOpen, setAnchorDialogOpen] = useState(false);
  const [anchorDraft, setAnchorDraft] = useState("");
  const [slotKey, setSlotKey] = useState("");
  const [attempt, setAttempt] = useState(0);
  const loadedKey = useRef("");
  const loadedTarget = useRef("");
  const loadedSection = useRef<Record<string, unknown> | undefined>(undefined);
  const uiText = useUiText();
  const customAnchor = document?.settings.blockId;
  const anchor = typeof customAnchor === "string" && customAnchor.trim()
    ? customAnchor.trim()
    : sectionAnchor(storedId);
  const isCurrent = () => {
    const draft = useEditorContentDraft.getState();
    const currentTarget = sectionEditorTarget(
      sectionSessionTarget(useEditorSession.getState()),
      sectionDraftTarget(draft),
      previewOnly,
    );
    return Boolean(targetKey && loadedTarget.current === targetKey && currentTarget === targetKey && (previewOnly
        ? sectionId === `preview:${componentKey}`
        : draft.sections.some((item) => item.key === componentKey && sectionKey(item.scope, item.slot, item.id) === sectionId)));
  };

  useEffect(() => {
    if (sessionPhase === "failed" || (!templateKey && sessionPhase === "ready")) {
      loadedKey.current = "";
      loadedTarget.current = "";
      setPhase("failed");
      setError(useEditorSession.getState().error ?? msg("Template is required"));
      return;
    }
    if (!targetKey || !templateKey) {
      loadedKey.current = "";
      loadedTarget.current = "";
      setPhase("loading");
      setError(undefined);
      return;
    }
    const key = `${targetKey}\0${sectionId}\0${templateKey}\0${selectedKey ?? ""}\0${attempt}\0${sectionEditorSource(sectionId)}`;
    if (loadedKey.current === key) return;
    let active = true;
    setPhase("loading");
    setError(undefined);
    void loadSectionEditor(sectionId, templateKey, previewComponentKey).then((loaded) => {
      const currentTarget = sectionEditorTarget(
        sectionSessionTarget(useEditorSession.getState()),
        sectionDraftTarget(useEditorContentDraft.getState()),
        previewOnly,
      );
      if (!active || currentTarget !== targetKey) return;
      loadedKey.current = key;
      loadedTarget.current = targetKey;
      loadedSection.current = loaded.stored;
      layoutFormFields(loaded.definition);
      setDefinition(loaded.definition);
      setDocument(loaded.document);
      setScope(loaded.scope);
      setStoredId(loaded.id);
      setSlotKey(loaded.slot);
      setSlotLabel(loaded.slotLabel);
      setComponentKey(loaded.key);
      setTitle(loaded.title);
      setPhase("ready");
    }).catch((reason: unknown) => {
      if (!active) return;
      setPhase("failed");
      setError(reason instanceof Error ? reason.message : msg("Unable to load component settings"));
    });
    return () => {
      active = false;
    };
  }, [attempt, previewComponentKey, sectionId, selectedKey, sessionPhase, targetKey, templateKey]);

  const bindings = useMemo(() => document ? readDocumentSettingBinds(document.raw) : {}, [document]);
  const { renderFieldAction, sheet } = useSettingBindFieldAction({
    fields: definition?.settings ?? [],
    bindings,
    siteId: theme?.siteId,
    onChange: (next) => {
      if (!isCurrent()) return;
      const source = currentSectionDocument();
      const section = withDocumentSettingBinds(source.document.raw, next);
      writeSectionContent(section, source.stored);
      setDocument(sectionDocument(section));
    },
  });

  return (
    <aside className="w-full">
      <SidebarHeader closeLabel={msg("Close component editor")} description={slotLabel ? <>{scopeName(scope)} / {uiText(slotLabel)} / <span className="font-mono">{componentKey}</span></> : msg("Component settings")} onClose={onClose} title={title || msg("Component")} />
      {phase === "loading" || (phase === "ready" && !isCurrent()) ? (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Spinner />
          {t("Loading component")}</div>
      ) : phase === "failed" || !definition || !document || !theme ? (
        <div className="space-y-3 p-4">
          <SidebarEmptyState description={t(error ?? msg("Component settings could not be loaded."))} title={t("Component unavailable")} />
          <Button className="w-full" onClick={() => { if (sessionPhase === "failed") void retry(); else setAttempt((value) => value + 1); }} size="sm" type="button" variant="outline">{t("Retry")}</Button>
        </div>
      ) : (
        <>
          <EditorDocumentForms
            key={`${targetKey}:${sectionId}`}
            definition={definition}
            document={document}
            formKey={`${targetKey}:${sectionId}`}
            isCurrent={isCurrent}
            onMessagesChange={(values) => {
              const source = currentSectionDocument();
              writeSectionContent(layoutMessagesDraftRecord(definition, values, source.document), source.stored);
            }}
            onSettingsChange={(values, changedName) => {
              const source = currentSectionDocument();
              writeSectionContent(layoutDraftRecord(definition, values, source.document, changedName), source.stored);
            }}
            renderFieldAction={renderFieldAction}
            settingsFooter={anchor && <SectionAnchorControl
              value={`#${anchor}`}
              onEdit={() => {
                setAnchorDraft(anchor);
                setAnchorDialogOpen(true);
              }}
            />}
          />
          {sheet}
          <PageDialog
            open={anchorDialogOpen}
            onOpenChange={setAnchorDialogOpen}
            title={t("Edit page anchor")}
            description={t("Only lowercase English letters and hyphens are allowed. Other characters are cleaned automatically.")}
            footer={
              <>
                <Button onClick={() => setAnchorDialogOpen(false)} type="button" variant="outline">{t("Cancel")}</Button>
                <Button onClick={saveAnchor} type="button">{t("Save")}</Button>
              </>
            }
          >
            <Textarea
              aria-label={t("Page anchor")}
              className="font-mono"
              onChange={(event) => setAnchorDraft(normalizePageAnchor(event.target.value))}
              placeholder="section-anchor"
              rows={2}
              value={anchorDraft}
            />
          </PageDialog>
        </>
      )}
    </aside>
  );

  function currentSectionDocument() {
    const draft = useEditorContentDraft.getState();
    if (previewOnly) {
      const preview = canvasPreviewSectionRecord(draft, componentKey);
      if (preview) return { document: sectionDocument(preview), stored: undefined };
      if (!document) throw new Error(msg("Component is missing"));
      return { document, stored: undefined };
    }
    const stored = draft.storedSection(scope, slotKey, storedId);
    if (document && (!stored || (loadedSection.current && sameJsonValue(stored, loadedSection.current)))) return { document, stored };
    if (!stored) throw new Error(msg("Component is missing"));
    return { document: sectionDocument(stored), stored };
  }

  function writeSectionContent(nextSection: Record<string, unknown>, stored: Record<string, unknown> | undefined) {
    if (nextSection.id !== storedId) throw new Error(msg("Component is missing"));
    if (previewOnly) {
      const settings = nextSection.settings && typeof nextSection.settings === "object" && !Array.isArray(nextSection.settings)
        ? nextSection.settings as Record<string, unknown>
        : {};
      const settingBinds = readDocumentSettingBinds(nextSection);
      useEditorContentDraft.getState().setCanvasPreviewSection({
        id: storedId,
        key: componentKey,
        setting: settings,
        ...(Object.keys(settingBinds).length ? { settingBinds } : {}),
        messages: readStringRecord(nextSection.messages),
      });
      setDocument(sectionDocument(nextSection));
      return;
    }
    if (stored && sameJsonValue(stored, nextSection)) return;
    useEditorContentDraft.getState().updateSection(sectionId, nextSection);
  }

  function saveAnchor() {
    if (!isCurrent()) return;
    const source = currentSectionDocument();
    const settings = { ...source.document.settings };
    const nextAnchor = normalizePageAnchor(anchorDraft).replace(/-+$/g, "");
    if (nextAnchor && nextAnchor !== storedId) settings.blockId = nextAnchor;
    else settings.blockId = "";
    writeSectionContent({ ...source.document.raw, settings }, source.stored);
    setDocument(sectionDocument({ ...source.document.raw, settings }));
    setAnchorDialogOpen(false);
  }
}

function sectionSessionTarget(state: ReturnType<typeof useEditorSession.getState>) {
  const identity = selectedEditorDraftIdentity(state);
  return identity ? JSON.stringify([identity, state.contentLocale ?? ""]) : "";
}

function sectionDraftTarget(state: ReturnType<typeof useEditorContentDraft.getState>) {
  return state.status === "ready" && state.identity ? JSON.stringify([state.identity, state.pageLocale ?? ""]) : "";
}

async function loadSectionEditor(sectionId: string, templateKey: string, previewComponentKey = "") {
  const navigation = await loadTemplateNavigation(templateKey);
  const draft = useEditorContentDraft.getState();
  const section = draft.sections.find((item) => sectionKey(item.scope, item.slot, item.id) === sectionId);
  const key = section?.key ?? previewComponentKey;
  if (!key) throw new Error(msg("Component is missing"));
  const definition = navigation.sections.find((item) => item.key === key);
  if (!definition) throw new Error(msg("Component definition is missing"));
  const previewStored = previewComponentKey ? canvasPreviewSectionRecord(draft, previewComponentKey) ?? {
    id: `preview-${previewComponentKey}`,
    key: previewComponentKey,
    settings: readDefaults(definition.settings),
    settingBinds: definition.settingBinds ?? {},
    messages: messageRecord(definition.messages),
  } : undefined;
  const stored = section ? draft.storedSection(section.scope, section.slot, section.id) : previewStored;
  if (!stored) throw new Error(msg("Component is missing"));
  const converted = await compatibleThemeContent("section", key, stored);
  const slots = [...navigation.layoutSlots, ...navigation.slots];
  const slot = section ? slots.find((item) => item.key === section.slot && item.scope === section.scope) : undefined;
  return {
    definition: { ...definition, settings: definition.settings.filter((field) => field.id !== "blockId") },
    document: sectionDocument(converted),
    stored,
    id: section?.id ?? `preview-${key}`,
    slot: section?.slot ?? "preview",
    scope: section?.scope ?? "template",
    key,
    slotLabel: slot?.label || (section ? section.slot : msg("Canvas preview")),
    title: definition.label || key,
  };
}

function canvasPreviewSectionRecord(draft: ReturnType<typeof useEditorContentDraft.getState>, key: string) {
  const preview = draft.canvasPreviewSections[key];
  if (!preview) return undefined;
  const { setting, ...section } = preview;
  return { ...section, settings: setting };
}

function SectionAnchorControl({ value, onEdit }: { value: string; onEdit: () => void }) {
  const id = useId();
  return (
    <Field className="mt-4 gap-2">
      <FieldLabel htmlFor={id}>{t("Page anchor")}</FieldLabel>
      <InputGroup>
        <InputGroupInput id={id} className="font-mono" readOnly value={value} />
        <InputGroupAddon align="inline-end" className="gap-0">
          <InputGroupButton aria-label={t("Edit page anchor")} title={t("Edit page anchor")} className="text-foreground" onClick={onEdit} size="icon-xs" type="button" variant="ghost">
            <Pencil className="size-3" />
          </InputGroupButton>
          <InputGroupButton
            aria-label={t("Copy page anchor")}
            title={t("Copy page anchor")}
            className="text-foreground"
            onClick={() => void copyTextToClipboard(value).then(
              () => toast.success(t("Copied")),
              () => toast.error(t("Copy failed")),
            )}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <Copy className="size-3" />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </Field>
  );
}

function normalizePageAnchor(value: string) {
  return value.toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-+/g, "");
}

function sectionEditorSource(sectionId: string) {
  const draft = useEditorContentDraft.getState();
  const section = draft.sections.find((item) => sectionKey(item.scope, item.slot, item.id) === sectionId);
  if (!section) return "";
  const stored = draft.storedSection(section.scope, section.slot, section.id);
  return stored ? JSON.stringify(stored) : "";
}

function sectionDocument(section: Record<string, unknown>): LayoutDocument {
  const settings = section.settings;
  return {
    messages: readStringRecord(section.messages),
    raw: section,
    settings: settings && typeof settings === "object" && !Array.isArray(settings) ? settings as Record<string, unknown> : {},
  };
}

function scopeName(scope: SlotDefinition["scope"]) {
  return t(themeSlotScopeLabel(scope));
}
