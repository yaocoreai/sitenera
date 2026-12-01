import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { useComponentAgent } from "@admin/common/agent/components";
import { definePageAction, type PageActionResult } from "@admin/common/agent/runtime";
import { Languages, Plus, Repeat, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { cmsApi } from "@admin/api/modules/cms";
import { languageOptionsForCodes } from "@admin/common/utils/languages";
import { t, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@admin/common/ui/dropdown-menu";
import { Input } from "@admin/common/ui/input";
import { Spinner } from "@admin/common/ui/spinner";
import { useCmsSite } from "../../site/site-state";
import { useEditorContentDraft } from "../store/editor-content-draft";
import { useEditorSession } from "../store/editor-session";
import { openThemePreview } from "./editor-preview-open";
import { PreviewWindowButton } from "./editor-preview-window";
import { SidebarEmptyState, SidebarHeader, TooltipIconButton } from "./editor-primitives";

type PageLocaleRow = { locale: string; revision: number };

export function PageLocaleSidebar({ onClose }: { onClose: () => void }) {
  const { activeSite, activeSiteId } = useCmsSite();
  const themeId = useEditorSession((state) => state.theme?.id);
  const pagePath = useEditorSession((state) => state.pages.find((item) => item.id === state.selectedPageId)?.path);
  const pageId = useEditorSession((state) => state.pages.find((item) => item.id === state.selectedPageId)?.pageId);
  const contentLocale = useEditorSession((state) => state.contentLocale);
  const setContentLocale = useEditorSession((state) => state.setContentLocale);
  const defaultLocale = activeSite?.defaultLocale.trim().toLowerCase() ?? "";
  const currentLocale = contentLocale || defaultLocale;
  const [searchQuery, setSearchQuery] = useState("");
  const [rows, setRows] = useState<PageLocaleRow[]>([]);
  const [rowsOwner, setRowsOwner] = useState<string>();
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string>();
  const [busyLocale, setBusyLocale] = useState<string>();
  const supported = useMemo(
    () => (activeSite?.supportedLocales ?? []).map((locale) => locale.trim().toLowerCase()).filter(Boolean),
    [activeSite?.supportedLocales],
  );
  const created = useMemo(() => new Set(rows.map((row) => row.locale)), [rows]);
  const query = searchQuery.toLowerCase().replace(/\s+/g, " ").trim();
  const locales = useMemo(() => [...new Set([defaultLocale, ...rows.map((row) => row.locale)].filter(Boolean))], [defaultLocale, rows]);
  const listed = locales.filter((locale) => languageMatches(locale, query));
  const available = supported.filter((locale) => locale !== defaultLocale && !created.has(locale) && languageMatches(locale, query));

  useEffect(() => {
    if (!pageId) {
      setRows([]);
      setRowsOwner(undefined);
      setPhase("ready");
      return;
    }
    let active = true;
    setPhase("loading");
    setError(undefined);
    void cmsApi.theme.pageLocaleList({ pageId }).then((items) => {
      if (!active) return;
      setRows(items.map((item) => ({ locale: item.locale, revision: item.revision })));
      setRowsOwner(pageId);
      setPhase("ready");
    }).catch((reason: unknown) => {
      if (!active) return;
      setPhase("failed");
      setError(reason instanceof Error ? reason.message : msg("Unable to load languages"));
    });
    return () => {
      active = false;
    };
  }, [pageId]);

  const reload = async () => {
    if (!pageId) return [];
    const items = await cmsApi.theme.pageLocaleList({ pageId });
    if (selectedCmsPageId() !== pageId) return [];
    const next = items.map((item) => ({ locale: item.locale, revision: item.revision }));
    setRows(next);
    setRowsOwner(pageId);
    return next;
  };

  const refuseDirty = () => {
    if (!pageDraftIsDirty()) return false;
    toast.error(t("Save the page before switching language"));
    return true;
  };

  const switchLocale = (locale: string) => {
    if (!pageId || rowsOwner !== pageId || selectedCmsPageId() !== pageId || !locales.includes(locale) || busyLocale) return false;
    if (locale === currentLocale) return true;
    if (refuseDirty()) return false;
    setContentLocale(locale === defaultLocale ? "" : locale);
    return true;
  };
  useComponentAgent("detail", () => ({
    context: { label: "Theme page languages", pageId: pageId ?? null, currentLocale, defaultLocale, total: locales.length },
    actions: {
      listLocales: definePageAction({
        readOnly: true,
        description: "List the source language and existing language versions for this page.",
        input: z.strictObject({ offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(20).default(12) }),
        run: ({ offset, limit }) => ({ status: "ok", output: {
          items: locales.slice(offset, offset + limit).map((locale) => ({ locale, label: languageName(locale) })),
          nextOffset: offset + limit < locales.length ? offset + limit : null,
        } }),
      }),
      selectLocale: definePageAction({
        interfaceOnly: true,
        description: "Switch to an existing page language. Unsaved page slot changes must be saved or discarded by the user first.",
        input: z.strictObject({ locale: z.string().min(1).max(40) }),
        run: ({ locale }): PageActionResult => switchLocale(locale)
          ? { status: "ok", output: { requestedLocale: locale } }
          : { status: "unavailable" },
      }),
    },
  }), Boolean(pageId && rowsOwner === pageId && phase === "ready"));

  return (
    <aside className="w-full">
      <SidebarHeader closeLabel={msg("Close language switcher")} description={t("Choose the language whose page slots are being edited")} onClose={onClose} title={t("Page slots by language")} />
      {!pageId ? (
        <SidebarEmptyState className="py-12" description={t("Select a page before choosing a language.")} title={t("No page")} />
      ) : phase === "loading" ? (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Spinner />
          {t("Loading languages")}
        </div>
      ) : phase === "failed" ? (
        <div className="space-y-3 p-4">
          <SidebarEmptyState className="py-12" description={t(error || msg("Unable to load languages"))} title={t("Languages unavailable")} />
          <Button className="w-full" onClick={() => { void reload().then(() => setPhase("ready")).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : msg("Unable to load languages"))); }} size="sm" type="button" variant="outline">{t("Retry")}</Button>
        </div>
      ) : (
        <div className="space-y-4 p-4 pb-8">
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-8 pl-8 text-sm"
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t("Search languages")}
                value={searchQuery}
              />
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button aria-label={t("Add language")} className="shrink-0" disabled={!available.length || Boolean(busyLocale)} size="icon-sm" type="button" variant="outline">
                  <Plus className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {available.map((locale) => (
                  <DropdownMenuItem key={locale} onSelect={() => { void createLocale(pageId, locale, refuseDirty, setBusyLocale, reload, setContentLocale); }}>
                    <span className="truncate">{languageName(locale)}</span>
                    <span className="text-xs text-muted-foreground">{locale}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="flex flex-col gap-2">
            {listed.map((locale) => {
              const row = rows.find((item) => item.locale === locale);
              const selected = locale === currentLocale;
              return (
                <div
                  className={`flex w-full items-center gap-3 rounded border p-3 text-left transition-colors ${selected ? "border-primary/80 bg-primary/5" : "hover:border-primary/30 hover:bg-accent"}`}
                  key={locale}
                >
                  <Languages className="size-4 shrink-0 text-muted-foreground" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="truncate text-sm font-medium" title={languageName(locale)}>{languageName(locale)}</div>
                    <div className="truncate text-[11px] text-muted-foreground">{locale === defaultLocale ? t("Source locale") : locale}</div>
                  </div>
                  <div className="flex items-center gap-1">
                    <TooltipIconButton
                      className="cursor-pointer"
                      disabled={selected || Boolean(busyLocale)}
                      label={t("Switch to this language")}
                      onClick={() => { switchLocale(locale); }}
                    >
                      <Repeat className="size-3.5" />
                    </TooltipIconButton>
                    <PreviewWindowButton
                      disabled={!activeSite || !activeSiteId || !themeId || !pagePath || Boolean(busyLocale)}
                      onOpen={() => {
                        if (!activeSite || !activeSiteId || !themeId || !pagePath) return;
                        openThemePreview({
                          siteId: activeSiteId,
                          themeId,
                          path: pagePath,
                          locale,
                          site: activeSite,
                        });
                      }}
                    />
                    {row ? (
                      <TooltipIconButton
                        className="cursor-pointer"
                        disabled={Boolean(busyLocale)}
                        label={t("Delete this language")}
                        onClick={() => { void removeLocale(pageId, row, selected, refuseDirty, setBusyLocale, reload, setContentLocale); }}
                      >
                        <Trash2 className="size-3.5" />
                      </TooltipIconButton>
                    ) : null}
                  </div>
                </div>
              );
            })}
            {listed.length === 0 ? (
              <SidebarEmptyState className="py-12" description={t("No matching languages were found. Try different keywords.")} title={t("No languages found")} />
            ) : null}
          </div>
        </div>
      )}
    </aside>
  );
}

function languageName(locale: string) {
  return languageOptionsForCodes([locale])[0]?.label || locale;
}

function languageMatches(locale: string, query: string) {
  if (!query) return true;
  return locale.includes(query) || languageName(locale).toLowerCase().includes(query);
}

function selectedCmsPageId() {
  const session = useEditorSession.getState();
  return session.pages.find((item) => item.id === session.selectedPageId)?.pageId;
}

function pageDraftIsDirty() {
  const draft = useEditorContentDraft.getState();
  return draft.status === "ready" && draft.pageJson !== undefined && draft.pageJson !== draft.baseline.page;
}

async function createLocale(
  pageId: string,
  locale: string,
  refuseDirty: () => boolean,
  setBusyLocale: (locale: string | undefined) => void,
  reload: () => Promise<PageLocaleRow[]>,
  setContentLocale: (locale: string) => void,
) {
  if (refuseDirty()) return;
  setBusyLocale(locale);
  try {
    await cmsApi.theme.pageLocaleCreate({ pageId, locale });
    if (selectedCmsPageId() === pageId) {
      await reload();
      if (selectedCmsPageId() === pageId) setContentLocale(locale);
    }
    toast.success(t("Language created"));
  } catch (reason) {
    toast.error(reason instanceof Error ? t(reason.message) : t("Unable to create language"));
  } finally {
    setBusyLocale(undefined);
  }
}

async function removeLocale(
  pageId: string,
  row: PageLocaleRow,
  selected: boolean,
  refuseDirty: () => boolean,
  setBusyLocale: (locale: string | undefined) => void,
  reload: () => Promise<PageLocaleRow[]>,
  setContentLocale: (locale: string) => void,
) {
  if (refuseDirty()) return;
  setBusyLocale(row.locale);
  try {
    const current = await cmsApi.theme.pageLocaleRead({ pageId, locale: row.locale });
    await cmsApi.theme.pageLocaleDelete({ pageId, locale: row.locale, expectedRevision: current.revision });
    if (selectedCmsPageId() === pageId) {
      await reload();
      if (selected && selectedCmsPageId() === pageId) {
        const draft = useEditorContentDraft.getState();
        if (draft.pageId === pageId && (draft.pageLocale ?? "") === row.locale) draft.discardPageEdits();
        setContentLocale("");
      }
    }
    toast.success(t("Language deleted"));
  } catch (reason) {
    toast.error(reason instanceof Error ? t(reason.message) : t("Unable to delete language"));
  } finally {
    setBusyLocale(undefined);
  }
}
