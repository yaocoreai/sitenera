import { useCallback, useMemo } from "react";
import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "react-router";
import { toast } from "sonner";
import { AccessPageGuard, useAccess } from "@admin/common/access";
import { useRouter } from "@admin/common/navigation";
import { PageHeader } from "@admin/common/shell/page-header";
import { publicPageHref } from "../../site/lib/public-url";
import { useCmsSite } from "../../site/site-state";
import type { ModuleEntryOption } from "../../form";
import { SiteModuleEntryManagement } from "../components/site-module-entry-management";
import {
  openPublishedThemeEditor,
  SITE_MODULE_CREATE_ACTION,
  SITE_MODULE_DELETE_ACTION,
  SITE_MODULE_MENU_NODE_KEY,
  SITE_MODULE_UPDATE_ACTION,
  sortSiteModules,
  toErrorMessage,
} from "../lib/site-module";
import { siteModulesQueryOptions, listThemeTemplateOptions, siteTemplateNames } from "../lib/site-modules";
import { buildTemplateFamilyOptions, templateSelectOptions, type TemplateSelectOption } from "../lib/template-options";
import { loadThemeManifest } from "../../theme/data/settings";
import { copyTemplateInstance, deleteTemplateInstance, renameTemplateInstance } from "../../theme/data/template-instances";
import { THEME_EDIT_ACTION } from "../../theme/lib/theme";
import { t, msg } from "@admin/common/i18n";

export default function SiteModuleEntryManagementPage() {
  const { moduleId = "" } = useParams<{ moduleId: string }>();
  const {
    activeSiteId,
    activeSite,
    isLoading: sitesLoading,
    error: sitesError,
  } = useCmsSite();
  const { canAccessAction } = useAccess();
  const router = useRouter();
  const queryClient = useQueryClient();
  const publishedThemeId = activeSite?.publishedThemeId ?? null;
  const canMutate = activeSite?.lifecycleState === "operational";
  const modulesQuery = useQuery({
    ...siteModulesQueryOptions(activeSiteId),
    enabled: Boolean(activeSiteId),
  });
  const modules = useMemo(
    () => sortSiteModules(modulesQuery.data ?? []),
    [modulesQuery.data],
  );
  const module = modules.find((candidate) => candidate.id === moduleId);
  const decorateEntry = useCallback((entry: ModuleEntryOption) => {
    if (!module) return;
    openPublishedThemeEditor(router.push, publishedThemeId, module.key, entry.id);
  }, [module, publishedThemeId, router]);
  const previewEntry = useCallback((entry: ModuleEntryOption) => {
    const path = entry.page?.fullPath;
    const href = activeSite && path ? publicPageHref(path, activeSite.defaultLocale, activeSite) : undefined;
    if (!href) {
      toast.error(t(path ? "No domain" : msg("Select a page before creating a preview.")));
      return;
    }
    window.open(href, "_blank", "noopener,noreferrer");
  }, [activeSite]);
  const pageModule = Boolean(module && cmsModuleKindHasPages(module.type));
  const templatesQueryPrefix = ["cms", "site-template-options", activeSiteId] as const;
  const templatesQueryKey = [...templatesQueryPrefix, "published", publishedThemeId] as const;
  const templatesQuery = useQuery({
    queryKey: templatesQueryKey,
    queryFn: () => publishedThemeId ? listThemeTemplateOptions(publishedThemeId) : [],
    enabled: Boolean(activeSiteId && publishedThemeId && pageModule),
  });
  const manifestQuery = useQuery({
    queryKey: ["cms", "theme-template-seeds", activeSiteId],
    queryFn: loadThemeManifest,
    enabled: Boolean(activeSiteId && pageModule),
  });
  const templates = templatesQuery.data;
  const templateSeeds = manifestQuery.data?.templateSeeds;
  const options = useMemo(
    () => templateSelectOptions(templates ?? [], templateSeeds ?? []),
    [templates, templateSeeds],
  );
  const batchOptions = useMemo(
    () => buildTemplateFamilyOptions(options, templateSeeds ?? []),
    [options, templateSeeds],
  );

  function findTemplate(option: TemplateSelectOption) {
    const template = templates?.find((item) => item.id === option.id);
    if (!template) throw new Error(msg("Template is required"));
    return template;
  }

  async function updateTemplateChoices(saved: Awaited<ReturnType<typeof copyTemplateInstance>>) {
    await queryClient.cancelQueries({ queryKey: templatesQueryKey, exact: true });
    queryClient.setQueryData<typeof templatesQuery.data>(templatesQueryKey, (current) => current && [
      ...current.filter((item) => item.key !== saved.key),
      saved,
    ]);
    void queryClient.invalidateQueries({ queryKey: templatesQueryPrefix });
  }

  const manageTemplates = canMutate && canAccessAction(THEME_EDIT_ACTION).allowed;
  const templateField = {
    options,
    seeds: templateSeeds ?? [],
    onEditLabel: manageTemplates ? async (option: TemplateSelectOption, label: string) => {
      await updateTemplateChoices(await renameTemplateInstance(findTemplate(option), label));
    } : undefined,
    onCopy: manageTemplates ? async (option: TemplateSelectOption, label: string) => {
      const source = findTemplate(option);
      const saved = await copyTemplateInstance(source.themeId, {
        baseTemplateKey: option.baseKey,
        sourceTemplateId: source.id,
        name: label,
      });
      await updateTemplateChoices(saved);
      return saved;
    } : undefined,
    onDelete: manageTemplates ? async (option: TemplateSelectOption) => {
      const source = findTemplate(option);
      const deleted = await deleteTemplateInstance(source);
      await queryClient.cancelQueries({ queryKey: templatesQueryKey, exact: true });
      queryClient.setQueryData<typeof templatesQuery.data>(templatesQueryKey, (current) =>
        current?.filter((item) => item.id !== deleted.id),
      );
      void queryClient.invalidateQueries({ queryKey: templatesQueryPrefix });
    } : undefined,
  };
  const isLoading = modulesQuery.data === undefined && (sitesLoading || modulesQuery.isLoading);
  const isError =
    (Boolean(sitesError) && !activeSite) ||
    (modulesQuery.isError && modulesQuery.data === undefined) ||
    (templatesQuery.isError && templatesQuery.data === undefined);

  return (
    <AccessPageGuard nodeKey={SITE_MODULE_MENU_NODE_KEY}>
      <div className="flex min-w-0 flex-col gap-5">
        <PageHeader
          title={module ? t("{name} entries", { name: module.name }) : t("Module entries")}
          description={
            module
              ? t("Manage entries and custom field values owned by {key}.", { key: module.key })
              : t("Manage entries owned by the selected Site module.")
          }
        />
        {isLoading ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {t("Loading module entries...")}</div>
        ) : isError ? (
          <div className="rounded-lg border border-destructive/40 p-8 text-center text-sm text-destructive">
            {toErrorMessage(
              sitesError ?? modulesQuery.error ?? templatesQuery.error,
              "Failed to load the selected site module.",
            )}
          </div>
        ) : !module ? (
          <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
            {t("The selected module does not belong to the active Site or no longer exists.")}</div>
        ) : (
          <SiteModuleEntryManagement
            key={module.id}
            module={module}
            modules={modules}
            templateField={templateField}
            templateOptions={batchOptions}
            templateNames={siteTemplateNames(templates ?? [], templateSeeds)}
            canCreate={canAccessAction(SITE_MODULE_CREATE_ACTION).allowed && canMutate}
            canUpdate={canAccessAction(SITE_MODULE_UPDATE_ACTION).allowed && canMutate}
            canDelete={canAccessAction(SITE_MODULE_DELETE_ACTION).allowed && canMutate}
            onPreview={cmsModuleKindHasPages(module.type) ? previewEntry : undefined}
            onDecorate={cmsModuleKindHasPages(module.type) ? decorateEntry : undefined}
          />
        )}
      </div>
    </AccessPageGuard>
  );
}
