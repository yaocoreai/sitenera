import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { documentWithConverted, layoutDraftContent, layoutFormFields, layoutMessagesDraftContent, readDocumentSettingBinds, readLayoutDocument, withDocumentSettingBinds, type LayoutDocument } from "../data/layout-document";
import { loadTemplateDefinition, type TemplateDefinition } from "../data/settings";
import { compatibleThemeContent } from "../data/theme-settings";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import { draftPageMatches, editorDraftIdentity } from "../editor/lifecycle";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { useEditorSession } from "../store/editor-session";
import { EditorDocumentForms } from "./editor-document-forms";
import { SidebarEmptyState, SidebarHeader } from "./editor-primitives";
import { useSettingBindFieldAction } from "./editor-setting-bind-sheet";
import { t, msg } from "@admin/common/i18n";

export function TemplateEditorSidebar({ onClose }: { onClose: () => void }) {
  const sessionPhase = useEditorSession((state) => state.phase);
  const themeId = useEditorSession((state) => state.theme?.id);
  const templateId = useEditorSession((state) => state.selectedTemplateId);
  const template = useEditorSession((state) => state.templates.find((item) => item.id === state.selectedTemplateId));
  const draftIdentity = useEditorContentDraft((state) => state.identity);
  const draftStatus = useEditorContentDraft((state) => state.status);
  const retry = useEditorSession((state) => state.retry);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string>();
  const [definition, setDefinition] = useState<TemplateDefinition>();
  const [document, setDocument] = useState<LayoutDocument>();
  const [attempt, setAttempt] = useState(0);
  const shownKey = useRef("");
  const convertedSource = useRef("");
  const targetKey = themeId && template ? `${themeId}:${template.id}` : "";
  const isCurrent = () => {
    const session = useEditorSession.getState();
    return Boolean(targetKey && shownKey.current === targetKey && session.phase === "ready" &&
      session.theme?.id === themeId && session.selectedTemplateId === templateId);
  };

  useEffect(() => {
    if (sessionPhase === "init") {
      shownKey.current = "";
      setPhase("loading");
      setError(undefined);
      return;
    }
    const current = useEditorSession.getState().templates.find((item) => item.id === templateId);
    if (sessionPhase === "failed" || !current || !themeId) {
      shownKey.current = "";
      setPhase("failed");
      setError(useEditorSession.getState().error ?? msg("Template is required"));
      return;
    }
    const key = `${themeId}:${current.id}`;
    const source = templateSourceJson(current);
    if (shownKey.current === key && convertedSource.current === `${attempt}\0${source}`) return;
    let active = true;
    if (shownKey.current !== key) setPhase("loading");
    setError(undefined);
    void loadTemplateDefinition(current.key)
      .then(async (next) => {
        if (!active) return;
        layoutFormFields(next);
        setDefinition(next);
        const loaded = readLayoutDocument(templateSourceJson(current));
        const converted = await compatibleThemeContent("template", current.definitionKey || current.key, loaded.raw);
        if (!active) return;
        setDocument(readLayoutDocument(JSON.stringify(converted)));
        convertedSource.current = `${attempt}\0${templateSourceJson(current)}`;
        shownKey.current = key;
        setPhase("ready");
      })
      .catch((reason: unknown) => {
        if (!active) return;
        shownKey.current = "";
        setPhase("failed");
        setError(reason instanceof Error ? reason.message : msg("Unable to load template settings"));
      });
    return () => {
      active = false;
    };
  }, [attempt, draftIdentity, draftStatus, sessionPhase, templateId, themeId]);

  const bindings = useMemo(() => document ? readDocumentSettingBinds(document.raw) : {}, [document]);
  const { renderFieldAction, sheet } = useSettingBindFieldAction({
    fields: definition?.settings ?? [],
    bindings,
    siteId: template?.siteId,
    onChange: (next) => {
      if (!isCurrent()) return;
      const current = currentTemplate();
      if (!current) return;
      rememberTemplate(JSON.stringify(withDocumentSettingBinds(readLayoutDocument(templateSourceJson(current)).raw, next)));
    },
  });

  return (
    <aside className="w-full">
      <SidebarHeader closeLabel={msg("Close template editor")} description={t("Configure the current template below")} onClose={onClose} title={t("Edit current template")} />
      {phase === "loading" || (phase === "ready" && !isCurrent()) ? (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Spinner />
          {t("Loading template")}</div>
      ) : phase === "failed" || !definition || !document || !template ? (
        <div className="space-y-3 p-4">
          <SidebarEmptyState description={t(error ?? msg("Template settings could not be loaded."))} title={t("Template unavailable")} />
          <Button className="w-full" onClick={() => { if (sessionPhase === "failed") void retry(); else setAttempt((value) => value + 1); }} size="sm" type="button" variant="outline">{t("Retry")}</Button>
        </div>
      ) : (
        <>
          <EditorDocumentForms
            key={targetKey}
            definition={definition}
            document={document}
            formKey={targetKey}
            isCurrent={isCurrent}
            isDraftReady={() => {
              const draft = useEditorContentDraft.getState();
              return draft.status === "ready" && Boolean(draft.identity?.startsWith(`${targetKey}:`));
            }}
            onMessagesChange={(values) => {
              const current = currentTemplate();
              if (!current) return;
              writeTemplateContentIfChanged(current, layoutMessagesDraftContent(definition, values, readLayoutDocument(templateSourceJson(current))));
            }}
            onSettingsChange={(values, changedName) => {
              const current = currentTemplate();
              if (!current) return;
              writeTemplateContentIfChanged(current, layoutDraftContent(definition, values, documentWithConverted(readLayoutDocument(templateSourceJson(current)), document), changedName));
            }}
            renderFieldAction={renderFieldAction}
          />
          {sheet}
        </>
      )}
    </aside>
  );

  function rememberTemplate(contentJson: string) {
    const current = currentTemplate();
    if (!current) return;
    writeTemplateContent(current, contentJson);
    setDocument(readLayoutDocument(contentJson));
  }
}

function currentTemplate() {
  const session = useEditorSession.getState();
  return session.templates.find((item) => item.id === session.selectedTemplateId);
}

function writeTemplateContentIfChanged(template: { id: string; key: string; contentJson: string }, content: { contentJson: string; slotsUnchanged: boolean }) {
  if (content.contentJson === templateSourceJson(template)) return;
  writeTemplateContent(template, content.contentJson, content.slotsUnchanged);
}

function templateSourceJson(template: { id: string; contentJson: string }) {
  const themeId = useEditorSession.getState().theme?.id;
  const draft = useEditorContentDraft.getState();
  if (themeId && draft.status === "ready" && draft.identity?.startsWith(`${themeId}:${template.id}:`)) return draft.document("template");
  return template.contentJson;
}

function writeTemplateContent(template: { id: string; contentJson: string; key: string }, contentJson: string, slotsUnchanged = false) {
  const session = useEditorSession.getState();
  const theme = session.theme;
  if (!theme) throw new Error(msg("Template is required"));
  const draft = useEditorContentDraft.getState();
  if (draft.status === "ready" && draft.identity?.startsWith(`${theme.id}:${template.id}:`)) {
    draft.applyDocument("template", contentJson, slotsUnchanged);
    return;
  }
  const page = session.pages.find((item) => item.id === session.selectedPageId);
  const pageId = template.key === errorTemplateKey ? undefined : page?.pageId;
  const keepPage = pageId !== undefined && draft.status === "ready" && draft.identity?.startsWith(`${theme.id}:`) &&
    draft.pageJson !== undefined && draftPageMatches(draft, pageId, session.contentLocale);
  draft.replaceDocuments({
    catalog: draft.catalog,
    identity: editorDraftIdentity(theme.id, template.id, template.key, page?.pageId),
    labels: new Map(Object.entries(draft.labels)),
    layoutJson: theme.contentJson,
    pageLocale: session.contentLocale ?? "",
    slots: draft.slots,
    templateJson: template.contentJson,
    ...(keepPage ? {
      pageJson: draft.pageJson,
      pageId,
      pageEntryId: draft.pageEntryId,
      pageRevision: draft.pageRevision,
    } : {}),
  });
  useEditorContentDraft.getState().applyDocument("template", contentJson, slotsUnchanged);
}
