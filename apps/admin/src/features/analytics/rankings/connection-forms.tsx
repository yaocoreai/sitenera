import { countryAlpha3Options } from "@admin/common/utils/countries";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { bingPerformanceApi, searchPerformanceApi, type BingPerformance, type SearchPerformance } from "@admin/api/modules/analytics";
import { AppForm } from "@admin/common/form/form";
import type { UploadFileValue } from "@admin/common/form/upload";
import { t, msg } from "@admin/common/i18n";

export const keywordsKey = ["analytics", "search-keywords"];
export const queryKey = ["analytics", "search-performance"];
export const bingKey = [...queryKey, "bing"];

export const settingsActions = [
  { key: "reset", label: msg("Reset"), type: "reset" as const, variant: "outline" as const },
  { key: "submit", label: msg("Save changes"), type: "submit" as const, loadingLabel: msg("Saving...") },
];

type GoogleValues = Pick<SearchPerformance, "property" | "device" | "country"> & { account: UploadFileValue | null };

export function GoogleSettings({ report }: { report: SearchPerformance }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: async (values: GoogleValues) => searchPerformanceApi.save({
      property: values.property.trim(), country: values.country?.trim() || "", device: values.device === "all" ? "" : values.device,
      revision: report.revision, account: await values.account?.file?.text(),
    }),
    onSuccess: data => {
      client.setQueryData(queryKey, data);
      void client.invalidateQueries({ queryKey: keywordsKey });
      toast.success(t("Google Search Console settings saved"));
    },
  });
  return <AppForm<GoogleValues>
    defaultValues={{ property: report.property, country: report.country.toUpperCase(), device: report.device || "all", account: null }}
    fields={[
      { name: "property", label: msg("Search Console property"), type: "input", required: true, placeholder: "sc-domain:example.com" },
      { name: "account", label: report.configured ? msg("Replace service account JSON") : msg("Service account JSON"), type: "upload",
        required: !report.configured, description: report.configured ? msg("Leave blank to keep saved credential") : undefined,
        props: { accept: ".json,application/json", maxFiles: 1 } },
      { name: "country", label: msg("Country (optional, ISO alpha-3)"), type: "autocomplete", props: { emitValueOnly: true }, options: countryAlpha3Options() },
      { name: "device", label: msg("Device"), type: "select", props: { clearable: false }, options: [
        { value: "all", label: msg("All devices") }, { value: "MOBILE", label: msg("Mobile") },
        { value: "DESKTOP", label: msg("Desktop") }, { value: "TABLET", label: msg("Tablet") },
      ] },
    ]}
    layout={{ columns: 1, maxWidth: "full" }}
    actions={settingsActions} disabled={save.isPending}
    onValidate={({ values }) => {
      if (!values.property.trim()) return { path: "property", message: msg("Enter the Search Console property.") };
      if (!report.configured && !values.account?.file) return { path: "account", message: msg("Upload a Google service account JSON file.") };
      if (values.country?.trim() && !/^[a-z]{3}$/i.test(values.country.trim()))
        return { path: "country", message: msg("Enter a three-letter country code.") };
    }}
    onSubmit={async values => { await save.mutateAsync(values); }}
  />;
}

export function BingSettings({ report }: { report: BingPerformance }) {
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: ({ site, apiKey }: { site: string; apiKey: string }) =>
      bingPerformanceApi.save({ site: site.trim(), apiKey: apiKey.trim() || undefined, revision: report.revision }),
    onSuccess: data => client.setQueryData(bingKey, data),
  });
  return <AppForm
    defaultValues={{ site: report.site, apiKey: "" }}
    fields={[
      { name: "site", label: msg("Verified Bing site URL"), type: "input", required: true, placeholder: "https://example.com/" },
      { name: "apiKey", label: report.configured ? msg("Replace Bing API key") : msg("Bing Webmaster API key"), type: "password", required: !report.configured },
    ]}
    layout={{ columns: 1, maxWidth: "full" }}
    actions={settingsActions} disabled={save.isPending}
    onValidate={({ values }) => {
      if (!URL.canParse(values.site.trim())) return { path: "site", message: msg("Enter the verified Bing site URL.") };
      if (!report.configured && !values.apiKey.trim()) return { path: "apiKey", message: msg("Enter the Bing Webmaster API key.") };
    }}
    onSubmit={async values => { await save.mutateAsync(values); }}
  />;
}
