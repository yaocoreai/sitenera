import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { serpApi, trackedKeywordsApi, type TrackedKeywords, type TrackingFrequency } from "@admin/api/modules/analytics";
import { AppForm } from "@admin/common/form/form";
import { booleanSelectOptions } from "@admin/common/form/select/option-value";
import { msg, useT } from "@admin/common/i18n";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { keywordsKey, queryKey, settingsActions } from "./connection-forms";
import { frequencyLabels, providerName } from "./providers";

type Values = { enabled: boolean; frequency: TrackingFrequency; channelIds: string[] };

export function KeywordPlanDialog({ keywords, tracked, close }: { keywords: string[]; tracked: TrackedKeywords; close: () => void }) {
  const t = useT();
  const client = useQueryClient();
  const settings = useQuery({ queryKey: ["serp-settings"], queryFn: serpApi.settings });
  const save = useMutation({
    mutationFn: (values: Values) => trackedKeywordsApi.savePlans({ ...values, keywords, revision: tracked.revision }),
    onSuccess: data => {
      client.setQueryData(keywordsKey, data);
      void client.invalidateQueries({ queryKey });
      void client.invalidateQueries({ queryKey: ["serp-samples"] });
      close();
    },
    onError: () => { void client.invalidateQueries({ queryKey: keywordsKey }); },
  });
  const channels = settings.data?.channels.filter(channel => channel.enabled) ?? [];
  const available = channels.map(channel => channel.channelId);
  const single = keywords.length === 1;
  const previous = single ? tracked.plans.find(plan => plan.keyword === keywords[0]) : undefined;
  return <PageDialog open onOpenChange={open => { if (!open && !save.isPending) close(); }}
    title={single ? msg("Keyword monitoring settings") : msg("Configure selected keywords")}
    description={single ? keywords[0] : t("Apply these settings to {count} selected keywords.", { count: keywords.length })}>
    {single && !previous && tracked.inheritedFrequency === null && <p className="text-sm text-muted-foreground">{t("Saving replaces the existing channel schedules with one keyword frequency.")}</p>}
    {settings.error && <p role="alert">{t(settings.error.message)}</p>}
    {settings.isLoading && <p>{t("Loading...")}</p>}
    {settings.data && <AppForm<Values> key={tracked.revision + "/" + settings.data.revision}
      defaultValues={{ enabled: previous?.enabled ?? true, frequency: previous?.frequency ?? (single ? tracked.inheritedFrequency : "daily") ?? "daily",
        channelIds: previous?.channelIds?.filter(id => available.includes(id)) ?? (single ? available : []) }}
      fields={[
        { name: "enabled", label: msg("Enable active monitoring"), type: "select", options: [...booleanSelectOptions],
          props: { valueType: "boolean", clearable: false } },
        { name: "channelIds", label: msg("Channels"), type: "select", props: { multiple: true },
          options: channels.map(channel => ({ value: channel.channelId, label: [
            channel.engine === "google" ? "Google" : "Bing", providerName(channel.provider), channel.domain, channel.country, channel.language,
          ].join(" · ") })) },
        { name: "frequency", label: msg("Query frequency"), type: "select", props: { clearable: false },
          options: Object.entries(frequencyLabels).map(([value, label]) => ({ value, label })) },
      ]} layout={{ columns: 1, maxWidth: "full" }} actions={settingsActions} disabled={save.isPending}
      onValidate={({ values }) => values.enabled && !values.channelIds.length ? { path: "channelIds", message: msg("Select an available channel.") } : undefined}
      onSubmit={async values => { await save.mutateAsync(values); }}/>
    }
  </PageDialog>;
}
