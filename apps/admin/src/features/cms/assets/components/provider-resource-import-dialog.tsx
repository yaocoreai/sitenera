import { useMemo, useState } from "react";
import { z } from "zod";
import { AppForm } from "@admin/common/form/form";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { PageDialog } from "@admin/common/shell/page-dialog";
import {
  parseProviderResourceInput,
  type ParsedProviderResource,
} from "../lib/provider-resource-input";
import { fetchProviderOEmbed } from "../lib/oembed";
import type { CmsAssetProvider } from "../lib/asset";
import { assetProviderEditsLinkCopy } from "../../contract/asset-driver.ts";
import { isPublicLinkHref } from "../lib/site-link";
import { t, msg } from "@admin/common/i18n";

type ProviderResourceFormValues = { title: string; resource: string; remark: string };
type SiteLinkFormValues = { title: string; href: string; remark: string };
const importCopySchema = {
  title: z.string().trim().min(1, msg("Enter a title")).max(200, msg("Title must be 200 characters or fewer")),
  remark: z.string().trim().max(500, msg("Remark must be 500 characters or fewer")),
};
export type ImportedProviderResource = ParsedProviderResource & {
  titleOverride?: string;
  remark?: string;
  oembed?: Awaited<ReturnType<typeof fetchProviderOEmbed>>;
};

export function ProviderResourceImportDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: CmsAssetProvider;
  pending: boolean;
  onSubmit: (items: ImportedProviderResource[]) => void;
}) {
  const handleOpenChange = (nextOpen: boolean) => {
    if (!props.pending) props.onOpenChange(nextOpen);
  };
  if (assetProviderEditsLinkCopy(String(props.provider.key ?? ""))) {
    return (
      <SiteLinkImportDialog
        open={props.open}
        onOpenChange={handleOpenChange}
        pending={props.pending}
        onSubmit={props.onSubmit}
      />
    );
  }
  return <ProviderResourceImportForm {...props} onOpenChange={handleOpenChange} />;
}

function ProviderResourceImportForm({
  open,
  onOpenChange,
  provider,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: CmsAssetProvider;
  pending: boolean;
  onSubmit: (items: ImportedProviderResource[]) => void;
}) {
  const [enriching, setEnriching] = useState(false);
  const handleOpenChange = (nextOpen: boolean) => {
    if (!enriching) onOpenChange(nextOpen);
  };
  const schema = useMemo(
    () =>
      z.object({
        ...importCopySchema,
        resource: z
          .string()
          .trim()
          .min(1, msg("Enter a resource ID or sharing URL"))
          .superRefine((value, context) => {
            try {
              parseProviderResourceInput(provider, value);
            } catch (error) {
              context.addIssue({
                code: "custom",
                message:
                  error instanceof Error ? error.message : msg("Invalid resource"),
              });
            }
          }),
      }),
    [provider],
  );
  const fields: FormFieldSchema<ProviderResourceFormValues>[] = [
    { name: "title", label: "Title", type: "input", required: true },
    {
      name: "resource",
      label: msg("Paste resource"),
      type: "textarea",
      required: true,
      placeholder: provider.resourceIdPlaceholder,
    },
    { name: "remark", label: "Remark", type: "textarea", placeholder: msg("Optional note for editors") },
  ];
  const defaultValues = useMemo(() => ({ title: "", resource: "", remark: "" }), []);
  const actions: AppFormAction<ProviderResourceFormValues>[] = [
    {
      key: "cancel",
      label: "Cancel",
      type: "button",
      variant: "outline",
      onClick: () => handleOpenChange(false),
    },
    {
      key: "submit",
      label: msg("Add resource"),
      loadingLabel: msg("Adding..."),
      type: "submit",
    },
  ];
  return (
    <PageDialog
      open={open} onOpenChange={handleOpenChange}
      title={t("Add {provider} resource", { provider: provider.label })}
      description={t("Paste a resource ID or sharing URL. Common URLs are converted automatically and the resource is added to the current virtual directory.")}
      className="sm:max-w-lg"
      onSubmit={(event) => event.stopPropagation()}
    >
      <AppForm<ProviderResourceFormValues>
        key={`${provider.key}:${open ? "open" : "closed"}`}
        schema={schema}
        defaultValues={defaultValues}
        fields={fields}
        actions={actions}
        disabled={pending}
        onSubmit={async (values) => {
          const items = parseProviderResourceInput(
            provider,
            values.resource,
          );
          if (!items.length)
            throw new Error(msg("Enter a resource ID or sharing URL"));
          setEnriching(true);
          try {
            const enriched = await Promise.all(
              items.map(async (item) => ({
                ...item,
                titleOverride: values.title.trim(),
                remark: values.remark.trim(),
                oembed: await fetchProviderOEmbed(
                  provider.key,
                  item.resourceId,
                  values.resource.trim(),
                ),
              })),
            );
            onSubmit(enriched);
          } finally {
            setEnriching(false);
          }
        }}
        layout={{ columns: 1 }}
        className="max-w-none gap-0"
        fieldsClassName="gap-4"
        actionsClassName="flex justify-end gap-2 pt-6"
      />
    </PageDialog>
  );
}

function SiteLinkImportDialog({
  open,
  onOpenChange,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  onSubmit: (items: ImportedProviderResource[]) => void;
}) {
  const schema = useMemo(
    () => z.object({
      ...importCopySchema,
      href: z.string().min(1, msg("Enter a URL")).max(2048, msg("URL must be 2048 characters or fewer")).refine(isPublicLinkHref, msg("Enter an HTTPS URL")),
    }),
    [],
  );
  const fields: FormFieldSchema<SiteLinkFormValues>[] = [
    { name: "title", label: "Title", type: "input", required: true, placeholder: "Link title" },
    { name: "href", label: "URL", type: "input", required: true, placeholder: "https://example.com/docs" },
    { name: "remark", label: "Remark", type: "textarea", placeholder: msg("Optional note for editors") },
  ];
  const defaultValues = useMemo(() => ({ title: "", href: "", remark: "" }), []);
  const actions: AppFormAction<SiteLinkFormValues>[] = [
    { key: "cancel", label: "Cancel", type: "button", variant: "outline", onClick: () => onOpenChange(false) },
    { key: "submit", label: "Add link", loadingLabel: msg("Adding..."), type: "submit" },
  ];
  return (
    <PageDialog
      open={open} onOpenChange={onOpenChange}
      title={t("Add link")}
      description={t("Custom links keep a title, address, and optional remark.")}
      className="sm:max-w-lg"
      onSubmit={(event) => event.stopPropagation()}
    >
      <AppForm<SiteLinkFormValues>
        key={open ? "open" : "closed"}
        schema={schema}
        defaultValues={defaultValues}
        fields={fields}
        actions={actions}
        disabled={pending}
        onSubmit={async (values) => {
          onSubmit([{ resourceId: values.href, type: "link", titleOverride: values.title.trim(), remark: values.remark.trim() }]);
        }}
        layout={{ columns: 1 }}
        className="max-w-none gap-0"
        fieldsClassName="gap-4"
        actionsClassName="flex justify-end gap-2 pt-6"
      />
    </PageDialog>
  );
}
