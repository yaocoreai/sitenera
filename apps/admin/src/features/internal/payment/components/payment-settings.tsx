import { AppForm } from "@admin/common/form/form";
import { PaymentEmpty } from "./payment-empty";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { HttpError } from "@admin/api/http/error";
import { paymentApi, type PaymentDriverSettings } from "@admin/api/modules/payment";
import type { FormFieldSchema } from "@admin/common/form/types";
import { booleanSelectOptions } from "@admin/common/form/select/option-value";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@admin/common/ui/tabs";
import { t, msg } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { copyTextToClipboard } from "@admin/common/utils/clipboard";

type Values = Record<string, string | boolean>;

export function PaymentSettings() {
  const [selected, setSelected] = useState<string | null>(null);
  const query = useQuery({ queryKey: ["internal", "payment", "drivers"], queryFn: paymentApi.drivers });
  if (query.isLoading) return <p className="text-sm text-muted-foreground">{t("Loading payment settings...")}</p>;
  if (query.isError) return <PaymentEmpty error description={msg("Could not load payment settings.")} />;
  const drivers = query.data ?? [];
  const driver = drivers.find((item) => item.key === selected) ?? drivers[0];
  if (!driver) return <PaymentEmpty description={msg("No payment drivers are registered.")} />;
  return <Tabs value={driver.key} onValueChange={setSelected} className="w-full min-w-0 items-center">
    <div className="w-full overflow-x-auto">
      <TabsList className="mx-auto flex w-max max-w-none">{drivers.map((item) => <TabsTrigger key={item.key} value={item.key}>{item.label}</TabsTrigger>)}</TabsList>
    </div>
    {drivers.map((item) => <TabsContent key={item.key} value={item.key} className="w-full max-w-[380px] pt-6">
      <DriverForm key={`${item.key}:${item.version}`} driver={item} />
    </TabsContent>)}
  </Tabs>;
}

function DriverForm({ driver }: { driver: PaymentDriverSettings }) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ["internal", "payment"] });
  const update = useMutation({ mutationFn: (values: Record<string, string | boolean | null>) => paymentApi.updateDriver({ driver: driver.key, version: driver.version, values }),
    onSuccess: async () => { toast.success(t("Payment settings saved.")); await refresh(); },
    onError: (error) => {
      toast.error(t(error instanceof Error ? error.message : msg("Could not save payment settings.")));
      if (error instanceof HttpError && error.status === 409) void refresh();
    },
  });
  const defaults: Values = {};
  const copyWebhook = async () => {
    if (!driver.webhookPath) return;
    try {
      await copyTextToClipboard(driver.webhookPath);
      toast.success(t("Copied"));
    } catch {
      toast.error(t("Copy failed"));
    }
  };
  for (const field of driver.fields) defaults[field.key] = field.type === "secret" ? "" : driver.values[field.key] ?? (field.type === "switch" ? false : field.options?.[0]?.value ?? "");
  const fields: FormFieldSchema<Values>[] = driver.fields.map((field) => ({
    name: field.key, label: field.label,
    type: field.type === "switch" ? "select" : field.type === "secret" ? "password" : field.type === "text" ? "input" : field.type,
    ...(field.type === "switch" ? { options: [...booleanSelectOptions], props: { valueType: "boolean", clearable: false } } : {}),
    ...(field.type === "select" ? { options: field.options?.map((item) => ({ ...item })), props: { clearable: false } } : {}),
    ...(field.placeholder || field.type === "secret" ? { placeholder: field.type === "secret" && driver.secretsSet.includes(field.key) ? t("Saved; leave blank to keep") : field.placeholder } : {}),
  }));
  fields.push({ type: "display", label: msg("Webhook endpoint:"), props: {
    content: driver.webhookPath ? <div className="flex w-full min-w-0 items-center gap-2">
      <code className="min-w-0 flex-1 break-all text-xs">{driver.webhookPath}</code>
      <Button type="button" variant="outline" size="sm" onClick={() => void copyWebhook()}>{t("Copy")}</Button>
    </div> : null,
  } });
  return <AppForm<Values> defaultValues={defaults} fields={fields} layout={{ columns: 1, maxWidth: "full" }} disabled={update.isPending}
      actions={[
        { key: "reset", type: "reset", label: msg("Reset"), variant: "outline" },
        { key: "save", type: "submit", label: msg("Save settings"), loadingLabel: "Saving..." },
      ]}
      onSubmit={async (values) => { await update.mutateAsync(values); }} />;
}
