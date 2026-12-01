import { useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { AccessPageGuard, useAccess } from "@admin/common/access";
import { useRouter } from "@admin/common/navigation";
import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { primarySiteHost } from "../../site/lib/site";
import { invalidateCmsSiteQueries, useCmsSite } from "../../site/site-state";
import { startThemeSync, ThemeSyncDialog, type CmsSyncMode } from "../../sync";
import { ThemeHome } from "../components/theme-home";
import {
  THEME_COPY_ACTION,
  THEME_EDIT_ACTION,
  THEME_MENU_NODE_KEY,
  THEME_PREVIEW_ACTION,
  type ThemeRow,
  toErrorMessage,
} from "../lib/theme";
import { createThemePreviewUrl } from "../data/preview-publish";
import { cmsApi } from "@admin/api/modules/cms";
import { t, msg } from "@admin/common/i18n";
import { themeListQueryOptions } from "../lib/theme-list";

export default function ThemeManagementPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const router = useRouter();
  const { canAccessAction } = useAccess();
  const { activeSiteId, activeSite: selectedSite, isLoading: sitesLoading, error: sitesError } = useCmsSite();
  const canCopy = canAccessAction(THEME_COPY_ACTION).allowed;
  const canEdit = canAccessAction(THEME_EDIT_ACTION).allowed;
  const canPreview = canAccessAction(THEME_PREVIEW_ACTION).allowed;
  const [previewThemeId, setPreviewThemeId] = useState<string>();

  const themesQuery = useQuery({
    ...themeListQueryOptions(activeSiteId ?? ""),
    enabled: Boolean(activeSiteId),
  });
  const copyMutation = useMutation({
    mutationFn: (theme: ThemeRow) => cmsApi.theme.copy({ themeId: theme.id }),
    onSuccess: async (theme) => {
      toast.success(t("Theme copied as {name}", { name: theme.name }));
      await queryClient.invalidateQueries({
        queryKey: ["cms", "themes", theme.siteId],
      });
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Failed to copy theme"))),
  });
  const renameMutation = useMutation({
    mutationFn: (input: { theme: ThemeRow; name: string }) =>
      cmsApi.theme.update({
        themeId: input.theme.id,
        expectedRevision: Number(input.theme.revision),
        name: input.name,
      }),
    onSuccess: async (theme) => {
      toast.success(t("Theme renamed to {name}", { name: theme.name }));
      await queryClient.invalidateQueries({
        queryKey: ["cms", "themes", theme.siteId],
      });
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Failed to rename theme"))),
  });
  const removeMutation = useMutation({
    mutationFn: (theme: ThemeRow) => cmsApi.theme.delete({
      themeId: theme.id,
      expectedRevision: Number(theme.revision),
    }),
    onSuccess: async () => {
      toast.success(t("Theme removed"));
      await queryClient.invalidateQueries({ queryKey: ["cms", "themes", activeSiteId] });
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Failed to remove theme"))),
  });
  const publishMutation = useMutation({
    mutationFn: (themeId: string) => cmsApi.theme.publish({ themeId }),
    onSuccess: async () => {
      toast.success(t("Theme published"));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["cms", "themes", activeSiteId] }),
        invalidateCmsSiteQueries(queryClient),
      ]);
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Failed to publish theme"))),
  });

  const rows = themesQuery.data?.items ?? [];
  const publishedThemeId = selectedSite?.publishedThemeId ?? undefined;
  const published = rows.find((theme: ThemeRow) => theme.id === publishedThemeId);
  const drafts = rows.filter((theme: ThemeRow) => theme.id !== publishedThemeId);
  const host = selectedSite ? primarySiteHost(selectedSite) : undefined;
  const publicPreviewUrl = selectedSite?.publicOrigin ? new URL("/", selectedSite.publicOrigin).href : undefined;
  const previewThemeIds = useMemo(() => {
    const ids: string[] = [];
    if (published) ids.push(published.id);
    for (const theme of drafts) ids.push(theme.id);
    return ids;
  }, [drafts, published]);
  const previewQueries = useQueries({
    queries: previewThemeIds.map((themeId) => ({
      queryKey: ["cms", "theme-preview", activeSiteId, themeId],
      queryFn: () => createThemePreviewUrl({ siteId: activeSiteId ?? "", themeId, path: "/", site: selectedSite! }),
      enabled: Boolean(activeSiteId && selectedSite),
      staleTime: 60 * 60 * 1000,
    })),
  });
  const previewUrls = useMemo(() => {
    const urls = new Map<string, string>();
    previewThemeIds.forEach((themeId, index) => {
      const url = previewQueries[index]?.data?.url;
      if (typeof url === "string" && url) urls.set(themeId, url);
    });
    return urls;
  }, [previewQueries, previewThemeIds]);
  const previewSrc = (theme?: ThemeRow) => {
    if (!theme) return themesQuery.isLoading ? undefined : publicPreviewUrl;
    const index = previewThemeIds.indexOf(theme.id);
    const query = index >= 0 ? previewQueries[index] : undefined;
    const ticketUrl = query?.data?.url;
    if (typeof ticketUrl === "string" && ticketUrl) return ticketUrl;
    if (query?.isLoading) return undefined;
    if (theme.id !== published?.id) return undefined;
    return publicPreviewUrl;
  };
  const pendingThemeId = copyMutation.isPending
    ? copyMutation.variables?.id
    : publishMutation.isPending
      ? publishMutation.variables
      : renameMutation.isPending
        ? renameMutation.variables?.theme.id
        : removeMutation.isPending
          ? removeMutation.variables?.id
          : null;
  const publishingThemeId = publishMutation.isPending ? publishMutation.variables : null;
  const isLoading = themesQuery.data === undefined && (sitesLoading || themesQuery.isLoading);
  const siteLoadFailed = Boolean(sitesError) && !selectedSite;
  const isError = siteLoadFailed || (themesQuery.isError && themesQuery.data === undefined);
  const editTheme = useMemo(
    () => (theme: ThemeRow) => {
      router.push(`/cms/themes/${encodeURIComponent(theme.id)}/edit`);
    },
    [router],
  );
  const previewTheme = async (theme: ThemeRow) => {
    if (!activeSiteId || !selectedSite || previewThemeId) return;
    setPreviewThemeId(theme.id);
    try {
      const ready = previewUrls.get(theme.id);
      const next = ready ?? (await createThemePreviewUrl({ siteId: activeSiteId, themeId: theme.id, path: "/", site: selectedSite })).url;
      window.open(next, "_blank", "noopener,noreferrer");
    } catch (error) {
      toast.error(toErrorMessage(error, "Failed to create preview URL"));
    } finally {
      setPreviewThemeId(undefined);
    }
  };
  const [syncOpen, setSyncOpen] = useState(false);
  const startSync = (mode: CmsSyncMode) => {
    if (!activeSiteId) return;
    setSyncOpen(false);
    const operation = startThemeSync(queryClient, activeSiteId, mode);
    router.push(`/cms/sync?mode=${operation.mode}`, { themeSyncId: operation.id });
  };

  return (
    <AccessPageGuard nodeKey={THEME_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-6">
        <PageHeader
          title={t("Theme")}
          description={t("Preview the published storefront and manage draft themes.")}
        />
        {isLoading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading themes...")}</p>
        ) : isError ? (
          <Alert variant="destructive">
            <AlertTitle>{siteLoadFailed ? t("Site could not be loaded") : t("Themes could not be loaded")}</AlertTitle>
            <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
          </Alert>
        ) : (
          <div className="flex w-full min-w-0 flex-col items-center">
          <ThemeHome
            className="w-full max-w-[800px]"
            canCopy={canCopy}
            canEdit={canEdit}
            canPreview={canPreview}
            drafts={drafts}
            host={host}
            onCopy={async (theme) => {
              if (
                await confirm({
                  title: msg("Copy theme?"),
                  description: t("Copy {name} and all of its template instances?", { name: theme.name }),
                })
              ) {
                copyMutation.mutate(theme);
              }
            }}
            onEdit={editTheme}
            onPreview={(theme) => void previewTheme(theme)}
            onPublish={async (theme) => {
              if (
                await confirm({
                  title: msg("Publish theme?"),
                  description: t("Publish {name}? Visitors will see this theme, and the current theme will move to drafts.", { name: theme.name }),
                })
              ) {
                publishMutation.mutate(theme.id);
              }
            }}
            onRemove={async (theme) => {
              if (
                await confirm({
                  title: msg("Remove theme?"),
                  description: t("Remove {name}? This draft and its templates will be deleted.", { name: theme.name }),
                  confirmText: "Remove",
                  variant: "destructive",
                })
              ) {
                removeMutation.mutate(theme);
              }
            }}
            onRename={(theme, name) => renameMutation.mutateAsync({ theme, name }).then(() => undefined)}
            onSync={() => setSyncOpen(true)}
            pendingThemeId={pendingThemeId ?? previewThemeId}
            publishingThemeId={publishingThemeId}
            syncDisabled={!activeSiteId}
            previewSrc={previewSrc}
            published={published}
            publishedMissing={Boolean(publishedThemeId) && !published}
          />
          </div>
        )}
        <ThemeSyncDialog onChoose={startSync} onOpenChange={setSyncOpen} open={syncOpen} />
      </div>
    </AccessPageGuard>
  );
}
