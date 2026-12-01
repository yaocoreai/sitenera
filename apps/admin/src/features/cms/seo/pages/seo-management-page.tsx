import { useRef } from "react";
import { useSearchParams } from "react-router";
import MerchantManagementPage from "../../merchant/pages/merchant-management-page";
import SeoAuditPanel from "../../seo-audit/page";
import { useQuery } from "@tanstack/react-query";

import { AccessPageGuard, useAccess } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { ModuleSeoList } from "../components/module-seo-list";
import { SiteTemplateForm, type SeoSiteDrafts } from "../components/site-template-form";
import { useCmsSite } from "../../site/site-state";
import { SEO_TEMPLATE_MENU_NODE_KEY, SEO_TEMPLATE_UPDATE_ACTION } from "../lib/seo-template";
import { cmsApi } from "@admin/api/modules/cms";
import { readSeoAgentView } from "@admin/common/agent/views";
import { t, msg } from "@admin/common/i18n";

const tabTriggerClassName =
  "h-auto min-w-0 flex-none whitespace-normal px-1.5 py-1.5 text-center leading-snug sm:h-[calc(100%-1px)] sm:min-w-min sm:whitespace-nowrap sm:px-2 sm:py-1";

export default function SeoManagementPage() {
  const [params, setParams] = useSearchParams();
  const section = readSeoAgentView(params);
  const view = section === "audit" ? "audit" : "settings";
  const drafts = useRef<SeoSiteDrafts>({});
  return (
    <AccessPageGuard nodeKey={SEO_TEMPLATE_MENU_NODE_KEY}>
      <Tabs value={view} className="w-full min-w-0 gap-6" onValueChange={next => {
        const updated = new URLSearchParams(params);
        if (next === "settings") updated.set("view", "settings");
        else updated.delete("view");
        setParams(updated, { replace: true });
      }}>
        <PageHeader title="SEO" description={t(view === "audit"
          ? msg("Check published pages and sitemaps against the CMS.")
          : msg("Site and module recipes, robots.txt, and product feeds. Page recipes are edited on those records."))}>
          <TabsList>
            <TabsTrigger value="audit">{t("Site checks tab")}</TabsTrigger>
            <TabsTrigger value="settings">{t("Settings")}</TabsTrigger>
          </TabsList>
        </PageHeader>
        <TabsContent value="audit"><SeoAuditPanel /></TabsContent>
        <TabsContent value="settings" className="mx-auto w-full max-w-[480px]">
          {section !== "audit" && <SeoSettings drafts={drafts} section={section} />}
        </TabsContent>
      </Tabs>
    </AccessPageGuard>
  );
}

function SeoSettings({ drafts, section }: {
  drafts: { current: SeoSiteDrafts };
  section: Exclude<ReturnType<typeof readSeoAgentView>, "audit">;
}) {
  const [params, setParams] = useSearchParams();
  return (
    <Tabs value={section} onValueChange={next => {
      const updated = new URLSearchParams(params);
      if (next === "basic") updated.delete("section");
      else updated.set("section", next);
      setParams(updated, { replace: true });
    }} className="w-full min-w-0 items-center">
      <TabsList className="grid h-auto w-full min-w-0 max-w-full grid-cols-4 sm:inline-flex sm:w-max sm:max-w-full" aria-label={t("Settings")}>
        <TabsTrigger className={tabTriggerClassName} value="basic">{t("Basic")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="pagination">{t("Pagination")}</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="robots">robots.txt</TabsTrigger>
        <TabsTrigger className={tabTriggerClassName} value="merchant">{t("Merchant")}</TabsTrigger>
      </TabsList>
      <TabsContent value="basic" className="w-full pt-6"><SeoTemplateSettings drafts={drafts} section="basic" /></TabsContent>
      <TabsContent value="pagination" className="w-full pt-6"><SeoTemplateSettings drafts={drafts} section="pagination" /></TabsContent>
      <TabsContent value="robots" className="w-full pt-6"><SeoTemplateSettings drafts={drafts} section="robots" /></TabsContent>
      <TabsContent value="merchant" className="w-full pt-6"><MerchantManagementPage /></TabsContent>
    </Tabs>
  );
}

function SeoTemplateSettings({ drafts, section }: { drafts: { current: SeoSiteDrafts }; section: "basic" | "robots" | "pagination" }) {
  const { activeSite, isLoading, error } = useCmsSite();
  const { canAccessAction } = useAccess();
  const canUpdate = canAccessAction(SEO_TEMPLATE_UPDATE_ACTION).allowed;
  const siteQuery = useQuery({
    queryKey: ["cms", "seo", "site"],
    queryFn: () => cmsApi.seo.site.get(),
    enabled: Boolean(activeSite),
  });

  if (!activeSite) {
    if (error) return (
      <Alert variant="destructive">
        <AlertTitle>{t("Site could not be loaded")}</AlertTitle>
        <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
      </Alert>
    );
    return <p className="py-8 text-center text-sm text-muted-foreground">{t(isLoading ? msg("Loading SEO...") : "Site could not be loaded")}</p>;
  }
  if (!siteQuery.data) {
    if (siteQuery.isError) return (
      <Alert variant="destructive">
        <AlertTitle>{t("Site template could not be loaded")}</AlertTitle>
        <AlertDescription>{t("Install the site template before editing it.")}</AlertDescription>
      </Alert>
    );
    return <p className="py-8 text-center text-sm text-muted-foreground">{t(siteQuery.isLoading ? msg("Loading site template...") : "No data")}</p>;
  }
  const settings = { siteId: activeSite.id, record: siteQuery.data, canUpdate, drafts };
  return section === "basic" ? <ModuleSeoList {...settings} /> : <SiteTemplateForm {...settings} section={section} />;
}
