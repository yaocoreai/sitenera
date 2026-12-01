import { canonicalPolicyRedirects, cmsCanonicalPolicies } from "../../contract/canonical-policy.ts";
import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import { cmsRedirectStatusCodeNames } from "../../contract/redirect-status.ts";

import { HttpError } from "@admin/api/http/error";
import { AppForm } from "@admin/common/form/form";
import type {
  AppFormAction,
  FormFieldOption,
  FormFieldSchema,
} from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import { siteFileSelectorControls } from "@admin/features/cms/files/form-controls";
import { invalidateCmsSiteQueries } from "@admin/features/cms/site/site-state";
import {
  buildDomainFormValues,
  createEmptyDomainFormValues,
  DOMAIN_DEFAULT_LOCALE_VALUE,
  domainHostError,
  domainLocaleError,
  canRecover,
  domainPreview,
  getDomainRedirectError,
  normalizeDomainFormValues,
  toDomainMutationPayload,
  toErrorMessage,
  type DomainFormValues,
  type DomainRow,
  type DomainSiteRow,
} from "../lib/domain";
import { cmsDomainApi } from "@admin/api/modules/cms-domain";
import { t, msg } from "@admin/common/i18n";


const domainFormSchema = z.object({
  host: z.string().trim().min(1, msg("Enter a domain host")),
  defaultLocale: z.string().min(1, msg("Select a public locale")),
  canonicalPolicy: z.enum(cmsCanonicalPolicies),
  redirectTo: z.string(),
  redirectStatusCode: z.enum(cmsRedirectStatusCodeNames),
  recoveryEnabled: z.boolean(),
  indexNowFileId: z.string(),
});

const actions: AppFormAction<DomainFormValues>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  {
    key: "submit",
    label: msg("Save domain"),
    type: "submit",
    loadingLabel: "Saving...",
  },
];

type DomainSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  site: DomainSiteRow;
  domain?: DomainRow;
  domains: readonly DomainRow[];
  createVersion?: number;
  localeOptions: readonly FormFieldOption[];
  lockIndependent?: boolean;
  onMissing?: () => void;
  onSaved?: (domain: DomainRow) => void;
};

export function DomainSheet({
  open,
  onOpenChange,
  mode,
  site,
  domain,
  domains,
  createVersion = 0,
  localeOptions,
  lockIndependent = false,
  onMissing,
  onSaved,
}: DomainSheetProps) {
  const queryClient = useQueryClient();
  const initialValues = useMemo(() => mode === "edit" && domain ? buildDomainFormValues(domain) : createEmptyDomainFormValues(), [domain, mode]);
  const recoveryAvailable = canRecover(domain, domains, site);
  const localeFieldOptions = useMemo(() => {
    const options = [...localeOptions];
    if (
      domain?.defaultLocale &&
      !options.some((option) => option.value === domain.defaultLocale)
    ) {
      options.push({
        label: domain.defaultLocale,
        value: domain.defaultLocale,
      });
    }
    return options;
  }, [domain?.defaultLocale, localeOptions]);
  const fields = useMemo<FormFieldSchema<DomainFormValues>[]>(
    () => [
      {
        name: "host",
        label: "Host",
        type: "input",
        required: true,
        placeholder: "www.example.com",
      },
      {
        name: "defaultLocale",
        label: "Public locale",
        type: "select",
        required: true,
        description: msg("Language served at / on this domain. Choose the source locale to publish source content here."),
        options: [
          { label: msg("Use source locale"), value: DOMAIN_DEFAULT_LOCALE_VALUE },
          ...localeFieldOptions,
        ],
      },
      {
        name: "canonicalPolicy",
        label: "Canonical policy",
        type: "select",
        required: true,
        options: [
          {
            label: "Independent",
            value: "independent",
            description: msg("Serve content independently."),
          },
          ...(lockIndependent
            ? []
            : [
                {
                  label: "Alias",
                  value: "alias" as const,
                  description: msg("Redirect requests to another URL."),
                },
              ]),
        ],
      },
      {
        name: "indexNowFileId",
        label: msg("IndexNow key file"),
        type: "cms-site-file",
        description: msg("Text site file served on this domain. IndexNow fetches it when verifying a submission."),
        placeholder: "Select a site file",
        props: {
          siteId: site.id,
          indexNowKey: true,
          ...(mode === "edit" && domain?.id ? { domainId: domain.id } : {}),
        },
        visibleWhen: {
          field: "canonicalPolicy",
          operator: "equals",
          value: "independent",
        },
      },
      {
        name: "recoveryEnabled",
        label: "301 recovery",
        type: "switch",
        description: domain?.redirectTo ?? undefined,
        visibleWhen: (values) => values.canonicalPolicy === "independent" && recoveryAvailable,
      },
      {
        name: "redirectTo",
        label: msg("Redirect target"),
        type: "input",
        placeholder: "https://www.example.com${path}",
        description: msg("Append ${path} to keep the path and query. A fixed URL drops both."),
        visibleWhen: {
          field: "canonicalPolicy",
          operator: "equals",
          value: "alias",
        },
      },
      {
        type: "display",
        visibleWhen: values => values.canonicalPolicy === "independent" && values.recoveryEnabled,
        props: { render: (values: DomainFormValues) => {
          const rows = domainPreview(values, domain?.redirectTo);
          return <div className="grid gap-1 break-all text-xs">{rows.map(([from, to]) => <div key={from}>{from} → {to ?? t("Keep the target page")}</div>)}</div>;
        } },
      },
      {
        name: "redirectStatusCode",
        label: msg("Redirect status code"),
        type: "select",
        options: [
          { label: "302 Temporary", value: "302" },
          { label: "301 Permanent", value: "301" },
        ],
        visibleWhen: {
          field: "canonicalPolicy",
          operator: "equals",
          value: "alias",
        },
      },
    ],
    [domain?.id, domain?.redirectTo, localeFieldOptions, lockIndependent, mode, recoveryAvailable, site.id],
  );
  const mutation = useMutation({
    mutationFn: async (values: DomainFormValues) => {
      const payload = toDomainMutationPayload(values.recoveryEnabled && domain ? { ...values, redirectTo: domain.redirectTo ?? "" } : values);
      return mode === "create"
        ? cmsDomainApi.create({ siteId: site.id, ...payload })
        : cmsDomainApi.update({ domainId: domain!.id,
            ...payload,
            expectedRevision: domain!.revision,
          });
    },
    onSuccess: async (saved) => {
      toast.success(mode === "create" ? t("Domain created") : t("Domain updated"));
      onSaved?.(saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["cms", "domains", site.id] }),
        invalidateCmsSiteQueries(queryClient),
      ]);
      onOpenChange(false);
    },
    onError: async (error) => {
      toast.error(toErrorMessage(error, msg("Failed to save domain")));
      if (!(error instanceof HttpError)) return;
      if (error.status !== 404 && error.status !== 409) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["cms", "domains", site.id] }),
        invalidateCmsSiteQueries(queryClient),
      ]);
      if (error.status === 404) onMissing?.();
    },
  });

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "create" ? t("Create domain") : t("Edit domain")}
      description={t("Bind a hostname to this site, optionally as an alias redirect.")}
    >
      <AppForm<DomainFormValues>
        key={`${mode}-${domain?.id ?? createVersion}-${site.id}`}
        schema={domainFormSchema}
        defaultValues={initialValues}
        fields={fields}
        controls={siteFileSelectorControls.controls}
        actions={actions}
        disabled={mutation.isPending}
        layout={{ columns: 1, maxWidth: "sm", align: "center" }}
        onValidate={({ values }) => {
          const normalized = normalizeDomainFormValues(values);
          const hostError = domainHostError(normalized.host);
          if (hostError) return { path: "host", message: hostError };
          const localeError = domainLocaleError(
            normalized.defaultLocale,
            site.supportedLocales,
          );
          if (localeError) return { path: "defaultLocale", message: localeError };
          const redirectError = getDomainRedirectError(normalized);
          if (redirectError) {
            return { path: "redirectTo", message: redirectError };
          }
          if (lockIndependent && canonicalPolicyRedirects(normalized.canonicalPolicy)) {
            return {
              path: "canonicalPolicy",
              message: msg("A site must keep one independent domain"),
            };
          }
          return undefined;
        }}
        onSubmit={(values) =>
          mutation.mutateAsync(normalizeDomainFormValues(values))
        }
      />
    </SheetView>
  );
}
