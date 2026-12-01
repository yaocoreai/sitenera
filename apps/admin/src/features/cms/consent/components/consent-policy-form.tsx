import { AppForm } from "@admin/common/form/form";
import { t, msg } from "@admin/common/i18n";
import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { invalidateCmsSiteQueries } from "@admin/features/cms/site/site-state";
import { cmsApi } from "@admin/api/modules/cms";
import {
  cmsConsentQueryKey,
  consentWithPolicy,
  policyValuesFrom,
  toErrorMessage,
  type ConsentPolicyValues,
  type ConsentSite,
  type ConsentValue,
} from "../lib/consent";

const policySchema = z.object({
  consentPolicy: z.object({
    reference: z.string().trim().min(1),
    id: z.string().trim().min(1),
  }),
  cookiePolicy: z
    .object({
      reference: z.string().trim().min(1),
      id: z.string().trim().min(1),
    })
    .nullable(),
  maxAgeDays: z.number().int().min(1),
});

function createActions(canSubmit: boolean): AppFormAction<ConsentPolicyValues>[] {
  return canSubmit
    ? [
        { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
        { key: "submit", label: "Save changes", type: "submit", loadingLabel: "Saving..." },
      ]
    : [];
}

export function ConsentPolicyForm({
  site,
  consent,
  consentRevision,
  canUpdate = true,
}: {
  site: ConsentSite;
  consent: ConsentValue | null;
  consentRevision: number | null;
  canUpdate?: boolean;
}) {
  const queryClient = useQueryClient();
  const initialValues = useMemo(() => policyValuesFrom(consent), [consent]);
  const formKey = `consent-policy-${site.id}-${JSON.stringify(consent ? {
    consentPolicy: consent.consentPolicy,
    cookiePolicy: consent.cookiePolicy ?? null,
    maxAgeDays: consent.maxAgeDays,
  } : null)}`;
  const fields = useMemo<FormFieldSchema<ConsentPolicyValues>[]>(
    () => [
      {
        name: "consentPolicy",
        label: msg("Consent policy"),
        type: "cms-module",
        required: true,
        disabled: !canUpdate,
        props: {
          siteId: site.id,
          multiple: false,
          kind: "page",
          crossModule: true,
        },
      },
      {
        name: "cookiePolicy",
        label: msg("Cookie policy"),
        type: "cms-module",
        disabled: !canUpdate,
        props: {
          siteId: site.id,
          multiple: false,
          kind: "page",
          crossModule: true,
        },
      },
      {
        name: "maxAgeDays",
        label: msg("Cookie lifetime (days)"),
        type: "number",
        required: true,
        disabled: !canUpdate,
      },
    ],
    [canUpdate, site.id],
  );
  const mutation = useMutation({
    mutationFn: (values: ConsentPolicyValues) => cmsApi.consent.update({
      siteId: site.id,
      ...(consentRevision == null ? {} : { expectedRevision: consentRevision }),
      consent: consentWithPolicy(values, consent),
    }),
    onSuccess: async () => {
      await invalidateCmsSiteQueries(queryClient);
      await queryClient.invalidateQueries({ queryKey: cmsConsentQueryKey(site.id) });
      toast.success(t("Consent policy updated"));
    },
    onError: async (error) => {
      await invalidateCmsSiteQueries(queryClient);
      await queryClient.invalidateQueries({ queryKey: cmsConsentQueryKey(site.id) });
      toast.error(toErrorMessage(error, msg("Failed to update consent policy")));
    },
  });

  return (
    <AppForm<ConsentPolicyValues>
      key={formKey}
      schema={policySchema}
      defaultValues={initialValues}
      fields={fields}
      actions={createActions(canUpdate)}
      disabled={mutation.isPending}
      layout={{ columns: 1, maxWidth: "full" }}
      onSubmit={async (values) => {
        await mutation.mutateAsync(values);
      }}
    />
  );
}
