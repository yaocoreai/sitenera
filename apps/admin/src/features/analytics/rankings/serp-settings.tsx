import { countrySelectOptions } from "@admin/common/utils/countries";
import { languageSelectOptions, languageOptionsForCodes } from "@admin/common/utils/languages";
import { mergeFormOptions } from "@admin/common/form/option-search";
import { providerName } from "./providers";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { serpApi, type SerpSettings, type SerpChannel } from "@admin/api/modules/analytics";
import type { FormArrayControlProps } from "@admin/common/form/types";
import { AppForm } from "@admin/common/form/form";
import { msg, useT } from "@admin/common/i18n";
import { settingsActions } from "./connection-forms";

type ChannelDraft = Omit<SerpChannel, "configured" | "enabled"> & { serpapi: string; dataforseo: string };
type ProviderValues = { channels: ChannelDraft[] };

function ProviderForm({ settings }: { settings: SerpSettings }) {
  const t = useT();
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: ({ channels }: ProviderValues) => serpApi.save({
      revision: settings.revision,
      channels: channels.map(({ engine, channelId, provider, domain, language, country, ...keys }) => ({
        engine, channelId, provider, domain: domain.trim(), language: language.trim(), country,
        credential: provider === "direct" ? undefined : keys[provider]?.trim() || undefined,
      })),
    }),
    onSuccess: data => { client.setQueryData(["serp-settings"], data); void client.invalidateQueries({ queryKey: ["serp-samples"] }); },
  });
  const languages = mergeFormOptions(languageOptionsForCodes(settings.channels.map(channel => channel.language)), languageSelectOptions());
  const array: FormArrayControlProps<ProviderValues> = {
    columns: 1, itemLabel: "Channel", copyable: false,
    defaultValue: () => ({ engine: "google", channelId: crypto.randomUUID(), provider: "direct", domain: "", language: "en-us", country: "US",
      serpapi: "", dataforseo: "" }),
    summary: item => ({
      title: (item.engine === "bing" ? "Bing" : "Google") + " · " + providerName(String(item.provider)),
      description: [item.domain, [item.language, item.country].join(" / ")].filter(Boolean).join(" · "),
    }),
    fields: [
      { name: "engine", label: msg("Search engine"), type: "select", required: true, props: { clearable: false },
        options: [{ value: "google", label: "Google" }, { value: "bing", label: "Bing" }] },
      { name: "provider", label: msg("API provider"), description: msg("Built-in queries need no API key. Search engines may block or rate-limit requests."), type: "select", props: { clearable: false }, options: [
        { value: "direct", label: msg("Built-in direct query") }, { value: "serpapi", label: "SerpApi" }, { value: "dataforseo", label: "DataForSEO" },
      ] },
      ...(["serpapi", "dataforseo"] as const).map(name => ({
        name, label: name === "serpapi" ? msg("API key") : msg("API login:password"), type: "password",
        visibleWhen: { field: "provider", value: name }, description: msg("Leave blank to keep saved credential"),
      })),
      { name: "domain", label: msg("Target domain"), type: "input", placeholder: "example.com" },
      { name: "country", label: msg("Country"), type: "autocomplete", required: true, props: { emitValueOnly: true },
        options: countrySelectOptions().map(option => ({ ...option, value: option.value.toUpperCase() })) },
      { name: "language", label: msg("Search language"), type: "autocomplete", required: true, props: { emitValueOnly: true }, options: languages },
    ],
  };
  return <AppForm<ProviderValues>
    defaultValues={{ channels: settings.channels.map(c => ({ ...c, serpapi: "", dataforseo: "" })) }}
    fields={[{ name: "channels", label: msg("Channels"), type: "array", props: { ...array } }]}
    layout={{ columns: 1, maxWidth: "full" }} actions={settingsActions} disabled={save.isPending}
    onValidate={({ values }) => {
      for (const [index, c] of values.channels.entries()) {
        const existing = settings.channels.find(old => old.channelId === c.channelId && old.provider === c.provider);
        let issue = "";
        if (c.provider !== "direct" && !c[c.provider]?.trim() && !existing?.configured) issue = msg("Enter a provider credential.");
        else if (!c.domain.trim()) issue = msg("Enter the target hostname.");

        if (issue) return { path: "channels", message: t("Channel") + " " + (index + 1) + " · " + t(issue) };
      }
    }}
    onSubmit={async values => { await save.mutateAsync(values); }}
  />;
}

export function SerpSettingsPanel() {
  const t = useT();
  const query = useQuery({ queryKey: ["serp-settings"], queryFn: serpApi.settings });
  if (query.isPending) return <p>{t("Loading...")}</p>;
  if (query.error) return <p role="alert">{t(query.error.message)}</p>;
  return <ProviderForm key={query.data.revision} settings={query.data}/>;
}
