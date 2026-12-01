import { SeoSummaryCard } from "./seo-summary-card";
import { FormFieldHeader, FormFieldBody, FormItem } from "@admin/common/ui/form";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { cmsApi } from "@admin/api/modules/cms";
import type { CmsSeoModule, CmsSeoSite } from "@admin/api/modules/cms-seo";
import { t, msg } from "@admin/common/i18n";
import { PageSheet } from "@admin/common/shell/page-sheet";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";

import { seoRecipeEditorDescription, seoRecipeEditorLabel, seoSheetEditorMinHeight } from "../lib/seo-form";
import { ModuleSeoForm, seoModulesQueryKey } from "./module-seo-form";
import { SiteTemplateForm, type SeoSiteDrafts } from "./site-template-form";

const basicListDescription =
  msg("The site recipe applies when a module and page leave their recipe empty. A module recipe replaces it for that module's pages.");

function moduleSeoStatus(module: CmsSeoModule) {
  const parts = [
    module.content ? t("Custom recipe") : t("Using the site template"),
  ];
  if (!module.includeInSitemap) parts.push(t("Omitted from sitemap"));
  return parts.join(" · ");
}

export function ModuleSeoList({
  siteId,
  record,
  canUpdate,
  drafts,
}: {
  siteId: string;
  record: CmsSeoSite;
  canUpdate: boolean;
  drafts: { current: SeoSiteDrafts };
}) {
  const modulesQuery = useQuery({
    queryKey: seoModulesQueryKey,
    queryFn: () => cmsApi.seo.module.list(),
  });
  const [selection, setSelection] = useState<{ kind: "site" } | { kind: "module"; moduleId: string } | null>(null);
  const presentedRef = useRef(selection);
  if (selection) presentedRef.current = selection;
  const presented = selection ?? presentedRef.current;
  const modules = modulesQuery.data;
  const shown = presented?.kind === "module"
    ? modules?.find((item) => item.moduleId === presented.moduleId) ?? null
    : null;

  return (
    <FormItem className="mx-auto w-full max-w-4xl">
      <FormFieldHeader standalone label={t("Basic")} description={t(basicListDescription)} />
      <FormFieldBody>
        <SeoSummaryCard
          title={t("Site-wide")}
          description={t("Used when a module and page leave their recipe empty.")}
          onEdit={() => setSelection({ kind: "site" })}
        />
        {modules === undefined && modulesQuery.isLoading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading module SEO...")}</p>
        ) : modulesQuery.isError && modules === undefined ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Module SEO could not be loaded")}</AlertTitle>
            <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
          </Alert>
        ) : modules?.map((module) => (
          <SeoSummaryCard
            key={module.moduleId}
            title={module.moduleName.trim() || module.moduleKey}
            description={`${module.moduleKey} · ${moduleSeoStatus(module)}`}
            onEdit={() => setSelection({ kind: "module", moduleId: module.moduleId })}
          />
        ))}
      </FormFieldBody>
      <PageSheet
        open={selection !== null}
        onOpenChange={(open) => {
          if (!open) setSelection(null);
        }}
        size="editor"
        title={
          presented?.kind === "site"
            ? t("Site-wide")
            : <span>{shown?.moduleName.trim() || shown?.moduleKey || t("Module")}</span>
        }
        bodyClassName="px-4 pb-6"
      >
        {presented?.kind === "site" ? (
          <SiteTemplateForm
            siteId={siteId}
            record={record}
            canUpdate={canUpdate}
            section="head"
            drafts={drafts}
          />
        ) : null}
        {presented?.kind === "module" ? (
          <ModuleSeoForm
            siteId={siteId}
            moduleId={presented.moduleId}
            layout={{ columns: 1, maxWidth: "xl", align: "center" }}
            editorHeight={seoSheetEditorMinHeight}
            recipeLabel={seoRecipeEditorLabel}
            recipeDescription={seoRecipeEditorDescription}
            recipePlaceholder=""
            expandable={false}
          />
        ) : null}
      </PageSheet>
    </FormItem>
  );
}
