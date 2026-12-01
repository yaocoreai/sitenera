import { AppForm } from "@admin/common/form/form";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import type { CmsSeoModule } from "@admin/api/modules/cms-seo";
import { useAccess } from "@admin/common/access";
import type { AppFormAction, AppFormControlSize, AppFormLayout, FormFieldSchema } from "@admin/common/form/types";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { SEO_TEMPLATE_UPDATE_ACTION, stringifySeoContent } from "../lib/seo-template";
import { sameSeoContent, seoRecipeContent, seoRecipeFieldProps, seoRecipeTextSchema } from "../lib/seo-form";
import { SeoRecipeJsonActions } from "./site-template-json-actions";
import { SeoAuditButton } from "../../seo-audit/entry-audit-sheet";
import { cmsApi } from "@admin/api/modules/cms";
import { t, msg } from "@admin/common/i18n";

const moduleSeoSchema = z.object({
  includeInSitemap: z.boolean(),
  productSnippetCheck: z.boolean(),
  recipeText: seoRecipeTextSchema,
});

type ModuleSeoValues = z.infer<typeof moduleSeoSchema>;

export const seoModulesQueryKey = ["cms", "seo", "modules"] as const;

export function ModuleSeoForm({
  siteId,
  moduleId,
  size,
  actionsLayout,
  layout = { columns: 1, maxWidth: "sm", align: "center" },
  editorHeight,
  recipeLabel = msg("Recipe"),
  recipeDescription = msg("Leave empty to use the site template."),
  recipePlaceholder = msg("Leave empty to use the site template"),
  expandable = true,
}: {
  siteId: string;
  moduleId: string;
  size?: AppFormControlSize;
  actionsLayout?: "row" | "stack";
  layout?: AppFormLayout;
  editorHeight?: number;
  recipeLabel?: string;
  recipeDescription?: string;
  recipePlaceholder?: string;
  expandable?: boolean;
}) {
  const queryClient = useQueryClient();
  const { canAccessAction } = useAccess();
  const canUpdate = canAccessAction(SEO_TEMPLATE_UPDATE_ACTION).allowed;
  const modulesQuery = useQuery({
    queryKey: seoModulesQueryKey,
    queryFn: () => cmsApi.seo.module.list(),
  });
  const record = modulesQuery.data?.find((item) => item.moduleId === moduleId);
  const [savedVersion, setSavedVersion] = useState(0);
  const defaults = useMemo<ModuleSeoValues>(
    () => ({
      includeInSitemap: record?.includeInSitemap ?? true,
      productSnippetCheck: record?.productSnippetCheck ?? true,
      recipeText: record?.content ? stringifySeoContent(record.content) : "",
    }),
    [record],
  );
  const fields = useMemo<FormFieldSchema<ModuleSeoValues>[]>(
    () => [
      {
        name: "includeInSitemap",
        label: msg("Include in sitemap"),
        type: "switch",
        description: msg("Turn this off to omit this module's pages from the sitemap."),
      },
      {
        name: "productSnippetCheck",
        label: msg("Check product snippet eligibility"),
        type: "switch",
        description: msg("Turn this off for inquiry-only products to report missing snippet fields as exempt."),
      },
      {
        name: "recipeText",
        label: recipeLabel,
        type: "code",
        description: recipeDescription,
        ...(recipePlaceholder ? { placeholder: recipePlaceholder } : {}),
        props: {
          ...(editorHeight
            ? { ...seoRecipeFieldProps, height: editorHeight, minHeight: editorHeight }
            : seoRecipeFieldProps),
          ...(expandable ? {} : { expandable: false }),
        },
      },
    ],
    [editorHeight, expandable, recipeDescription, recipeLabel, recipePlaceholder],
  );
  const mutation = useMutation({
    mutationFn: async (values: ModuleSeoValues) => {
      if (!record) throw new Error(msg("Module SEO is missing"));
      const content = seoRecipeContent(values.recipeText);
      const sitemapChanged = values.includeInSitemap !== record.includeInSitemap;
      const snippetCheckChanged = values.productSnippetCheck !== record.productSnippetCheck;
      const recipeChanged = !sameSeoContent(content, record.content);
      if (!sitemapChanged && !snippetCheckChanged && !recipeChanged) return { changed: false as const };
      const saved = await cmsApi.seo.module.save({
        moduleId,
        ...(sitemapChanged ? { includeInSitemap: values.includeInSitemap } : {}),
        ...(snippetCheckChanged ? { productSnippetCheck: values.productSnippetCheck } : {}),
        ...(recipeChanged ? { content } : {}),
      });
      return { changed: true as const, saved };
    },
    onSuccess: (result) => {
      if (!result.changed) {
        toast.info(t("No changes to save"));
        return;
      }
      queryClient.setQueryData<readonly CmsSeoModule[]>(seoModulesQueryKey, (current) =>
        current?.map((item) =>
          item.moduleId === moduleId
            ? { ...item, ...result.saved }
            : item,
        ),
      );
      setSavedVersion((version) => version + 1);
      toast.success(t("Module recipe saved"));
    },
    onError: (error) => toast.error(error instanceof Error ? t(error.message) : t("Module recipe could not be saved")),
  });

  if (!record) {
    if (modulesQuery.isError || (modulesQuery.isSuccess && !modulesQuery.isFetching)) {
      return (
        <Alert variant="destructive">
          <AlertTitle>{t("Module SEO could not be loaded")}</AlertTitle>
          <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
        </Alert>
      );
    }
    return <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading module SEO...")}</p>;
  }

  const formActions: AppFormAction<ModuleSeoValues>[] = [{
    key: "audit",
    label: msg("Check module SEO"),
    content: (
      <SeoAuditButton
        siteId={siteId}
        moduleId={moduleId}
        label={record.moduleName || record.moduleKey}
        size="default"
        className={actionsLayout === "stack" ? "w-full" : undefined}
      />
    ),
  }];
  if (canUpdate) {
    formActions.push(
      { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
      { key: "submit", label: "Save changes", type: "submit", loadingLabel: "Saving..." },
    );
  }

  return (
    <AppForm<ModuleSeoValues>
      key={`${moduleId}-${savedVersion}`}
      schema={moduleSeoSchema}
      defaultValues={defaults}
      fields={fields}
      actions={formActions}
      actionsLayout={actionsLayout}
      disabled={mutation.isPending || !canUpdate}
      layout={layout}
      size={size}
      renderFieldActionBefore={(fieldSchema) =>
        "name" in fieldSchema && fieldSchema.name === "recipeText" ? (
          <SeoRecipeJsonActions<ModuleSeoValues>
            disabled={mutation.isPending || !canUpdate}
            siteId={siteId}
            moduleId={moduleId}
            fieldName="recipeText"
          />
        ) : null
      }
      onSubmit={(values) => mutation.mutateAsync(values)}
    />
  );
}
