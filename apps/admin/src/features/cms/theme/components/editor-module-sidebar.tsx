import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@admin/common/ui/button";
import { Spinner } from "@admin/common/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { t, msg } from "@admin/common/i18n";
import { CustomPropertyValueForm } from "../../form";
import { ModuleSeoForm } from "../../seo/components/module-seo-form";
import { listAllModuleProperties, siteModulesQueryOptions } from "../../modules/lib/site-modules";
import { cmsModuleKindHasPages } from "../../contract/module-kind.ts";
import { useEditorSession } from "../store/editor-session";
import { SidebarEmptyState, SidebarHeader } from "./editor-primitives";

export function ModuleEditorSidebar({ onClose }: { onClose: () => void }) {
  const theme = useEditorSession((state) => state.theme);
  const selectedModuleId = useEditorSession((state) => state.selectedModuleId);
  const siteId = theme?.siteId ?? "";
  const modulesQuery = useQuery({
    ...siteModulesQueryOptions(siteId),
    enabled: Boolean(siteId && selectedModuleId),
  });
  const module = modulesQuery.data?.find((item) => item.id === selectedModuleId);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [seoOpen, setSeoOpen] = useState(false);
  useEffect(() => {
    setPropertiesOpen(false);
    setSeoOpen(false);
  }, [selectedModuleId]);
  const definitionsQuery = useQuery({
    queryKey: ["cms", "field", siteId, selectedModuleId],
    queryFn: () => listAllModuleProperties(siteId, selectedModuleId ?? ""),
    enabled: propertiesOpen && Boolean(siteId && selectedModuleId),
  });
  const pageModule = Boolean(module && cmsModuleKindHasPages(module.type));
  const moduleKeysById = useMemo(() => new Map((modulesQuery.data ?? []).map((item) => [item.id, item.key])), [modulesQuery.data]);
  const waiting = Boolean(siteId && selectedModuleId) && modulesQuery.isPending;
  const error = !selectedModuleId || !theme
    ? msg("Module is required")
    : modulesQuery.error instanceof Error
      ? modulesQuery.error.message
      : modulesQuery.isError || (modulesQuery.isSuccess && !module)
        ? "Module is unavailable"
        : undefined;

  return <aside className="w-full">
    <SidebarHeader closeLabel={msg("Close module editor")} description={t("Module details, custom properties, and SEO")} onClose={onClose} title={t("Module")} />
    {waiting ? <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Spinner />{t("Loading module")}</div>
      : error || !module ? <div className="space-y-3 p-4">
        <SidebarEmptyState description={t(error ?? msg("Module could not be loaded."))} title={t("Module unavailable")} />
        <Button className="w-full" onClick={() => void modulesQuery.refetch()} size="sm" type="button" variant="outline">{t("Retry")}</Button>
      </div> : <Tabs className="p-4 pb-8" defaultValue="basic" key={module.id} onValueChange={(value) => {
        if (value === "properties") setPropertiesOpen(true);
        if (value === "seo") setSeoOpen(true);
      }}>
        <TabsList className={pageModule ? "mb-4 grid w-full grid-cols-3" : "mb-4 grid w-full grid-cols-2"}>
          <TabsTrigger value="basic">{t("Basic")}</TabsTrigger>
          <TabsTrigger value="properties">{t("Properties")}</TabsTrigger>
          {pageModule ? <TabsTrigger value="seo">{t("SEO")}</TabsTrigger> : null}
        </TabsList>
        <TabsContent className="space-y-4" value="basic">
          <p className="text-sm text-muted-foreground">{t("Module definitions are managed in the theme manifest.")}</p>
          <dl className="space-y-3 text-sm">
            {[["Name", module.name], ["Key", module.key], ["Status", t(module.status === "active" ? "Active" : "Inactive")], ...(pageModule ? [[msg("Route"), module.routePrefix || "/"], ["Template", module.defaultTemplateKey ?? "—"]] : [])].map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{t(label)}</dt><dd className="break-all">{value}</dd></div>)}
          </dl>
        </TabsContent>
        {propertiesOpen ? <TabsContent className="data-[state=inactive]:hidden" forceMount value="properties">
          {definitionsQuery.isPending ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />{t("Loading module")}</div>
            : definitionsQuery.isError ? <div className="space-y-3">
              <SidebarEmptyState description={t(definitionsQuery.error instanceof Error ? definitionsQuery.error.message : msg("Module could not be loaded."))} title={t("Module unavailable")} />
              <Button className="w-full" onClick={() => void definitionsQuery.refetch()} size="sm" type="button" variant="outline">{t("Retry")}</Button>
            </div>
            : <CustomPropertyValueForm actionsLayout="stack" definitionOwnerId={module.id} definitions={definitionsQuery.data ?? []} moduleKeysById={moduleKeysById} siteId={module.siteId} size="sm" valueOwnerId={module.id} valueOwnerType="siteModule" />}
        </TabsContent> : null}
        {pageModule && seoOpen ? <TabsContent className="data-[state=inactive]:hidden" forceMount value="seo"><ModuleSeoForm actionsLayout="stack" moduleId={module.id} siteId={module.siteId} size="sm" /></TabsContent> : null}
      </Tabs>}
  </aside>;
}
