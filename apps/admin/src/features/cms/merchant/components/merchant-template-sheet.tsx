import { AppForm } from "@admin/common/form/form";
import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { cmsApi } from "@admin/api/modules/cms";
import type { CmsModule } from "@admin/api/modules/cms-module";
import type { CmsMerchantTemplate } from "@admin/api/modules/cms-merchant";
import { t, msg } from "@admin/common/i18n";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import { MerchantTemplateActions } from "./merchant-template-actions";
import {
  merchantTemplateStarter,
  parseMerchantTemplateText,
  stringifyMerchantTemplate,
  toErrorMessage,
} from "../lib/merchant";

const schema = z.object({
  moduleId: z.string().uuid(msg("Select a page module")),
  contentText: z.string().superRefine((value, context) => {
    try {
      parseMerchantTemplateText(value);
    } catch (error) {
      context.addIssue({ code: "custom", message: error instanceof Error ? error.message : msg("Invalid template") });
    }
  }),
});

type MerchantTemplateValues = z.infer<typeof schema>;

const codeProps = { tabSize: 2, wordWrap: true, expandable: true } as const;

export function MerchantTemplateSheet({
  open,
  onOpenChange,
  siteId,
  modules,
  template,
  canUpdate,
  createVersion = 0,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  siteId: string;
  modules: readonly CmsModule[];
  template?: CmsMerchantTemplate;
  canUpdate: boolean;
  createVersion?: number;
}) {
  const queryClient = useQueryClient();
  const detailQuery = useQuery({
    queryKey: ["cms", "merchant", "template", template?.moduleId],
    queryFn: () => cmsApi.merchant.read({ moduleId: template!.moduleId }),
    enabled: open && Boolean(template),
  });
  const moduleOptions = useMemo(
    () => modules.map((module) => ({ label: `${module.name} (${module.key})`, value: module.id })),
    [modules],
  );
  const fields = useMemo<FormFieldSchema<MerchantTemplateValues>[]>(() => [
    {
      name: "moduleId",
      label: "Page module",
      type: "select",
      required: true,
      disabled: Boolean(template) || !canUpdate,
      options: template
        ? [{ label: `${template.moduleName} (${template.moduleKey})`, value: template.moduleId }]
        : moduleOptions,
      description: msg("One feed file is published for this module."),
    },
    {
      name: "contentText",
      label: msg("Feed template"),
      type: "code",
      required: true,
      disabled: !canUpdate,
      description: "Each key is a Google attribute. id, title, description, link, image_link, price, and availability are required. price is a number with at most 2 decimal places; the feed adds the site currency.",
      props: { ...codeProps, language: "json", minHeight: 420 },
    },
  ], [canUpdate, moduleOptions, template]);
  const defaultValues = useMemo<MerchantTemplateValues>(() => ({
    moduleId: template?.moduleId ?? modules[0]?.id ?? "",
    contentText: stringifyMerchantTemplate(template ? detailQuery.data?.content ?? merchantTemplateStarter : merchantTemplateStarter),
  }), [detailQuery.data?.content, modules, template]);
  const mutation = useMutation({
    mutationFn: (values: MerchantTemplateValues) => cmsApi.merchant.save({
      moduleId: values.moduleId,
      content: parseMerchantTemplateText(values.contentText),
    }),
    onSuccess: async (saved) => {
      toast.success(template ? t("Merchant template updated") : t("Merchant template created"));
      await queryClient.invalidateQueries({ queryKey: ["cms", "merchant"] });
      await queryClient.setQueryData(["cms", "merchant", "template", saved.moduleId], saved);
      onOpenChange(false);
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Failed to save merchant template"))),
  });
  const actions: AppFormAction<MerchantTemplateValues>[] = canUpdate
    ? [
      { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
      { key: "submit", label: "Save", type: "submit", loadingLabel: "Saving..." },
    ]
    : [];

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={template ? msg("Edit merchant template") : "Create merchant template"}
      description={msg("Map one published page entry to one product item.")}
      isLoading={Boolean(template) && detailQuery.isLoading}
      isError={Boolean(template) && detailQuery.isError}
      error={detailQuery.error}
      errorTitle={msg("Template could not be loaded")}
    >
      {(!template || detailQuery.data) ? (
        <AppForm<MerchantTemplateValues>
          key={`${template?.moduleId ?? `create-${createVersion}`}-${detailQuery.dataUpdatedAt}`}
          schema={schema}
          defaultValues={defaultValues}
          fields={fields}
          actions={actions}
          disabled={mutation.isPending}
          layout={{ columns: 1, maxWidth: "full" }}
          renderFieldActionBefore={(fieldSchema) =>
            fieldSchema.type === "code" && "name" in fieldSchema && fieldSchema.name === "contentText" ? (
              <MerchantTemplateActions
                disabled={mutation.isPending || !canUpdate}
                siteId={siteId}
                fieldName={fieldSchema.name}
              />
            ) : null
          }
          onSubmit={(values) => mutation.mutateAsync(values)}
        />
      ) : null}
    </SheetView>
  );
}
