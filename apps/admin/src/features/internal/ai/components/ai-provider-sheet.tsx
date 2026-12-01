import { useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { aiApi, type AICatalogProvider } from "@admin/api/modules/ai";
import { AppForm } from "@admin/common/form/form";
import type { AppFormAction, FormFieldSchema } from "@admin/common/form/types";
import { SheetView } from "@admin/common/ui/sheet-view";
import { t, msg } from "@admin/common/i18n";

const protocols = ["openai", "anthropic", "openai-compatible"] as const;

const providerFormSchema = z.object({
  enabled: z.boolean(),
  protocol: z.enum(protocols),
  baseUrl: z.string().trim().max(2048, msg("Use at most 2048 characters")),
  apiKey: z.string().max(4096, msg("Use at most 4096 characters")),
});

type ProviderFormValues = z.infer<typeof providerFormSchema>;

type AIProviderSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: AICatalogProvider;
};

function needsCompatibleAddress(provider: AICatalogProvider, values: ProviderFormValues) {
  if (values.protocol !== "openai-compatible" || values.baseUrl.trim()) return false;
  return provider.defaults.protocol !== "openai-compatible" || !provider.defaults.baseUrl;
}

export function AIProviderSheet({ open, onOpenChange, provider }: AIProviderSheetProps) {
  const client = useQueryClient();
  const initialValues = useMemo<ProviderFormValues>(() => ({
    enabled: provider.enabled,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    apiKey: "",
  }), [provider]);
  const fields = useMemo<FormFieldSchema<ProviderFormValues>[]>(() => [
    {
      name: "enabled",
      label: "Enabled",
      type: "switch",
      description: msg("Turn this off to reject calls immediately. Translation fails instead of waiting for the model."),
    },
    {
      name: "protocol",
      label: msg("Protocol"),
      type: "select",
      required: true,
      options: protocols.map((protocol) => ({ label: protocol, value: protocol })),
    },
    {
      name: "baseUrl",
      label: msg("Base URL"),
      type: "input",
      description: msg("Shows the address in use. Clear it to use the protocol default. An OpenAI-compatible provider needs an address."),
    },
    {
      name: "apiKey",
      label: msg("API key"),
      type: "password",
      placeholder: msg("Leave blank to keep the current key"),
    },
  ], []);
  const actions = useMemo<AppFormAction<ProviderFormValues>[]>(() => [
    { key: "reset", label: msg("Reset"), type: "reset", variant: "outline" },
    { key: "submit", label: msg("Save provider"), type: "submit", loadingLabel: "Saving..." },
  ], []);
  const mutation = useMutation({
    mutationFn: (values: ProviderFormValues) => aiApi.updateProvider({
      key: provider.key,
      protocol: values.protocol,
      baseUrl: values.baseUrl,
      apiKey: values.apiKey,
      enabled: values.enabled,
      clearApiKey: false,
    }),
    onSuccess: async () => {
      toast.success(t("Provider saved"));
      await client.invalidateQueries({ queryKey: ["internal", "ai"] });
      onOpenChange(false);
    },
    onError: (error) => {
      toast.error(error instanceof Error ? t(error.message) : t("Provider save failed"));
    },
  });

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={provider.key}
      description={t("Protocol, address, key, and whether calls are accepted.")}
    >
      <AppForm<ProviderFormValues>
        key={provider.key}
        schema={providerFormSchema}
        defaultValues={initialValues}
        fields={fields}
        actions={actions}
        disabled={mutation.isPending}
        layout={{ columns: 1, maxWidth: "sm", align: "center" }}
        onValidate={({ values }) => {
          if (needsCompatibleAddress(provider, values)) {
            return { path: "baseUrl", message: msg("Enter a base URL for an OpenAI-compatible provider") };
          }
          if (values.apiKey && /[\u0000\r\n]/.test(values.apiKey)) {
            return { path: "apiKey", message: msg("API key cannot contain a line break or a null character") };
          }
          return undefined;
        }}
        onSubmit={(values) => mutation.mutateAsync(values)}
      />
    </SheetView>
  );
}
