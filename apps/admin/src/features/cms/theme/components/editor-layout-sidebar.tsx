import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { documentWithConverted, layoutDraftContent, layoutFormFields, layoutMessagesDraftContent, readDocumentSettingBinds, readLayoutDocument, withDocumentSettingBinds, type LayoutDocument } from "../data/layout-document";
import { loadLayoutDefinition, type LayoutDefinition } from "../data/settings";
import { compatibleThemeContent } from "../data/theme-settings";
import { editorDraftIdentity } from "../editor/lifecycle";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { useEditorSession } from "../store/editor-session";
import { EditorDocumentForms } from "./editor-document-forms";
import { SidebarEmptyState, SidebarHeader } from "./editor-primitives";
import { useSettingBindFieldAction } from "./editor-setting-bind-sheet";
import { t, msg } from "@admin/common/i18n";

export function appliedLayoutContent() {
  const theme = useEditorSession.getState().theme;
  if (!theme) return "";
  const draft = useEditorContentDraft.getState();
  if (draft.status === "ready" && draft.identity?.startsWith(`${theme.id}:`)) return draft.layoutJson;
  return theme.contentJson;
}

export function LayoutEditorSidebar({ onClose }: { onClose: () => void }) {
  const sessionPhase = useEditorSession((state) => state.phase);
  const theme = useEditorSession((state) => state.theme);
  const draftIdentity = useEditorContentDraft((state) => state.identity);
  const draftStatus = useEditorContentDraft((state) => state.status);
  const retry = useEditorSession((state) => state.retry);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string>();
  const [definition, setDefinition] = useState<LayoutDefinition>();
  const [document, setDocument] = useState<LayoutDocument>();
  const [attempt, setAttempt] = useState(0);
  const shownKey = useRef("");
  const convertedSource = useRef("");
  const isCurrent = () => {
    const session = useEditorSession.getState();
    return Boolean(theme && shownKey.current === theme.id && session.phase === "ready" && session.theme?.id === theme.id);
  };

  useEffect(() => {
    if (sessionPhase === "init") {
      shownKey.current = "";
      setPhase("loading");
      setError(undefined);
      return;
    }
    const current = useEditorSession.getState().theme;
    if (sessionPhase === "failed" || !current) {
      shownKey.current = "";
      setPhase("failed");
      setError(useEditorSession.getState().error ?? msg("Theme is required"));
      return;
    }
    const source = layoutSourceJson();
    if (shownKey.current === current.id && convertedSource.current === `${attempt}\0${source}`) return;
    let active = true;
    if (shownKey.current !== current.id) setPhase("loading");
    setError(undefined);
    void loadLayoutDefinition()
      .then(async (next) => {
        if (!active) return;
        layoutFormFields(next);
        setDefinition(next);
        const loaded = readLayoutDocument(layoutSourceJson());
        const converted = await compatibleThemeContent("layout", "layout", loaded.raw);
        if (!active) return;
        setDocument(readLayoutDocument(JSON.stringify(converted)));
        convertedSource.current = `${attempt}\0${layoutSourceJson()}`;
        shownKey.current = current.id;
        setPhase("ready");
      })
      .catch((reason: unknown) => {
        if (!active) return;
        shownKey.current = "";
        setPhase("failed");
        setError(reason instanceof Error ? reason.message : msg("Unable to load theme settings"));
      });
    return () => {
      active = false;
    };
  }, [attempt, draftIdentity, draftStatus, sessionPhase, theme?.id]);

  const bindings = useMemo(() => document ? readDocumentSettingBinds(document.raw) : {}, [document]);
  const { renderFieldAction, sheet } = useSettingBindFieldAction({
    fields: definition?.settings ?? [],
    bindings,
    siteId: theme?.siteId,
    onChange: (next) => {
      if (!isCurrent()) return;
      rememberLayout(JSON.stringify(withDocumentSettingBinds(readLayoutDocument(layoutSourceJson()).raw, next)));
    },
  });

  return (
    <aside className="w-full">
      <SidebarHeader closeLabel={msg("Close theme configuration")} description={t("Configure the site-wide theme below")} onClose={onClose} title={t("Theme configuration")} />
      {phase === "loading" || (phase === "ready" && !isCurrent()) ? (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Spinner />
          {t("Loading theme")}</div>
      ) : phase === "failed" || !definition || !document || !theme ? (
        <div className="space-y-3 p-4">
          <SidebarEmptyState description={t(error ?? msg("Theme settings could not be loaded."))} title={t("Theme unavailable")} />
          <Button className="w-full" onClick={() => { if (sessionPhase === "failed") void retry(); else setAttempt((value) => value + 1); }} size="sm" type="button" variant="outline">{t("Retry")}</Button>
        </div>
      ) : (
        <>
          <EditorDocumentForms
            key={theme.id}
            definition={definition}
            document={document}
            formKey={theme.id}
            isCurrent={isCurrent}
            isDraftReady={() => {
              const draft = useEditorContentDraft.getState();
              return draft.status === "ready" && Boolean(draft.identity?.startsWith(`${theme.id}:`));
            }}
            onMessagesChange={(values) => {
              commitLayoutIfChanged(layoutMessagesDraftContent(definition, values, readLayoutDocument(layoutSourceJson())));
            }}
            onSettingsChange={(values, changedName) => {
              const source = readLayoutDocument(layoutSourceJson());
              commitLayoutIfChanged(layoutDraftContent(definition, values, documentWithConverted(source, document), changedName));
            }}
            renderFieldAction={renderFieldAction}
          />
          {sheet}
        </>
      )}
    </aside>
  );

  function rememberLayout(contentJson: string) {
    writeLayoutContent(contentJson, false);
    setDocument(readLayoutDocument(contentJson));
  }
}

function layoutSourceJson() {
  const theme = useEditorSession.getState().theme;
  if (!theme) throw new Error(msg("Theme is required"));
  const draft = useEditorContentDraft.getState();
  if (draft.status === "ready" && draft.identity?.startsWith(`${theme.id}:`)) return draft.document("layout");
  return theme.contentJson;
}

function commitLayoutIfChanged(content: { contentJson: string; slotsUnchanged: boolean }) {
  if (content.contentJson === layoutSourceJson()) return;
  writeLayoutContent(content.contentJson, content.slotsUnchanged);
}

function writeLayoutContent(contentJson: string, slotsUnchanged = false) {
  const session = useEditorSession.getState();
  const theme = session.theme;
  if (!theme) throw new Error(msg("Theme is required"));
  const draft = useEditorContentDraft.getState();
  if (draft.status === "ready" && draft.identity?.startsWith(`${theme.id}:`)) {
    draft.applyDocument("layout", contentJson, slotsUnchanged);
    return;
  }
  const template = session.templates.find((item) => item.id === session.selectedTemplateId);
  const page = session.pages.find((item) => item.id === session.selectedPageId);
  draft.replaceDocuments({
    catalog: draft.catalog,
    identity: template ? editorDraftIdentity(theme.id, template.id, template.key, page?.pageId) : `${theme.id}:`,
    labels: new Map(Object.entries(draft.labels)),
    layoutJson: theme.contentJson,
    pageLocale: session.contentLocale ?? "",
    slots: draft.slots,
    templateJson: template?.contentJson ?? "{}",
  });
  useEditorContentDraft.getState().applyDocument("layout", contentJson, slotsUnchanged);
}
