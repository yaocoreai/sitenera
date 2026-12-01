import { useRef, useState } from "react";
import { Flame } from "lucide-react";
import { toast } from "sonner";
import { cmsApi } from "@admin/api/modules/cms";
import { retryRevisionConflict } from "../data/template-instances";
import { errorTemplateKey } from "@admin/features/cms/theme/lib/error-template.ts";
import type { ThemeDocumentScope } from "../../contract/theme-scope.ts";
import { omitParagraphContentJson } from "../../contract/setting-content.ts";
import { Button } from "@admin/common/ui/button";
import { draftLocaleMatches, draftPageMatches, editorDraftIdentity, savedPageRevisionApplies } from "../editor/lifecycle";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { peekThemeManifest } from "../data/settings";
import { normalizeNewPageSectionIds, pageSectionIdAllocator } from "../data/slot-navigation";
import { themeTranslationTree } from "../data/theme-translation-tree";
import { useEditorSession } from "../store/editor-session";
import { SidebarHeader } from "./editor-primitives";
import { PublishTranslations, type PublishTranslationsHandle } from "./editor-publish-translations";
import { WarmRunSheet } from "../../warm/warm-sheet";
import { idleWarmRun, type useWarmRun, type WarmPage } from "../../warm/warm-report";
import { t, msg } from "@admin/common/i18n";

const applyPreviewTemplate = msg("Apply the preview template in Page properties before saving page content.");

export function PublishSidebar({ draftLoaded, error, onClose, runSave, saving, pageWarm, publishedThemeId }: {
  draftLoaded: boolean;
  error?: string;
  onClose: () => void;
  runSave: (save: () => Promise<void>) => Promise<void>;
  saving: boolean;
  pageWarm: ReturnType<typeof useWarmRun>;
  publishedThemeId?: string | null;
}) {
  const dirty = useEditorContentDraft((state) => state.dirty());
  const pageDirty = useEditorContentDraft((state) => state.pending().page !== undefined);
  const ready = useEditorContentDraft((state) => state.status === "ready");
  const draftIdentity = useEditorContentDraft((state) => state.identity);
  const theme = useEditorSession((state) => state.theme);
  const template = useEditorSession((state) => state.templates.find((item) => item.id === state.selectedTemplateId));
  const page = useEditorSession((state) => state.pages.find((item) => item.id === state.selectedPageId));
  const [warmSheetPage, setWarmSheetPage] = useState<WarmPage>();
  const translations = useRef<PublishTranslationsHandle>(null);
  const aligned = draftLoaded && ready && theme && template ? draftIdentity === editorDraftIdentity(theme.id, template.id, template.key, page?.pageId) : false;
  const errorTemplate = template?.key === errorTemplateKey;
  const previewOnly = Boolean(page && template && !errorTemplate && page.templateKey !== template.key);
  const blockPageSave = previewOnly && pageDirty;
  const savedParts = t(errorTemplate || previewOnly ? "theme and template content" : "theme, template, and page content");

  const warmPage = page && theme?.id === publishedThemeId && !errorTemplate && !previewOnly
    ? { id: page.pageId, path: page.path }
    : undefined;
  const warmedPage = pageWarm.scope?.pages?.[0];
  const hasRun = !!warmPage && warmedPage?.id === warmPage.id;
  const showWarmSheet = !!warmPage && warmSheetPage?.id === warmPage.id;
  const warmProgress = hasRun && pageWarm.run.running
    ? `${pageWarm.run.completed} / ${pageWarm.run.total || "…"}`
    : undefined;

  async function saveAndWarm() {
    const saved = await saveContent(() => translations.current?.reload());
    if (saved && saved.page.id === warmPage?.id) {
      pageWarm.start({ pages: [saved.page], locale: saved.locale, preparePayload: !saved.locale });
    }
  }

  return (
    <aside className="w-full">
      <SidebarHeader closeLabel={msg("Close publishing panel")} description={t("Save {savedParts}", { savedParts: savedParts })} onClose={onClose} title={t("Publish")} />
      <div className="space-y-4 p-4">
        <p className="text-sm text-muted-foreground">
          {!aligned
            ? t("Content is still loading.")
            : previewOnly
              ? t(applyPreviewTemplate)
              : dirty
                ? t("Content changes stay in the editor until you save.")
                : t("Saving registers the current {savedParts} for translation.", { savedParts: savedParts })}
        </p>
        {error ? <p className="text-sm text-destructive">{t(error)}</p> : null}
        <Button className="w-full" disabled={!aligned || saving || blockPageSave} onClick={() => { void runSave(saveAndWarm); }} type="button">
          {saving ? t("Saving...") : error ? t("Retry") : t("Save")}
        </Button>
        <PublishTranslations ref={translations} />
        {warmPage && (
          <Button type="button" variant="outline" className="w-full justify-start"
            onClick={() => setWarmSheetPage(warmPage)}>
            <Flame aria-hidden />
            <span className="font-normal">{t("Page warm-up")}</span>
            {warmProgress && <span>{warmProgress}</span>}
          </Button>
        )}
        {showWarmSheet && warmSheetPage && (
          <WarmRunSheet scope={{ pages: [warmSheetPage] }} title={t("Warm up")} description={warmSheetPage.path}
            clearPageId={warmSheetPage.id} close={() => setWarmSheetPage(undefined)} control={hasRun ? pageWarm : { ...pageWarm, scope: undefined, run: idleWarmRun }} />
        )}
      </div>
    </aside>
  );
}

async function savePageContent(identity: string, pageId: string, entryId: string, expectedRevision: number, templateKey: string, contentJson: string, translationJson: string) {
  const update = (nextEntryId: string, revision: number) => cmsApi.theme.pageUpdate({
    pageId,
    entryId: nextEntryId,
    expectedRevision: revision,
    contentJson,
    translationJson,
  }) as Promise<{ revision?: unknown }>;
  const saved = await retryRevisionConflict(
    () => update(entryId, expectedRevision),
    async () => {
      const current = await cmsApi.theme.pageRead({ pageId }) as { entryId?: unknown; entryRevision?: unknown; revision?: unknown; templateKey?: unknown };
      if (current.templateKey !== templateKey) throw new Error(msg("The page template has changed. Reopen the page before saving its content."));
      const nextEntryId = typeof current.entryId === "string" ? current.entryId : entryId;
      const revision = Number.isInteger(current.entryRevision) ? Number(current.entryRevision) : Number(current.revision);
      if (!Number.isInteger(revision) || revision < 1) throw new Error(msg("Page revision is missing"));
      return update(nextEntryId, revision);
    },
  );
  if (!Number.isInteger(saved?.revision) || Number(saved.revision) < 1) throw new Error(msg("Page revision is missing"));
  const revision = Number(saved.revision);
  markPageSaved(identity, pageId, "", revision, contentJson);
}

async function saveLocaleContent(identity: string, pageId: string, locale: string, expectedRevision: number, templateKey: string, contentJson: string) {
  const update = (revision: number) => cmsApi.theme.pageLocaleSave({
    pageId,
    locale,
    expectedRevision: revision,
    expectedTemplateKey: templateKey,
    contentJson,
  }) as Promise<{ revision?: unknown }>;
  const saved = await retryRevisionConflict(
    () => update(expectedRevision),
    async () => {
      const current = await cmsApi.theme.pageLocaleRead({ pageId, locale }) as { revision?: unknown };
      const revision = Number(current.revision);
      if (!Number.isInteger(revision) || revision < 1) throw new Error(msg("Page revision is missing"));
      return update(revision);
    },
  );
  if (!Number.isInteger(saved?.revision) || Number(saved.revision) < 1) throw new Error(msg("Page revision is missing"));
  const revision = Number(saved.revision);
  markPageSaved(identity, pageId, locale, revision, contentJson);
}

function markPageSaved(identity: string, pageId: string, locale: string, revision: number, contentJson: string) {
  useEditorContentDraft.setState((state) => state.status === "ready" && savedPageRevisionApplies(state, identity, pageId, locale)
    ? { pageRevision: revision, baseline: { ...state.baseline, page: contentJson } }
    : state);
}

function localeContentSave(identity: string, pageId: string | undefined, locale: string, pageJson: string | undefined, revision: number | undefined, templateKey: string) {
  if (!pageId) return undefined;
  if (!pageJson) throw new Error(msg("Page content is missing"));
  if (revision === undefined || !Number.isInteger(revision) || revision < 1) throw new Error(msg("Page revision is missing"));
  return saveLocaleContent(identity, pageId, locale, revision, templateKey, pageJson);
}

function pageContentSave(identity: string, pageId: string | undefined, pageJson: string | undefined, entryId: string | undefined, revision: number | undefined, templateKey: string) {
  if (!pageId) return undefined;
  if (!pageJson) throw new Error(msg("Page content is missing"));
  if (!entryId || revision === undefined || !Number.isInteger(revision) || revision < 1) throw new Error(msg("Page revision is missing"));
  return savePageContent(identity, pageId, entryId, revision, templateKey, pageJson, translationTree("page", pageJson, templateKey));
}

function translationTree(scope: ThemeDocumentScope, contentJson: string, templateKey: string) {
  const manifest = peekThemeManifest();
  if (!manifest) throw new Error("Theme settings are still loading");
  return JSON.stringify(themeTranslationTree({
    contentJson,
    scope,
    layout: manifest.layout,
    templates: manifest.templates,
    templateKey,
    sections: manifest.sections,
  }));
}

export async function persistEditorLayout(contentJson: string) {
  const session = useEditorSession.getState();
  const theme = session.theme;
  if (!theme || session.phase !== "ready") throw new Error(msg("Theme is required"));
  const template = session.templates.find((item) => item.id === session.selectedTemplateId);
  const layoutJson = omitParagraphContentJson(contentJson);
  const draft = useEditorContentDraft.getState();
  if (layoutJson !== contentJson && draft.status === "ready" && draft.identity?.startsWith(`${theme.id}:`) && draft.layoutJson === contentJson) {
    draft.applyDocument("layout", layoutJson, false, false);
  }
  await session.saveLayoutContent(layoutJson, translationTree("layout", layoutJson, template?.key ?? ""));
  const latest = useEditorContentDraft.getState();
  if (latest.status !== "ready" || !latest.identity?.startsWith(`${theme.id}:`)) return false;
  latest.markSaved({ layout: layoutJson });
  return latest.layoutJson === layoutJson;
}

async function saveContent(
  reloadTranslations: () => void,
) {
  const draft = useEditorContentDraft.getState();
  const session = useEditorSession.getState();
  const template = session.templates.find((item) => item.id === session.selectedTemplateId);
  const page = session.pages.find((item) => item.id === session.selectedPageId);
  const identity = session.theme && template ? editorDraftIdentity(session.theme.id, template.id, template.key, page?.pageId) : undefined;
  const pageId = template?.key === errorTemplateKey ? undefined : page?.pageId;
  if (!identity || draft.status !== "ready" || !session.theme || !template || draft.identity !== identity || !draftPageMatches(draft, pageId, session.contentLocale)) {
    throw new Error(!session.theme ? msg("Theme is required") : template ? msg("Content is still loading") : msg("Template is required"));
  }
  const themeId = session.theme.id;
  const pending = draft.pending();
  const previewOnly = Boolean(page && template.key !== errorTemplateKey && page.templateKey !== template.key);
  if (previewOnly && pending.page !== undefined) {
    throw new Error(applyPreviewTemplate);
  }
  const current = useEditorContentDraft.getState();
  const layoutSource = pending.layout ?? session.theme.contentJson;
  const templateSource = pending.template ?? template.contentJson;
  const pageSource = pending.page ?? current.pageJson;
  const layoutJson = omitParagraphContentJson(layoutSource);
  const templateJson = omitParagraphContentJson(templateSource);
  let pageJson = pageSource === undefined ? undefined : omitParagraphContentJson(pageSource);
  if (!previewOnly && pending.page !== undefined && pageJson !== undefined) {
    let allocateId: (() => string) | undefined;
    pageJson = normalizeNewPageSectionIds(pageJson, current.baseline.page, () =>
      (allocateId ??= pageSectionIdAllocator("page", current))());
  }
  const saveLayout = pending.layout !== undefined || pending.page === undefined;
  const saveTemplate = pending.template !== undefined || pending.page === undefined;
  if (saveLayout && layoutJson !== layoutSource) current.applyDocument("layout", layoutJson, false, false);
  if (saveTemplate && templateJson !== templateSource) current.applyDocument("template", templateJson, false, false);
  if (pageJson !== undefined && pageJson !== pageSource) current.applyDocument("page", pageJson, false, false);
  const contentLocale = session.contentLocale;
  const pageSave = template.key === errorTemplateKey || previewOnly
    ? undefined
    : contentLocale
      ? localeContentSave(identity, page?.pageId, contentLocale, pageJson, current.pageRevision, template.key)
      : pageContentSave(identity, page?.pageId, pageJson, current.pageEntryId, current.pageRevision, template.key);
  const saves: Promise<unknown>[] = [];
  if (saveLayout) {
    saves.push(persistEditorLayout(layoutJson));
  }
  if (saveTemplate) {
    saves.push(session.saveTemplateContent(template.id, templateJson, translationTree("template", templateJson, template.key)).then(() => {
      const latest = useEditorContentDraft.getState();
      if (latest.status === "ready" && latest.identity?.startsWith(`${themeId}:${template.id}:`)) {
        latest.markSaved({ template: templateJson });
      }
    }));
  }
  if (pageSave) saves.push(pageSave);
  const results = await Promise.allSettled(saves);
  const latest = useEditorContentDraft.getState();
  const sameDraft = latest.identity === identity && draftLocaleMatches(latest.pageLocale, contentLocale);
  if (sameDraft && results.some((result) => result.status === "fulfilled")) reloadTranslations();
  const failed = results.flatMap((result) => result.status === "rejected" ? [result.reason instanceof Error ? result.reason.message : msg("Unable to save content")] : []);
  if (failed.length) throw new Error([...new Set(failed)].join("\n"));
  if (sameDraft && !latest.dirty()) toast.success(t("Content saved"));
  if (!pageSave || !page) return undefined;
  return {
    page: { id: page.pageId, path: page.path },
    locale: !saveLayout && !saveTemplate ? contentLocale || undefined : undefined,
  };
}
