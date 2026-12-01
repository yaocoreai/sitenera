import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { aiApi, type AICatalogAgent, type AICatalogProvider } from "@admin/api/modules/ai";
import { AppForm } from "@admin/common/form/form";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import { useT, msg } from "@admin/common/i18n";

const agentFormSchema = z.object({
  enabled: z.boolean(),
  instructions: z.string().trim().min(1, msg("Enter instructions")).max(100_000, msg("Use at most 100000 characters")),
  provider: z.string().min(1, msg("Select a provider")),
  modelId: z.string().trim().min(1, msg("Enter a model")).max(240, msg("Use at most 240 characters")),
  tools: z.array(z.string()).max(32, msg("Use at most 32 tools")),
  maxSteps: z.number({ error: msg("Enter a step limit") }).int().min(1, msg("Use at least 1 step")),
  temperature: z.number().min(0, msg("Use 0 or higher")).max(2, msg("Use 2 or lower")).optional(),
  maxOutputTokens: z.number().int().min(1, msg("Use at least 1 token")).max(1_000_000, msg("Use at most 1000000 tokens")).optional(),
});

type AgentFormValues = z.infer<typeof agentFormSchema>;

type AIAgentSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: AICatalogAgent;
  providers: readonly AICatalogProvider[];
};

function formValues(agent: AICatalogAgent): AgentFormValues {
  return {
    enabled: agent.enabled,
    instructions: agent.instructions,
    provider: agent.provider,
    modelId: agent.modelId,
    tools: [...agent.tools],
    maxSteps: agent.maxSteps,
    ...(agent.temperature !== null ? { temperature: agent.temperature } : {}),
    ...(agent.maxOutputTokens !== null ? { maxOutputTokens: agent.maxOutputTokens } : {}),
  };
}

export function AIAgentSheet({ open, onOpenChange, agent, providers }: AIAgentSheetProps) {
  const client = useQueryClient();
  const t = useT();
  const initialValues = useMemo(() => formValues(agent), [agent]);
  const fields = useMemo<FormFieldSchema<AgentFormValues>[]>(() => [
    { name: "enabled", label: "Enabled", type: "switch" },
    {
      name: "instructions",
      label: msg("Instructions"),
      type: "code",
      required: true,
      props: { language: "plaintext", minHeight: 240, wordWrap: true },
    },
    {
      name: "provider",
      label: "Provider",
      type: "select",
      required: true,
      options: providers.map((provider) => ({ label: provider.key, value: provider.key })),
    },
    {
      name: "modelId",
      label: "Model",
      type: "input",
      required: true,
    },
    {
      name: "tools",
      label: "Tools",
      type: "autocomplete",
      description: agent.allowedTools.length
        ? t("Choose registered tools. Saving replaces the code default{defaults}. At most 32. The next model turn after a tool call needs another step.", { defaults: agent.defaults.tools.length ? ` (${agent.defaults.tools.join(", ")})` : "" })
        : msg("No tools are registered."),
      options: agent.allowedTools.map((key) => ({ label: key, value: key })),
      props: { multiple: true, emitValueOnly: true },
      disabled: agent.allowedTools.length === 0,
    },
    {
      name: "maxSteps",
      label: msg("Max steps"),
      type: "number",
      required: true,
      description: t("Code default is {maxSteps}.", { maxSteps: agent.defaults.maxSteps }),
      props: { min: 1, step: 1 },
    },
    {
      name: "temperature",
      label: msg("Temperature"),
      type: "number",
      description: msg("Leave empty to omit a temperature override."),
      props: { min: 0, max: 2, step: 0.1 },
    },
    {
      name: "maxOutputTokens",
      label: msg("Max output tokens"),
      type: "number",
      description: msg("Leave empty to omit a token override."),
      props: { min: 1, max: 1_000_000, step: 1 },
    },
  ], [agent, providers, t]);
  const actions = useMemo<AppFormAction<AgentFormValues>[]>(() => [
    { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
    { key: "submit", label: msg("Save agent"), type: "submit", loadingLabel: "Saving..." },
  ], []);
  const mutation = useMutation({
    mutationFn: (values: AgentFormValues) => aiApi.updateAgent({
      key: agent.key,
      instructions: values.instructions,
      provider: values.provider,
      modelId: values.modelId,
      tools: values.tools,
      maxSteps: values.maxSteps,
      enabled: values.enabled,
      temperature: values.temperature ?? null,
      maxOutputTokens: values.maxOutputTokens ?? null,
    }),
    onSuccess: async () => {
      toast.success(t("Agent saved"));
      await client.invalidateQueries({ queryKey: ["internal", "ai"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error(error instanceof Error ? t(error.message) : t("Agent save failed"));
    },
  });

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={agent.key}
      description={t("Instructions, model, and tools.")}
    >
      <AppForm<AgentFormValues>
        key={agent.key}
        schema={agentFormSchema}
        defaultValues={initialValues}
        fields={fields}
        actions={actions}
        disabled={mutation.isPending}
        layout={{ columns: 1, maxWidth: "sm", align: "center" }}
        onValidate={({ values }) => {
          if (values.tools.length > 32) {
            return { path: "tools", message: msg("Use at most 32 tools") };
          }
          if (values.tools.some((tool) => !agent.allowedTools.includes(tool))) {
            return { path: "tools", message: msg("Choose a registered tool") };
          }
          return undefined;
        }}
        onSubmit={(values) => mutation.mutateAsync(values)}
      />
    </SheetView>
  );
}
