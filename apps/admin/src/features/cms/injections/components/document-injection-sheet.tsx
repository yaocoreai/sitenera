import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";
import { AppForm } from "@admin/common/form/form";
import { documentInjectionControls } from "../../form/cms-feature-form-controls";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import {
  consentPurposeLabels,
  consentPurposes,
  createEmptySnippet,
  createSnippetArrayProps,
  createSubscriptionArrayProps,
  DOCUMENT_INJECTION_PLACEMENTS,
  injectionStatuses,
  DOCUMENT_INJECTION_SNIPPET_LIMIT,
  normalizeSnippetCode,
  forbiddenSubscriptionCode,
  injectionsQueryKey,
  SITE_WIDE_SCOPE,
  toErrorMessage,
  type DocumentInjection,
  type DocumentInjectionFormValues,
  type DocumentInjectionSite,
} from "../lib/injection";
import {
  DocumentInjectionSnippetActions,
  DocumentInjectionSubscriptionActions,
} from "./document-injection-snippets-control";
import { cmsApi } from "@admin/api/modules/cms";
import { t, msg } from "@admin/common/i18n";


type Values = DocumentInjectionFormValues;
const schema = z.object({
  domainId: z.string(),
  remark: z.string().trim().max(500, msg("Remark must be 500 characters or fewer")),
  snippets: z
    .array(
      z.object({
        placement: z.enum(DOCUMENT_INJECTION_PLACEMENTS),
        sandbox: z.boolean().default(false),
        code: z
          .string()
          .trim()
          .min(1)
          .max(200_000)
          .refine(
            (value) => normalizeSnippetCode(value) !== undefined,
            msg("Enter valid JavaScript or complete, properly nested HTML tags. Text outside tags, document elements, document.write/writeln, and with() are not supported."),
          )
          .refine((value) => (normalizeSnippetCode(value)?.length ?? 0) <= 200_000, msg("Code must be 200,000 characters or fewer after wrapping")),
      }),
    )
    .min(1)
    .max(DOCUMENT_INJECTION_SNIPPET_LIMIT),
  subscriptions: z
    .array(
      z.object({
        code: z
          .string()
          .trim()
          .min(1)
          .max(200_000)
          .refine(
            (value) => !forbiddenSubscriptionCode(value),
            msg("Use plain JavaScript only; do not wrap subscriptions in script tags or document markup"),
          ),
      }),
    )
    .max(DOCUMENT_INJECTION_SNIPPET_LIMIT),
  requiredConsent: z
    .array(
      z.enum(
        consentPurposes as [
          (typeof consentPurposes)[number],
          ...(typeof consentPurposes)[number][],
        ],
      ),
    )
    .max(4)
    .refine(
      (value) => new Set(value).size === value.length,
      msg("Consent purposes cannot repeat"),
    ),
  status: z.enum(injectionStatuses),
});

export function DocumentInjectionSheet({
  open,
  onOpenChange,
  site,
  injection,
  createVersion = 0,
  sortOrder = 0,
  disabled = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  site: DocumentInjectionSite;
  injection?: DocumentInjection;
  createVersion?: number;
  sortOrder?: number;
  disabled?: boolean;
}) {
  const queryClient = useQueryClient();
  const values = useMemo<Values>(
    () =>
      injection
        ? {
            domainId: injection.domainId ?? SITE_WIDE_SCOPE,
            remark: injection.remark ?? "",
            snippets: injection.snippets.map((snippet) => ({
              placement: snippet.placement,
              code: snippet.code,
              sandbox: snippet.sandbox === true,
            })),
            subscriptions: (injection.subscriptions ?? []).map((subscription) => ({
              code: subscription.code,
            })),
            requiredConsent: [...injection.requiredConsent],
            status: injection.status,
          }
        : {
            domainId: SITE_WIDE_SCOPE,
            remark: "",
            snippets: [createEmptySnippet()],
            subscriptions: [],
            requiredConsent: [],
            status: "active",
          },
    [injection],
  );
  const snippetArrayProps = useMemo(
    () => createSnippetArrayProps(),
    [],
  );
  const subscriptionArrayProps = useMemo(
    () => createSubscriptionArrayProps(),
    [],
  );
  const fields = useMemo<FormFieldSchema<Values>[]>(
    () => [
      {
        name: "domainId",
        label: "Domain scope",
        type: "select",
        options: [
          { label: "All site domains", value: SITE_WIDE_SCOPE },
          ...site.domains.map((domain) => ({
            label: domain.host,
            value: domain.id,
          })),
        ],
        description:
          msg("A domain-specific record is inserted only on that domain, in addition to site-wide injections."),
      },
      {
        name: "remark",
        label: "Remark",
        type: "textarea",
        placeholder: msg("Google Tag Manager for analytics."),
      },
      {
        name: "requiredConsent",
        label: "Required consent",
        type: "autocomplete",
        options: consentPurposes.map((value) => ({
          label: consentPurposeLabels[value],
          value,
        })),
        props: { multiple: true, emitValueOnly: true },
        description:
          msg("Leave empty for necessary code that can run before a visitor makes a choice."),
      },
      {
        name: "status",
        label: "Status",
        type: "select",
        options: [
          { label: "Active", value: "active" },
          { label: "Disabled", value: "disabled" },
        ],
      },
      {
        name: "snippets",
        label: msg("Snippets"),
        type: "document-injection-snippets",
        required: true,
        description:
          msg("Install code at document placements. One provider can use multiple placements."),
        props: snippetArrayProps as unknown as Record<string, unknown>,
      },
      {
        name: "subscriptions",
        label: "Subscriptions",
        type: "array",
        description:
          msg("Optional cms.subscribe handlers. Output after the cms kernel and before install snippets when consent allows this injection."),
        props: subscriptionArrayProps as unknown as Record<string, unknown>,
      },
    ],
    [site.domains, snippetArrayProps, subscriptionArrayProps],
  );
  const mutation = useMutation({
    mutationFn: (input: Values) => {
      const payload = {
        domainId:
          input.domainId === SITE_WIDE_SCOPE ? undefined : input.domainId,
        remark: input.remark.trim() || null,
        snippets: input.snippets.map((snippet) => ({
          placement: snippet.placement,
          code: normalizeSnippetCode(snippet.code)!,
          sandbox: snippet.sandbox === true,
        })),
        subscriptions: input.subscriptions,
        requiredConsent:
          input.requiredConsent as (typeof consentPurposes)[number][],
        status: input.status,
        ...(injection ? {} : { sortOrder }),
      };
      return injection
        ? cmsApi.injection.update({ injectionId: injection.id,
            ...payload,
            domainId: input.domainId === SITE_WIDE_SCOPE ? "" : input.domainId,
            expectedRevision: injection.revision,
          })
        : cmsApi.injection.create({ siteId: site.id, ...payload });
    },
    onSuccess: async () => {
      toast.success(
        injection ? t("Document injection updated") : t("Document injection created"),
      );
      await queryClient.invalidateQueries({
        queryKey: injectionsQueryKey(site.id),
      });
      onOpenChange(false);
    },
    onError: (error) =>
      toast.error(toErrorMessage(error, msg("Failed to save document injection"))),
  });
  const actions = useMemo<AppFormAction<Values>[]>(
    () => [
      { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
      {
        key: "submit",
        label: injection ? "Save changes" : msg("Create injection"),
        type: "submit",
        loadingLabel: "Saving...",
      },
    ],
    [injection],
  );
  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={
        injection ? t("Edit document injection") : t("Create document injection")
      }
      description={t("Configure trusted document code for {site}.", { site: site.remark || site.id })}
    >
      <AppForm<Values>
        key={
          injection
            ? `${injection.id}-${injection.revision}`
            : `${site.id}-${createVersion}`
        }
        schema={schema}
        defaultValues={values}
        fields={fields}
        controls={documentInjectionControls.controls}
        actions={actions}
        disabled={disabled || mutation.isPending}
        layout={{ columns: 1, maxWidth: "2xl" }}
        renderFieldActionBefore={(fieldSchema) => {
          const fieldDisabled = disabled || mutation.isPending;
          if (fieldSchema.type === "document-injection-snippets") {
            return (
              <DocumentInjectionSnippetActions
                fieldSchema={fieldSchema}
                disabled={fieldDisabled}
              />
            );
          }
          if ("name" in fieldSchema && fieldSchema.name === "subscriptions") {
            return (
              <DocumentInjectionSubscriptionActions
                fieldSchema={fieldSchema}
                disabled={fieldDisabled}
              />
            );
          }
          return null;
        }}
        onSubmit={(input) => mutation.mutateAsync(input)}
      />
    </SheetView>
  );
}
