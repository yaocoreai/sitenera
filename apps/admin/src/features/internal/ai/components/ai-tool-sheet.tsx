import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { aiApi, type AICatalogTool } from "@admin/api/modules/ai";
import { AppForm } from "@admin/common/form/form";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import { t, msg } from "@admin/common/i18n";

const toolFormSchema = z.object({
  description: z.string().trim().min(1, msg("Enter a description")).max(1_000, msg("Use at most 1000 characters")),
  inputSchema: z.string(),
});

type ToolFormValues = z.infer<typeof toolFormSchema>;

type AIToolSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tool: AICatalogTool;
};

export function AIToolSheet({ open, onOpenChange, tool }: AIToolSheetProps) {
  const client = useQueryClient();
  const fields = useMemo<FormFieldSchema<ToolFormValues>[]>(() => [
    {
      name: "description",
      label: msg("Description"),
      type: "code",
      required: true,
      description: msg("Saving the code description removes the config override."),
      props: { language: "plaintext", minHeight: 180, wordWrap: true },
    },
    {
      name: "inputSchema",
      label: msg("Input schema"),
      type: "code",
      props: { language: "json", mode: "readonly", minHeight: 180, wordWrap: true },
    },
  ], [tool]);
  const actions = useMemo<AppFormAction<ToolFormValues>[]>(() => [
    { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
    { key: "submit", label: msg("Save tool"), type: "submit", loadingLabel: "Saving..." },
  ], []);
  const mutation = useMutation({
    mutationFn: (values: ToolFormValues) => aiApi.updateTool({
      key: tool.key,
      description: values.description,
    }),
    onSuccess: async () => {
      toast.success(t("Tool saved"));
      await client.invalidateQueries({ queryKey: ["internal", "ai"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error(error instanceof Error ? t(error.message) : t("Tool save failed"));
    },
  });

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={tool.key}
      description={t("The description can be overridden. The input schema and agent allowlist stay in code.")}
    >
      <AppForm<ToolFormValues>
        key={tool.key}
        schema={toolFormSchema}
        defaultValues={{
          description: tool.description,
          inputSchema: tool.inputSchema === undefined ? "" : JSON.stringify(tool.inputSchema, null, 2),
        }}
        fields={fields}
        actions={actions}
        disabled={mutation.isPending}
        layout={{ columns: 1, maxWidth: "sm", align: "center" }}
        onSubmit={(values) => mutation.mutateAsync(values)}
      />
    </SheetView>
  );
}
