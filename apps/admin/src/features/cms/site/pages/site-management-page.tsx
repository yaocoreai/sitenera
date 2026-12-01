import { siteModulesQueryOptions } from "@admin/features/cms/modules/lib/site-modules";
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import ConsentSettings from "../../consent/pages/consent-settings-page";
import ManifestSettings from "../../manifests/pages/manifest-management-page";
import { useQuery } from "@tanstack/react-query";
import { AccessPageGuard, useAccess } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { t, msg } from "@admin/common/i18n";
import { readSiteAgentView } from "@admin/common/agent/views";
import { CustomPropertyValueForm } from "@admin/features/cms/form";
import { fieldReferencesModule } from "@admin/features/cms/field/lib/field-definition";
import { listAllFieldDefinitions } from "../../field/lib/field-list";
import { SiteHealthPanel } from "../components/site-health-panel";
import { SiteBasicForm } from "../components/site-basic-form";
import { SITE_MENU_NODE_KEY, SITE_UPDATE_ACTION } from "../lib/site";
import { useCmsSite } from "../site-state";

const tabTriggerClassName = "h-auto min-w-0 flex-none whitespace-normal px-1.5 py-1.5 text-center leading-snug sm:h-[calc(100%-1px)] sm:min-w-min sm:whitespace-nowrap sm:px-2 sm:py-1";

export default function SiteManagementPage() {
  const [params, setParams] = useSearchParams();
  const view = readSiteAgentView(params);
  const settings = view !== "audit";
  function setView(view: string) {
    const next = new URLSearchParams(params);
    if (view === "audit") next.delete("view");
    else next.set("view", view);
    setParams(next);
  }
  return (
    <AccessPageGuard nodeKey={SITE_MENU_NODE_KEY}>
      <Tabs value={settings ? "settings" : "audit"} onValueChange={setView} className="w-full min-w-0 gap-6">
        <PageHeader title={t("Site")} description={t(settings
          ? msg("Source language, public routing, and custom fields. Currency stays fixed after creation.")
          : msg("Site configuration health"))}>
          <TabsList>
            <TabsTrigger value="audit">{t("Site checks tab")}</TabsTrigger>
            <TabsTrigger value="settings">{t("Site configuration tab")}</TabsTrigger>
          </TabsList>
        </PageHeader>
        <TabsContent value="audit"><SiteHealthPanel /></TabsContent>
        <TabsContent value="settings">
          {view !== "audit" && <SiteSettings tab={view} setView={setView} />}
        </TabsContent>
      </Tabs>
    </AccessPageGuard>
  );
}

function SiteSettings({ tab, setView }: {
  tab: Exclude<ReturnType<typeof readSiteAgentView>, "audit">;
  setView: (view: string) => void;
}) {
  const { activeSite, isLoading } = useCmsSite();
  const { canAccessAction } = useAccess();
  const canUpdate = canAccessAction(SITE_UPDATE_ACTION).allowed;
  const siteId = activeSite?.id;
  const definitionsQuery = useQuery({
    queryKey: ["cms", "field", "site", siteId],
    queryFn: () => listAllFieldDefinitions({ siteId: siteId!, ownerType: "site", ownerId: siteId! }),
    enabled: Boolean(siteId) && tab === "fields",
  });
  const definitions = useMemo(() => definitionsQuery.data ?? [], [definitionsQuery.data]);
  const needsModules = definitions.some((definition) => fieldReferencesModule(definition.type));
  const modulesQuery = useQuery({
    ...siteModulesQueryOptions(siteId ?? ""),
    enabled: Boolean(siteId) && needsModules,
  });
  const moduleKeysById = useMemo(() => new Map((modulesQuery.data ?? []).map((module) => [module.id, module.key])), [modulesQuery.data]);
  if (!activeSite && isLoading) return <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading site...")}</p>;
  if (!activeSite) return <Alert variant="destructive"><AlertTitle>{t("Site could not be loaded")}</AlertTitle><AlertDescription>{t("Refresh the page and try again.")}</AlertDescription></Alert>;
  return (
    <Tabs value={tab} onValueChange={next => setView(next === "basic" ? "settings" : next)} className="mx-auto w-full min-w-0 max-w-[480px] items-center">
      <TabsList className="h-auto w-full min-w-0 max-w-full grid grid-cols-4 sm:inline-flex sm:w-max sm:max-w-full">
        <TabsTrigger className={tabTriggerClassName} value="basic">{t("Basic")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="fields">{t("Properties")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="manifest">{t("Manifest")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="consent">{t("Consent")}</TabsTrigger>
      </TabsList>
      <TabsContent value="basic" className="w-full min-w-0 pt-6">
        <SiteBasicForm site={activeSite} canUpdate={canUpdate} />
      </TabsContent>
      <TabsContent value="fields" className="w-full min-w-0 pt-6">
        {definitionsQuery.isLoading || (needsModules && modulesQuery.isLoading) ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading extended fields...")}</p>
        ) : definitionsQuery.isError && !definitionsQuery.data ? (
          <p className="py-8 text-center text-sm text-destructive">{t("Field configuration could not be loaded.")}</p>
        ) : needsModules && modulesQuery.isError && !modulesQuery.data ? (
          <p className="py-8 text-center text-sm text-destructive">{t("Failed to load modules for extended fields.")}</p>
        ) : (
          <CustomPropertyValueForm siteId={activeSite.id} definitionOwnerId={activeSite.id} valueOwnerType="site" valueOwnerId={activeSite.id} definitions={definitions} moduleKeysById={moduleKeysById} />
        )}
      </TabsContent>
      <TabsContent value="manifest" className="w-full min-w-0 pt-6">
        <ManifestSettings site={activeSite} />
      </TabsContent>
      <TabsContent value="consent" className="w-full min-w-0 pt-6">
        <ConsentSettings site={activeSite} />
      </TabsContent>
    </Tabs>
  );
}
