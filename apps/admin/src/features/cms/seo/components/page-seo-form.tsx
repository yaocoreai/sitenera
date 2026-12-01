import { operationFailure, type OperationControl, type OperationResult } from "@admin/common/agent/operations";
import { AppForm } from "@admin/common/form/form";
import { useCallback, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormContext, type UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import type { CmsSeoLocale, CmsSeoPage } from "@admin/api/modules/cms-seo";
import { useAccess } from "@admin/common/access";
import type { AppFormAction, AppFormControlSize, FormArrayControlProps, FormFieldSchema, FormObjectValue } from "@admin/common/form/types";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { useCmsSite } from "@admin/features/cms/site/site-state";
import { SEO_TEMPLATE_UPDATE_ACTION, stringifySeoContent } from "../lib/seo-template";
import { sameSeoContent, seoRecipeContent, seoRecipeFieldProps, seoRecipeTextSchema } from "../lib/seo-form";
import { SeoRecipeJsonActions } from "./site-template-json-actions";
import { SeoAuditButton } from "../../seo-audit/entry-audit-sheet";
import { PageSeoGenerateButton, generatePageSeoCopy } from "./page-seo-generate-button";
import { cmsApi } from "@admin/api/modules/cms";
import { t, msg } from "@admin/common/i18n";
import { languageDisplayLabel } from "@admin/common/utils/languages";
import { formatAssetReference } from "../../contract/resource-ref.ts";

const localeImageSchema = z.object({
  id: z.string().trim().min(1),
  reference: z.string().trim().min(1),
});

const localeSchema = z.object({
  locale: z.string().min(1),
  title: z.string().max(512, msg("Use at most 512 characters")),
  description: z.string().max(2000, msg("Use at most 2000 characters")),
  keywords: z.string().max(500, msg("Use at most 500 characters")),
  image: localeImageSchema.nullable(),
  noindex: z.boolean(),
});

const pageSeoSchema = z.object({
  includeInSitemap: z.boolean(),
  noindex: z.boolean(),
  recipeText: seoRecipeTextSchema,
  locales: z.array(localeSchema),
});

type PageSeoValues = z.infer<typeof pageSeoSchema>;
type LocaleValues = PageSeoValues["locales"][number];

const seoPagesQueryKey = ["cms", "seo", "pages"] as const;

function pageQueryKey(pageId: string) {
  return ["cms", "seo", "page", pageId] as const;
}

function localeQueryKey(pageId: string) {
  return ["cms", "seo", "locales", pageId] as const;
}

function imageIdOf(image: CmsSeoLocale["image"] | undefined) {
  return image && typeof image.id === "string" ? image.id : "";
}

function imageReferenceOf(image: CmsSeoLocale["image"] | undefined) {
  return image && typeof image.reference === "string" ? image.reference : "";
}

function localeImageValue(image: CmsSeoLocale["image"] | undefined) {
  const id = imageIdOf(image);
  if (!id) return null;
  return { id, reference: imageReferenceOf(image) || formatAssetReference("image") };
}

function localeImagePayload(value: LocaleValues["image"], saved: CmsSeoLocale["image"] | undefined) {
  const id = value?.id.trim() ?? "";
  if (!id) return null;
  const savedId = imageIdOf(saved);
  const savedReference = imageReferenceOf(saved);
  if (id === savedId) return savedReference ? { id, reference: savedReference } : { id };
  return { id, reference: value?.reference.trim() || formatAssetReference("image") };
}

function localeValues(locale: string, saved: CmsSeoLocale | undefined): LocaleValues {
  return {
    locale,
    title: saved?.title ?? "",
    description: saved?.description ?? "",
    keywords: saved?.keywords ?? "",
    image: localeImageValue(saved?.image),
    noindex: saved?.noindex ?? false,
  };
}

function localePayload(values: LocaleValues, saved: CmsSeoLocale | undefined) {
  return {
    title: values.title.trim() || null,
    description: values.description.trim() || null,
    keywords: values.keywords.trim() || null,
    image: localeImagePayload(values.image, saved?.image),
    noindex: values.noindex,
  };
}

function sameLocale(values: LocaleValues, saved: CmsSeoLocale | undefined) {
  const next = localePayload(values, saved);
  return next.title === (saved?.title ?? null)
    && next.description === (saved?.description ?? null)
    && next.keywords === (saved?.keywords ?? null)
    && next.noindex === (saved?.noindex ?? false)
    && JSON.stringify(next.image) === JSON.stringify(saved?.image ?? null);
}

function localeSummary(value: FormObjectValue) {
  const locale = typeof value.locale === "string" && value.locale ? value.locale : "Language";
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const notes = [title || t("No language copy")];
  if (value.noindex === true) notes.push(t("Noindex"));
  return { title: languageDisplayLabel(locale), description: notes.join(" · ") };
}

const localeFields: FormArrayControlProps<PageSeoValues>["fields"] = [
    {
      name: "locale",
      label: "Language",
      type: "display",
      description: msg("Fixed to a language this site supports."),
      props: {
        render: (value: unknown) => languageDisplayLabel(typeof value === "string" ? value : ""),
      },
    },
    { name: "title", label: msg("Search title"), type: "input" },
    { name: "description", label: msg("Search description"), type: "textarea", props: { rows: 3 } },
    {
      name: "keywords",
      label: "Keywords",
      type: "textarea",
      description: msg("Some search engines still read this. Separate words with commas."),
      props: { rows: 3 },
    },
    {
      name: "image",
      label: msg("Share image"),
      type: "cms-asset",
      description: msg("Leave empty to use the entry or site image."),
      props: { resourceType: "image" },
    },
    {
      name: "noindex",
      label: msg("Noindex this language"),
      type: "switch",
      description: msg("Keep this language out of the sitemap and hreflang."),
    },
  ];

export function PageSeoForm({
  siteId,
  moduleId,
  pageId,
  size,
  actionsLayout,
  agentEnabled,
  agentDraftOnly,
}: {
  siteId: string;
  moduleId: string;
  pageId: string;
  size?: AppFormControlSize;
  actionsLayout?: "row" | "stack";
  agentEnabled?: boolean;
  agentDraftOnly?: boolean;
}) {
  const queryClient = useQueryClient();
  const { activeSite } = useCmsSite();
  const { canAccessAction } = useAccess();
  const canUpdate = canAccessAction(SEO_TEMPLATE_UPDATE_ACTION).allowed;
  const pageQuery = useQuery({ queryKey: pageQueryKey(pageId), queryFn: () => cmsApi.seo.page.read({ pageId }) });
  const localesQuery = useQuery({
    queryKey: localeQueryKey(pageId),
    queryFn: () => cmsApi.seo.locale.list({ pageId }),
  });
  const record = pageQuery.data;
  const [savedVersion, setSavedVersion] = useState(0);
  const [generating, setGenerating] = useState(false);
  const generatingRef = useRef(false);
  const supportedLocales = activeSite?.supportedLocales ?? [];
  const runGenerate = useCallback(async (form: UseFormReturn<PageSeoValues>, locales?: readonly string[]) => {
    if (generatingRef.current) return;
    generatingRef.current = true;
    setGenerating(true);
    try {
      await generatePageSeoCopy({
        getLocales: () => form.getValues("locales"),
        setLocales: (locales) => form.setValue("locales", locales, { shouldDirty: true, shouldValidate: true }),
      }, pageId, locales);
    } catch (error) {
      toast.error(error instanceof Error ? t(error.message) : t("Language copy could not be generated"));
    } finally {
      generatingRef.current = false;
      setGenerating(false);
    }
  }, [pageId]);
  const defaults = useMemo<PageSeoValues>(() => {
    const savedByLocale = new Map((localesQuery.data ?? []).map((item) => [item.locale, item]));
    return {
      includeInSitemap: record?.includeInSitemap ?? true,
      noindex: record?.noindex ?? false,
      recipeText: record?.content ? stringifySeoContent(record.content) : "",
      locales: supportedLocales.map((locale) => localeValues(locale, savedByLocale.get(locale))),
    };
  }, [localesQuery.data, record, supportedLocales]);
  const mutation = useMutation({
    mutationFn: async ({ values, report }: { values: PageSeoValues; report?: OperationControl["report"] }) => {
      if (!record || !localesQuery.data) throw new Error(msg("Page SEO is missing"));
      const savedByLocale = new Map(localesQuery.data.map((item) => [item.locale, item]));
      const content = seoRecipeContent(values.recipeText);
      const pageChanged = values.includeInSitemap !== record.includeInSitemap
        || values.noindex !== record.noindex
        || !sameSeoContent(content, record.content);
      const localeChanges = values.locales.filter((item) => !sameLocale(item, savedByLocale.get(item.locale)));
      if (!pageChanged && !localeChanges.length) {
        report?.({ outcome: "no_changes", data: { pageId } });
        return { changed: false as const, listStale: false };
      }
      const savedPage = pageChanged
        ? await cmsApi.seo.page.save({ pageId, includeInSitemap: values.includeInSitemap, noindex: values.noindex, content })
        : record;
      const savedLocales = [];
      const savedLanguageCodes: string[] = [];
      try {
        for (const item of localeChanges) {
          savedLocales.push(await cmsApi.seo.locale.save({
            pageId,
            locale: item.locale,
            ...localePayload(item, savedByLocale.get(item.locale)),
          }));
          savedLanguageCodes.push(item.locale);
        }
      } catch (error) {
        const failure = operationFailure(error);
        if (pageChanged || savedLanguageCodes.length) report?.({
          outcome: "partial", issues: failure.issues,
          data: { pageId, pageSaved: pageChanged, savedLocales: savedLanguageCodes, remainingOutcome: failure.outcome },
        });
        throw error;
      }
      report?.({ outcome: "saved", data: { pageId, pageSaved: pageChanged, savedLocales: savedLanguageCodes } });
      return {
        changed: true as const,
        savedPage,
        savedLocales,
        listStale: values.includeInSitemap !== record.includeInSitemap,
      };
    },
    onSuccess: (result) => {
      if (!result.changed) {
        toast.info(t("No changes to save"));
        return;
      }
      queryClient.setQueryData<CmsSeoPage>(pageQueryKey(pageId), (current) =>
        current
          ? {
              ...current,
              includeInSitemap: result.savedPage.includeInSitemap,
              noindex: result.savedPage.noindex,
              content: result.savedPage.content,
            }
          : current,
      );
      queryClient.setQueryData<readonly CmsSeoPage[]>(seoPagesQueryKey, (current) =>
        current?.map((item) =>
          item.pageId === pageId
            ? {
                ...item,
                includeInSitemap: result.savedPage.includeInSitemap,
                noindex: result.savedPage.noindex,
                content: result.savedPage.content,
              }
            : item,
        ),
      );
      queryClient.setQueryData<CmsSeoLocale[]>(localeQueryKey(pageId), (current) => {
        const next = new Map((current ?? []).map((item) => [item.locale, item]));
        for (const saved of result.savedLocales) {
          if ("deleted" in saved && saved.deleted) next.delete(saved.locale);
          else if (!("deleted" in saved)) next.set(saved.locale, saved);
        }
        return [...next.values()].sort((left, right) => left.locale.localeCompare(right.locale));
      });
      if (result.listStale) {
        void queryClient.invalidateQueries({ queryKey: ["cms-module-entry-options", moduleId] });
        void queryClient.invalidateQueries({ queryKey: ["cms", "site-module-entries", moduleId] });
      }
      setSavedVersion((version) => version + 1);
      toast.success(t("Page SEO saved"));
    },
    onError: async (error) => {
      await queryClient.invalidateQueries({ queryKey: pageQueryKey(pageId) });
      await queryClient.invalidateQueries({ queryKey: seoPagesQueryKey });
      await queryClient.invalidateQueries({ queryKey: localeQueryKey(pageId) });
      toast.error(error instanceof Error ? t(error.message) : t("Page SEO could not be saved"));
    },
  });
  const generateDisabled = mutation.isPending || !canUpdate || generating;
  const fields = useMemo<FormFieldSchema<PageSeoValues>[]>(
    () => [
      {
        name: "includeInSitemap",
        label: msg("Include in sitemap"),
        type: "switch",
        description: msg("Turn this off to omit this page from the sitemap."),
      },
      {
        name: "noindex",
        label: msg("Noindex every language"),
        type: "switch",
        description: msg("Noindex this page in every language and keep it out of the sitemap."),
      },
      {
        name: "recipeText",
        label: msg("Recipe"),
        type: "code",
        description: msg("Leave empty to use the module or site recipe."),
        placeholder: msg("Leave empty to use the module or site recipe"),
        props: seoRecipeFieldProps,
      },
      {
        name: "locales",
        label: msg("Language copy"),
        type: "array",
        description: msg("Search title, description, keywords, and share image for each language. An empty language is not stored."),
        props: {
          columns: 1,
          sortable: false,
          addable: false,
          copyable: false,
          removable: false,
          itemLabel: "Language",
          emptyStateText: msg("This site has no supported languages."),
          fields: localeFields,
          summary: localeSummary,
          summarizeItem: (value: FormObjectValue) => {
            const locale = typeof value.locale === "string" ? value.locale : "";
            const label = languageDisplayLabel(locale);
            return { title: label, breadcrumbLabel: label };
          },
          renderItemAction: (value: FormObjectValue, _index: number, itemDisabled: boolean) => {
            const locale = typeof value.locale === "string" ? value.locale : "";
            if (!canUpdate || !locale) return null;
            return (
              <PageSeoLocaleGenerateButton
                label={t("Generate {locale}", { locale: languageDisplayLabel(locale) })}
                disabled={itemDisabled || generateDisabled}
                pending={generating}
                locales={[locale]}
                onGenerate={runGenerate}
              />
            );
          },
        } as unknown as Record<string, unknown>,
      },
    ],
    [canUpdate, generateDisabled, generating, runGenerate],
  );

  if (!activeSite || !record || !localesQuery.data) {
    if (pageQuery.isError || localesQuery.isError) {
      return (
        <Alert variant="destructive">
          <AlertTitle>{t("Page SEO could not be loaded")}</AlertTitle>
          <AlertDescription>{t("Refresh the page and try again.")}</AlertDescription>
        </Alert>
      );
    }
    return <p className="py-8 text-center text-sm text-muted-foreground">{t("Loading page SEO...")}</p>;
  }

  const formActions: AppFormAction<PageSeoValues>[] = [{
    key: "audit",
    label: msg("Check page SEO"),
    content: (
      <SeoAuditButton
        siteId={siteId}
        pageId={pageId}
        label={record.routePath}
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
    <AppForm<PageSeoValues>
      key={`${pageId}-${savedVersion}`}
      schema={pageSeoSchema}
      defaultValues={defaults}
      fields={fields}
      actions={formActions}
      actionsLayout={actionsLayout}
      disabled={mutation.isPending || !canUpdate}
      layout={{ columns: 1, maxWidth: "sm", align: "center" }}
      size={size}
      renderFieldActionBefore={(fieldSchema) =>
        "name" in fieldSchema && fieldSchema.name === "recipeText" ? (
          <SeoRecipeJsonActions<PageSeoValues>
            disabled={mutation.isPending || !canUpdate}
            siteId={siteId}
            moduleId={moduleId}
            fieldName="recipeText"
          />
        ) : null
      }
      renderFieldAction={(fieldSchema) =>
        canUpdate && "name" in fieldSchema && fieldSchema.name === "locales" ? (
          <PageSeoLocaleGenerateButton
            label={t("Generate all languages")}
            disabled={generateDisabled}
            pending={generating}
            onGenerate={runGenerate}
          />
        ) : null
      }
      onSubmit={(values) => mutation.mutateAsync({ values })}
      agent={agentEnabled === undefined ? undefined : {
        label: "Page SEO", tab: "seo", enabled: agentEnabled, validate: true,
        operation: agentDraftOnly ? undefined : {
          name: "saveSeo", description: "Save the current page SEO settings.",
          affects: "Page SEO and changed locale settings for this page.",
          target: { siteId, moduleId, pageId },
          async run(values, control) {
            if (!control.isCurrent()) return { outcome: "cancelled" };
            let result: OperationResult | undefined;
            await mutation.mutateAsync({ values, report: (next) => { result = next; control.report(next); } });
            return result ?? operationFailure(undefined);
          },
        },
      }}
    />
  );
}

function PageSeoLocaleGenerateButton({
  label,
  disabled,
  pending,
  locales,
  onGenerate,
}: Readonly<{
  label: string;
  disabled: boolean;
  pending: boolean;
  locales?: readonly string[];
  onGenerate: (form: UseFormReturn<PageSeoValues>, locales?: readonly string[]) => Promise<void>;
}>) {
  const form = useFormContext<PageSeoValues>();
  return (
    <PageSeoGenerateButton
      label={label}
      disabled={disabled}
      pending={pending}
      onClick={() => void onGenerate(form, locales)}
    />
  );
}
