import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { cmsMerchantApi, type CmsMerchantTemplate } from "@admin/api/modules/cms-merchant";
import { AccessPageGuard, useAccess } from "@admin/common/access";
import { ArrayAddButton, ArrayEmptyState } from "@admin/common/form/array/list";
import { FormFieldBody, FormFieldHeader, FormItem } from "@admin/common/ui/form";
import { SummaryListItemActions } from "@admin/common/form/summary-list-item-actions";
import { t, msg } from "@admin/common/i18n";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { siteModulesQueryOptions } from "../../modules/lib/site-modules";
import { SeoSummaryCard } from "../../seo/components/seo-summary-card";
import { useCmsSite } from "../../site/site-state";
import { MerchantDownloadDialog } from "../components/merchant-download-dialog";
import { MerchantTemplateSheet } from "../components/merchant-template-sheet";
import { MERCHANT_MENU_NODE_KEY, MERCHANT_UPDATE_ACTION, toErrorMessage } from "../lib/merchant";

export default function MerchantManagementPage() {
  const { activeSiteId } = useCmsSite();
  return <MerchantTemplateList key={activeSiteId} />;
}

function MerchantTemplateList() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { canAccessAction } = useAccess();
  const { activeSiteId, activeSite: selectedSite, isLoading: sitesLoading, error: sitesError } = useCmsSite();
  const canUpdate = canAccessAction(MERCHANT_UPDATE_ACTION).allowed;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<CmsMerchantTemplate>();
  const [createVersion, setCreateVersion] = useState(0);
  const [download, setDownload] = useState<CmsMerchantTemplate>();
  const templates = useQuery({
    queryKey: ["cms", "merchant", "templates", activeSiteId],
    queryFn: cmsMerchantApi.list,
    enabled: Boolean(activeSiteId),
  });
  const modules = useQuery({ ...siteModulesQueryOptions(activeSiteId), enabled: Boolean(activeSiteId) });
  const usedModules = new Set(templates.data?.map(template => template.moduleId));
  const availableModules = (modules.data ?? []).filter(module =>
    cmsModuleKindHasPages(module.type) && module.status === "active" && !usedModules.has(module.id));
  const remove = useMutation({
    mutationFn: cmsMerchantApi.delete,
    onSuccess: async () => {
      toast.success(t("Merchant template deleted"));
      await queryClient.invalidateQueries({ queryKey: ["cms", "merchant"] });
    },
    onError: error => toast.error(toErrorMessage(error, msg("Failed to delete merchant template"))),
  });
  const openEditor = (template?: CmsMerchantTemplate) => {
    setEditing(template);
    if (!template) setCreateVersion(version => version + 1);
    setSheetOpen(true);
  };
  async function deleteTemplate(template: CmsMerchantTemplate) {
    if (await confirm({
      title: msg("Delete merchant template?"),
      description: t("Delete the feed template for {name}? This cannot be undone.", { name: template.moduleName }),
      variant: "destructive",
    })) remove.mutate({ moduleId: template.moduleId });
  }
  const error = sitesError ?? templates.error ?? modules.error;
  return (
    <AccessPageGuard nodeKey={MERCHANT_MENU_NODE_KEY}>
      <FormItem className="mx-auto w-full max-w-4xl">
        <FormFieldHeader standalone label={t("Merchant")}
          description={t("Publish one product feed for each opted-in page module.")}
          trailing={canUpdate && selectedSite && <ArrayAddButton label={t("Create merchant template")}
            disabled={!templates.data || !availableModules.length} onClick={() => openEditor()} />}
        />
        <FormFieldBody>
          {error && <p role="alert" className="text-sm text-destructive">{toErrorMessage(error, msg("Failed to load CMS sites or merchant templates. Try again later."))}</p>}
          {sitesLoading || templates.isLoading ? <p role="status">{t("Loading...")}</p>
            : !error && !templates.data?.length && <ArrayEmptyState>
              {t(selectedSite ? msg("No merchant templates") : "Site could not be loaded")}
            </ArrayEmptyState>}
          {templates.data?.map(template => (
            <SeoSummaryCard key={template.moduleId} title={template.moduleName || template.moduleKey}
              description={template.moduleKey + " · " + template.path} onEdit={() => openEditor(template)}
              actions={<SummaryListItemActions canCopy={false} canDelete={canUpdate} disabled={remove.isPending}
                onDownload={() => setDownload(template)} onEdit={() => openEditor(template)}
                onDelete={() => void deleteTemplate(template)} />} />
          ))}
        </FormFieldBody>
      </FormItem>
      {selectedSite ? (
        <>
          <MerchantTemplateSheet
            open={sheetOpen}
            onOpenChange={setSheetOpen}
            siteId={selectedSite.id}
            modules={editing ? [] : availableModules}
            template={editing}
            canUpdate={canUpdate}
            createVersion={createVersion}
          />
          <MerchantDownloadDialog
            open={Boolean(download)}
            onOpenChange={(open) => { if (!open) setDownload(undefined); }}
            site={selectedSite}
            template={download}
          />
        </>
      ) : null}
    </AccessPageGuard>
  );
}
