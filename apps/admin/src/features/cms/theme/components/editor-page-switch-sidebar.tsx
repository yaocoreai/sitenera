import { useEffect, useState, type ReactNode } from "react";
import { t, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { useCmsSite } from "../../site/site-state";
import { listModulePages, type EditorPage } from "../data/template-instances";
import { shareModulePageList } from "../canvas/page-list";
import { pageSwitchOwnedPages } from "../lib/page-switch-window";
import { useEditorSession } from "../store/editor-session";
import { PageSwitchPicker } from "./editor-page-switch-list";
import { SidebarEmptyState, SidebarHeader } from "./editor-primitives";

export function PageSwitchSidebar({
  description,
  moduleId,
  onClose,
  onSwitch,
  purpose = "switch",
  title,
}: {
  description?: ReactNode;
  moduleId?: string;
  onClose: () => void;
  onSwitch?: (pageId: string) => void;
  purpose?: "add" | "switch";
  title?: ReactNode;
}) {
  const { activeSite, activeSiteId } = useCmsSite();
  const themeId = useEditorSession((state) => state.theme?.id);
  const contentLocale = useEditorSession((state) => state.contentLocale);
  const phase = useEditorSession((state) => state.phase);
  const sessionPages = useEditorSession((state) => state.pages);
  const sessionModuleKey = useEditorSession((state) => state.modules.find((item) => item.id === state.selectedModuleId)?.key);
  const sessionPageId = useEditorSession((state) => state.selectedPageId);
  const pagesError = useEditorSession((state) => state.pagesError);
  const pagesLoading = useEditorSession((state) => state.pagesLoading);
  const switchPage = useEditorSession((state) => state.switchPage);
  const reloadPages = useEditorSession((state) => state.reloadPages);
  const module = useEditorSession((state) => moduleId ? state.modules.find((item) => item.id === moduleId) : undefined);
  const listed = useListedModulePages(moduleId);
  const pickingModule = Boolean(moduleId);
  const loading = pickingModule ? listed.loading : phase === "init" || pagesLoading;
  const error = pickingModule ? listed.error : pagesError;
  const pages = pickingModule ? listed.pages : sessionPages;

  return (
    <aside className="w-full">
      <SidebarHeader
        closeLabel={msg("Close page switcher")}
        description={description ?? (pickingModule ? (module?.name ? <span>{module.name}</span> : "No module") : t("Change the page currently being edited"))}
        onClose={onClose}
        title={title ?? t("Switch page")}
      />
      {loading ? (
        <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Spinner />
          {t("Loading pages")}
        </div>
      ) : error ? (
        <div className="space-y-3 p-4">
          <SidebarEmptyState className="py-12" description={t(error)} title={t("Pages unavailable")} />
          <Button className="w-full" onClick={() => { if (pickingModule) listed.reload(); else void reloadPages(); }} size="sm" type="button" variant="outline">{t("Retry")}</Button>
        </div>
      ) : pages.length === 0 ? (
        <SidebarEmptyState className="py-12" description={t("This module has no pages yet.")} title={t("No pages")} />
      ) : (
        <div className="p-4 pb-8">
          <PageSwitchPicker
            activeSite={activeSite}
            activeSiteId={activeSiteId}
            contentLocale={contentLocale}
            moduleKey={pickingModule ? module?.key : sessionModuleKey}
            onSwitch={pickingModule ? (onSwitch ?? (() => undefined)) : switchPage}
            pages={pages}
            purpose={purpose}
            selectedPageId={pickingModule ? null : sessionPageId}
            themeId={themeId}
          />
        </div>
      )}
    </aside>
  );
}

function useListedModulePages(moduleId?: string) {
  const [attempt, setAttempt] = useState(0);
  const pagesOwnerId = useEditorSession((state) => state.pagesOwnerId);
  const pagesLoading = useEditorSession((state) => state.pagesLoading);
  const pagesError = useEditorSession((state) => state.pagesError);
  const sessionPages = useEditorSession((state) => state.pages);
  const owned = pageSwitchOwnedPages({
    moduleId,
    ownerId: pagesOwnerId,
    loading: pagesLoading,
    error: pagesError,
    pages: sessionPages,
    reload: attempt > 0,
  });
  const [state, setState] = useState<{ error: string | null; loading: boolean; pages: readonly EditorPage[] }>({
    error: null,
    loading: Boolean(moduleId) && !owned,
    pages: owned ?? [],
  });
  useEffect(() => {
    if (!moduleId) return;
    if (owned) {
      setState((current) => current.pages === owned && !current.loading && !current.error ? current : {
        error: null,
        loading: false,
        pages: owned,
      });
      return;
    }
    let cancelled = false;
    setState({ error: null, loading: true, pages: [] });
    shareModulePageList(moduleId, () => listModulePages(moduleId)).then((pages) => {
      if (!cancelled) setState({ error: null, loading: false, pages });
    }).catch((reason: unknown) => {
      if (!cancelled) setState({
        error: reason instanceof Error ? reason.message : msg("Unable to load pages"),
        loading: false,
        pages: [],
      });
    });
    return () => {
      cancelled = true;
    };
  }, [attempt, moduleId, owned]);
  return {
    ...state,
    reload: () => setAttempt((current) => current + 1),
  };
}
