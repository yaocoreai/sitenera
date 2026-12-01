import { AppForm } from "@admin/common/form/form";
import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import type { ChatSettings } from "@admin/api/modules/chat";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { chatSettingsQueryKey, saveChatSettingsPatch, toErrorMessage } from "../lib/chat";
import { t, msg } from "@admin/common/i18n";

const schema = z.object({
  enabled: z.boolean(),
  instructions: z.string().trim().min(1, msg("Enter instructions")).max(100_000, msg("Use at most 100000 characters")),
  provider: z.string().min(1, msg("Select a provider")),
  modelId: z.string().trim().min(1, msg("Enter a model")).max(240, msg("Use at most 240 characters")),
  tools: z.array(z.string()).max(32, msg("Use at most 32 tools")),
  maxSteps: z.number({ error: msg("Enter a step limit") }).int().min(1, msg("Use at least 1 step")),
});

type Values = z.infer<typeof schema>;

const actions: AppFormAction<Values>[] = [
  { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
  { key: "submit", label: "Save changes", type: "submit", loadingLabel: "Saving..." },
];

type Props = {
  siteId: string;
  settings: ChatSettings;
};

export function ChatAgentForm({ siteId, settings }: Props) {
  const client = useQueryClient();
  const toolOptions = useMemo(
    () => settings.availableTools.map((tool) => ({
      label: tool.key,
      value: tool.key,
      description: tool.description,
    })),
    [settings.availableTools],
  );
  const allowed = useMemo(
    () => new Set(settings.availableTools.map((tool) => tool.key)),
    [settings.availableTools],
  );
  const providerOptions = useMemo(
    () => settings.providers.map((provider) => ({ label: provider.key, value: provider.key })),
    [settings.providers],
  );
  const fields = useMemo<FormFieldSchema<Values>[]>(
    () => [
      { name: "enabled", label: "Enabled", type: "switch" },
      {
        name: "provider",
        label: "Provider",
        type: "select",
        required: true,
        description: providerOptions.length
          ? msg("Model provider for chat.support. Same configuration as AI settings.")
          : msg("No providers are registered."),
        options: providerOptions,
        disabled: providerOptions.length === 0,
      },
      {
        name: "modelId",
        label: "Model",
        type: "input",
        required: true,
        description: msg("Model id for chat.support."),
      },
      {
        name: "maxSteps",
        label: msg("Max steps"),
        type: "number",
        required: true,
        description: msg("Maximum model turns, including tool calls."),
        props: { min: 1, step: 1 },
      },
      {
        name: "instructions",
        label: msg("Instructions"),
        type: "code",
        required: true,
        description: "chat.support agent instructions. Saving updates the same configuration as AI settings. A reply adds the chat tool instructions, then the selected prompts from Corpus.",
        props: { language: "plaintext", minHeight: 240, wordWrap: true },
      },
      {
        name: "tools",
        label: "Tools",
        type: "autocomplete",
        description: toolOptions.length
          ? msg("Tools enabled on chat.support. Saving replaces the agent tool list.")
          : msg("No tools are registered."),
        options: toolOptions,
        props: { multiple: true, emitValueOnly: true },
        disabled: toolOptions.length === 0,
      },
    ],
    [providerOptions, toolOptions],
  );
  const save = useMutation({
    mutationFn: (values: Values) =>
      saveChatSettingsPatch(siteId, {
        enabled: values.enabled,
        instructions: values.instructions.trim(),
        provider: values.provider,
        modelId: values.modelId.trim(),
        tools: values.tools.filter((item) => allowed.has(item)),
        maxSteps: values.maxSteps,
      }),
    onSuccess: (saved) => {
      client.setQueryData(chatSettingsQueryKey(siteId), saved);
      toast.success(t("Agent settings saved"));
    },
    onError: (error) => toast.error(toErrorMessage(error, msg("Unable to save agent settings"))),
  });
  return (
    <AppForm<Values>
      key={`agent:${settings.enabled}:${settings.provider}:${settings.modelId}:${settings.maxSteps}:${settings.instructions}:${settings.tools.join(",")}`}
      schema={schema}
      defaultValues={{
        enabled: settings.enabled,
        instructions: settings.instructions,
        provider: settings.provider,
        modelId: settings.modelId,
        tools: settings.tools.filter((tool) => allowed.has(tool)),
        maxSteps: settings.maxSteps,
      }}
      fields={fields}
      actions={actions}
      layout={{ columns: 1, maxWidth: "full" }}
      disabled={save.isPending}
      onSubmit={async (values) => {
        await save.mutateAsync(values);
      }}
    />
  );
}
