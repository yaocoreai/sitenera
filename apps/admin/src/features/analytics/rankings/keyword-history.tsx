import { RankingTrends } from "./trends";
import { reportQueryStatus } from "@admin/common/report";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { serpApi, type SerpSample } from "@admin/api/modules/analytics";
import { AppDataView } from "@admin/common/data";
import type { AppTableColumnDef } from "@admin/common/table";
import { intlLocale, msg, useT } from "@admin/common/i18n";
import { Button } from "@admin/common/ui/button";
import { NativeSelect } from "@admin/common/ui/native-select";
import { countryLabel, localeLabel } from "../lib/format";
import { providerName } from "./providers";
import { sortableHeader, useRankingSort } from "./sorting";

const statusLabels: Record<string,string> = { queued:msg("Queued"), running:msg("Running"), failed:msg("Failed"), cancelled:msg("Cancelled") };

export function KeywordHistory({ keyword }: { keyword: string }) {
  const t = useT();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedChannel, setChannel] = useState("");
  const sort = useRankingSort("day", setPage);
  const [order] = sort.sorting;
  const client = useQueryClient();
  const connection = useQuery({ queryKey:["serp-settings"], queryFn:serpApi.settings });
  const channels = connection.data?.channels ?? [];
  const channel = channels.find(c => c.channelId === selectedChannel);
  const history = useQuery({
    queryKey:["serp-samples", "history", keyword, selectedChannel, page, pageSize, order],
    queryFn:()=>serpApi.samples(page, pageSize, { exactKeyword:keyword, channelId:channel?.channelId, sortBy:order?.id, direction:order?.desc ? "desc" : "asc" }),
    refetchInterval:q=>q.state.data?.items.some(row=>row.status==="queued"||row.status==="running") ? 3000 : 60000,
  });
  const timing = history.data?.timings.find(item => item.channelId === channel?.channelId);
  const check = useMutation({mutationFn:()=>serpApi.check(channel!.engine,keyword,channel!.channelId), onSuccess:async()=>{
    setPage(1);
    await client.invalidateQueries({queryKey:["serp-samples"]});
  }});
  const columns: AppTableColumnDef<SerpSample>[] = [
    {accessorKey:"day",...sortableHeader(msg("Date"))},
    {accessorKey:"engine",...sortableHeader("Search engine"),cell:({row})=>row.original.engine==="google"?"Google":"Bing"},
    { accessorKey: "country", ...sortableHeader(msg("Country")), cell: ({ row }) => countryLabel(row.original.country) },
    { accessorKey: "language", ...sortableHeader(msg("Search language")), cell: ({ row }) => localeLabel(row.original.language) },
    {accessorKey:"provider",...sortableHeader(msg("API provider")),cell:({row})=>providerName(row.original.provider)},
    {accessorKey:"domain",...sortableHeader(msg("Target domain"))},
    {id:"rank",accessorFn:r=>r.position,...sortableHeader(msg("Organic position")),cell:({row:{original:r}})=>r.status==="complete"
      ? r.position ?? t("Not found in {count} results",{count:r.result_count??0}) : t(r.error || statusLabels[r.status] || r.status)},
    {accessorKey:"url",...sortableHeader(msg("Matched URL")),cell:({row})=>row.original.url ? <a className="block max-w-48 truncate underline" title={row.original.url} href={row.original.url} target="_blank" rel="noreferrer">{row.original.url}</a> : "—"},
  ];
  return <section className="grid min-w-0 gap-4">
    <div className="flex flex-wrap items-center gap-2"><div className="min-w-0 flex-1"><NativeSelect size="sm" aria-label={t("Channel")} value={channel?.channelId ?? ""}
        onChange={e=>{setChannel(e.target.value);setPage(1);check.reset();}}>
        <option value="">{t("All channels")}</option>
        {channels.map(c=><option key={c.channelId} value={c.channelId}>{c.engine === "bing" ? "Bing" : "Google"} · {providerName(c.provider)} · {c.domain} · {c.language} / {c.country}</option>)}
      </NativeSelect></div>
      <Button size="sm" disabled={!timing?.canCheck || check.isPending} onClick={()=>check.mutate()}>{t("Check ranking")}</Button></div>
    {timing?.canCheck && <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm tabular-nums [&_dt]:text-xs [&_dt]:text-muted-foreground">
      <div><dt>{t("Last successful check")}</dt><dd>{timing.lastSuccessAt ? new Date(timing.lastSuccessAt).toLocaleString(intlLocale()) : "—"}</dd></div>
      <div><dt>{t("Next scheduled check")}</dt><dd>{timing.nextScheduledAt ? new Date(timing.nextScheduledAt).toLocaleString(intlLocale()) : t("Manual only")}</dd></div>
    </dl>}
    {connection.data && !channels.some(c=>c.enabled) && <p>{t("Enable a channel under Settings → SERP Provider.")}</p>}
    {check.isSuccess && <p role="status">{t("Today's check is listed in the report.")}</p>}
    {(connection.error || check.error) && <p role="alert">{t((connection.error || check.error)!.message)}</p>}
    {history.data?.trendRange && <RankingTrends samples={history.data.trend} range={history.data.trendRange} keyword={keyword} channelId={channel?.channelId}
      refreshing={history.isFetching} status={reportQueryStatus(history)}/>}
    <AppDataView<never,SerpSample> table={{columns,...sort,data:history.data?.items ?? [],getRowId:r=>r.id,isLoading:history.isLoading,
      isError:history.isError,errorMessage:history.error?.message,emptyMessage:msg("No active checks yet.")}}
      pagination={{page,pageSize,total:history.data?.total ?? 0,totalPages:Math.max(1,history.data?.pageCount ?? 1),
        onPageChange:setPage,onPageSizeChange:size=>{setPageSize(size);setPage(1);}}}/>
  </section>;
}
