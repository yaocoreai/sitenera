import { AppForm } from "@admin/common/form/form";
import { siteLocaleRoutings, type SiteLocaleRouting } from "../../contract/locale-routing.ts";
import { cmsRecordStatuses } from "../../contract/record-status.ts";
import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { mergeFormOptions } from "@admin/common/form/option-search";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { useLocale, msg } from "@admin/common/i18n";
import {
  currencyOptionsForCodes,
  searchCurrencyOptions,
} from "@admin/common/utils/currencies";
import {
  languageOptionsForCodes,
  languageSelectOptions,
  searchLanguageOptions,
} from "@admin/common/utils/languages";
import { invalidateCmsSiteQueries } from "../site-state";
import {
  buildSiteFormValues,
  normalizeSiteFormValues,
  siteLocaleIssue,
  type SiteFormValues,
  type SiteRow,
  toErrorMessage,
} from "../lib/site";
import { siteClosedLabel, siteOpenLabel, siteStatusLabel } from "../lib/site-shell-identity";
import { cmsSiteApi } from "@admin/api/modules/cms-site";
import { t } from "@admin/common/i18n";

const localeRoutingLabels = {
  path: msg("Languages by path"),
  host: msg("Languages by domain"),
} as const satisfies Record<SiteLocaleRouting, string>;

const localeRoutingOptions = siteLocaleRoutings.map((value) => ({
  label: localeRoutingLabels[value],
  value,
}));

const siteFormSchema = z.object({
  remark: z.string(),
  defaultLocale: z.string().min(1, msg("Select a source locale")),
  supportedLocales: z.array(z.string()).min(1, msg("Select at least one supported locale")).max(32, msg("Select at most 32 supported locales")),
  localeRouting: z.enum(siteLocaleRoutings),
  defaultCurrency: z.string().min(1, msg("Select a default currency")),
  status: z.enum(cmsRecordStatuses),
});

type SiteBasicFormProps = {
  site: SiteRow;
  canUpdate?: boolean;
};

function createActions(canSubmit: boolean): AppFormAction<SiteFormValues>[] {
  if (!canSubmit) return [];
  return [
    { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
    {
      key: "submit",
      label: "Save changes",
      type: "submit",
      loadingLabel: "Saving...",
    },
  ];
}

export function SiteBasicForm({
  site,
  canUpdate = true,
}: SiteBasicFormProps) {
  const queryClient = useQueryClient();
  const updateMutation = useMutation({
    mutationFn: async (values: SiteFormValues) => {
      const next = normalizeSiteFormValues(values);
      return cmsSiteApi.update({
        expectedRevision: site.revision,
        remark: next.remark || null,
        supportedLocales: next.supportedLocales,
        localeRouting: next.localeRouting,
        status: next.status,
      });
    },
    onSuccess: async () => {
      await invalidateCmsSiteQueries(queryClient);
      toast.success(t("Site updated"));
    },
    onError: async (error) => {
      await invalidateCmsSiteQueries(queryClient);
      toast.error(toErrorMessage(error, msg("Failed to update site")));
    },
  });

  const locale = useLocale();
  const initialValues = useMemo(
    () => buildSiteFormValues(site),
    [site],
  );
  const localeOptions = useMemo(
    () =>
      mergeFormOptions(
        languageOptionsForCodes([initialValues.defaultLocale, ...initialValues.supportedLocales]),
        searchLanguageOptions(""),
      ),
    [initialValues.defaultLocale, initialValues.supportedLocales],
  );
  const currencyOptions = useMemo(
    () => mergeFormOptions(currencyOptionsForCodes([initialValues.defaultCurrency]), searchCurrencyOptions("")),
    [initialValues.defaultCurrency, locale],
  );
  const fields = useMemo<FormFieldSchema<SiteFormValues>[]>(
    () => [
      {
        name: "remark",
        label: "Remark",
        type: "input",
        disabled: !canUpdate,
        placeholder: msg("Main website"),
      },
      {
        name: "defaultLocale",
        label: "Source locale",
        type: "autocomplete",
        required: true,
        disabled: true,
        placeholder: msg("Search a source locale"),
        description: msg("Language used to write source content. Other supported locales are translated from it. It cannot be changed after the site is created."),
        options: localeOptions,
        props: { emitValueOnly: true },
      },
      {
        name: "supportedLocales",
        label: msg("Supported locales"),
        type: "autocomplete",
        required: true,
        placeholder: msg("Search supported locales"),
        options: localeOptions,
        props: { multiple: true, emitValueOnly: true },
        disabled: !canUpdate,
      },
      {
        name: "localeRouting",
        label: msg("Locale routing"),
        type: "select",
        required: true,
        disabled: !canUpdate,
        description: msg("Path routing publishes other languages at /locale on every domain. Domain routing assigns one language to each domain and ignores those prefixes."),
        options: [...localeRoutingOptions],
      },
      {
        name: "defaultCurrency",
        label: msg("Default currency"),
        type: "autocomplete",
        required: true,
        disabled: true,
        placeholder: msg("Search a default currency"),
        description: msg("It cannot be changed after the site is created."),
        options: currencyOptions,
        onSearch: async (query) => searchCurrencyOptions(query),
        props: { emitValueOnly: true },
      },
      {
        name: "status",
        label: siteStatusLabel,
        type: "select",
        required: true,
        disabled: !canUpdate,
        options: [
          { label: siteOpenLabel, value: "active" },
          { label: siteClosedLabel, value: "inactive" },
        ],
      },
    ],
    [canUpdate, currencyOptions, localeOptions],
  );

  return (
    <AppForm<SiteFormValues>
      key={`site-${site.id}-${site.revision}`}
      schema={siteFormSchema}
      defaultValues={initialValues}
      fields={fields}
      layout={{ columns: 1, maxWidth: "full" }}
      actions={createActions(canUpdate)}
      disabled={updateMutation.isPending}
      onValidate={({ values }) => {
        const next = normalizeSiteFormValues(values);
        if (!languageSelectOptions().some((option) => option.value === next.defaultLocale)) {
          return { path: "defaultLocale", message: msg("Select a source locale") };
        }
        if (next.supportedLocales.some((locale) => !languageSelectOptions().some((option) => option.value === locale))) {
          return { path: "supportedLocales", message: msg("Select supported locales") };
        }
        if (next.supportedLocales.length > 32) {
          return { path: "supportedLocales", message: msg("Select at most 32 supported locales") };
        }
        const message = siteLocaleIssue(next, site.domains);
        if (message) return { path: "supportedLocales", message };
        return undefined;
      }}
      onSubmit={async (values) => {
        await updateMutation.mutateAsync(values);
      }}
    />
  );
}
