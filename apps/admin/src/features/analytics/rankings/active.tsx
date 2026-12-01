import { KeywordPlanDialog } from "./keyword-plan-dialog";
import { KeywordActions } from "./keyword-actions";
import { KeywordHistory } from "./keyword-history";
import { KeywordPagesSheet } from "./keyword-pages-sheet";
import { sortableHeader, useRankingSort } from "./sorting";
import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { countryLabel, localeLabel } from "../lib/format";
import { frequencyLabels, providerName } from "./providers";
import { serpApi, type KeywordMonitoring } from "@admin/api/modules/analytics";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { AppTableColumnDef } from "@admin/common/table";
import { intlLocale, msg, useT } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";
import { Textarea } from "@admin/common/ui/textarea";
import { PageDialog } from "@admin/common/shell/page-dialog";
import { Button } from "@admin/common/ui/button";
import { useRankFilters, type RankFilters } from "./filters";
import { useWatchlist, useWatchlistSelection } from "./watchlist";

function monitoringFields(t: ReturnType<typeof useT>, monitor?: KeywordMonitoring) {
  const channels = monitor?.channels ?? [];
  const frequencies = channels.map(c => t(frequencyLabels[c.frequency]));
  const frequency = monitor?.frequency ? [t(frequencyLabels[monitor.frequency])] : frequencies;
  const ranks = channels.flatMap(c => c.position === null ? [] : [c.position]);
  return {
    frequency: monitor?.enabled === false ? [t("Paused"), ...frequency.slice(0, 1)] :
      new Set(frequency).size === 1 ? frequency.slice(0, 1) : frequency,
    engine: channels.map(c => c.engine === "google" ? "Google" : "Bing"),
    country: channels.map(c => countryLabel(c.country)),
    language: channels.map(c => localeLabel(c.language)),
    provider: channels.map(c => providerName(c.provider)),
    domain: channels.map(c => c.domain),
    position: channels.map(c => c.position?.toString() ?? "—"),
    bestRank: ranks.length ? Math.min(...ranks) : null,
  };
}

type TrackedRow = ReturnType<typeof monitoringFields> & { keyword: string; checks: number | null; lastSuccessAt: string | null };
const detailFields = {
  frequency: msg("Query frequency"), engine: msg("Search engine"), country: msg("Country"), language: msg("Search language"),
  position: msg("Latest organic position"), provider: msg("API provider"), domain: msg("Target domain"),
} as const;
type DetailField = keyof typeof detailFields;

function detailColumn(field: DetailField): AppTableColumnDef<TrackedRow> {
  return { accessorKey: field, ...sortableHeader(detailFields[field]), cell: ({ row }) => {
    const values = row.original[field];
    return values.length ? <div className="grid gap-1 whitespace-nowrap tabular-nums">
      {values.map((value, index) => <span key={index}>{value}</span>)}
    </div> : "—";
  } };
}

const rowId = (row: TrackedRow) => row.keyword;

export function ActiveMonitoring({ summary }: { summary: UseQueryResult<Awaited<ReturnType<typeof serpApi.summary>>> }) {
  const t = useT();
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(() =>
    Object.fromEntries(Object.keys(detailFields).map(field => [field, false])),
  );
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const columnOptions = { columnVisibility, columnOrder, onColumnVisibilityChange: setColumnVisibility, onColumnOrderChange: setColumnOrder };
  const [adding, setAdding] = useState(false);
  const [term, setTerm] = useState("");
  const [page,setPage] = useState(1);
  const [pageSize,setPageSize] = useState(20);
  const sort = useRankingSort(null, setPage);
  const [order] = sort.sorting;
  const { filters, filterForm, filterCount } = useRankFilters("active", setPage);
  const [detail, setDetail] = useState<string>();
  const [configuring, setConfiguring] = useState<string[]>();
  const watchlist = useWatchlist();
  const { tracked: terms, keywords, save } = watchlist;
  const stats = new Map(summary.data?.stats.map(item => [item.keyword, item]));
  const monitoring = new Map(summary.data?.monitoring.map(item => [item.keyword, item]));
  const matching: TrackedRow[] = [...keywords].reverse().filter(word => word.toLowerCase().includes(filters.keyword.toLowerCase())).map(keyword => {
    const stat = stats.get(keyword);
    return {...monitoringFields(t, monitoring.get(keyword)), keyword, checks: stat?.checks ?? (summary.data ? 0 : null), lastSuccessAt:stat?.lastSuccessAt ?? null};
  });
  if (order) matching.sort((a,b) => {
    const field = order.id;
    let cmp = a.keyword.localeCompare(b.keyword);
    if (field === "position") {
      if (a.bestRank === null || b.bestRank === null) {
        return Number(a.bestRank === null) - Number(b.bestRank === null) || a.keyword.localeCompare(b.keyword);
      }
      cmp = a.bestRank - b.bestRank;
    } else if (field in detailFields) {
      const key = field as DetailField;
      cmp = a[key].join(" · ").localeCompare(b[key].join(" · "), undefined, { numeric: true });
    } else if (field === "checks") cmp = (a.checks ?? 0) - (b.checks ?? 0);
    else if (field === "lastSuccessAt") cmp = (a.lastSuccessAt ?? "").localeCompare(b.lastSuccessAt ?? "");
    return (order.desc ? -cmp : cmp) || a.keyword.localeCompare(b.keyword);
  });
  const totalPages = Math.max(1,Math.ceil(matching.length/pageSize));
  const current = Math.min(page,totalPages);
  const rows = matching.slice((current-1)*pageSize,current*pageSize);
  const { selection, tableSelection, unfollow } = useWatchlistSelection(rows, rowId, watchlist, setConfiguring);
  const newTerms = [...new Set(term.split(/\r?\n/).map(word => word.trim()).filter(word => word && !keywords.includes(word)))];
  const canAdd = newTerms.length > 0 && newTerms.every(word => word.length <= 100) && keywords.length + newTerms.length <= 100;
  const columns: AppTableColumnDef<TrackedRow>[] = [
    { accessorKey:"keyword", ...sortableHeader("Keyword") },
    ...(Object.keys(detailFields) as DetailField[]).map(detailColumn),
    { accessorKey:"checks", ...sortableHeader(msg("Ranking checks")), cell: ({ row }) => row.original.checks == null ? "—" : formatCompactCount(row.original.checks) },
    { accessorKey:"lastSuccessAt", ...sortableHeader("Last successful check"), cell:({row})=>row.original.lastSuccessAt ? new Date(row.original.lastSuccessAt).toLocaleString(intlLocale()) : "—" },
    { id:"actions", header:t("Actions"), size:112, meta:{className:"px-1"}, cell:({row})=>
      <KeywordActions followed disabled={save.isPending} onDetails={() => setDetail(row.original.keyword)} onConfigure={() => setConfiguring([row.original.keyword])}
        onToggle={() => unfollow(row.original.keyword)}/> },
  ];
  const error = terms.error || save.error || summary.error;
  return <div className="grid gap-3">
    <AppDataView<RankFilters,TrackedRow> initialFilterVisible filterForm={filterForm} toolbar={{className: "max-md:[&>div:first-child]:order-last max-md:[&>div:first-child]:ml-auto", showFilterToggle: true, filterCount, selection,
      right: <AppDataViewOptions columns={columns} {...columnOptions}/>, left:<div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={!terms.data || save.isPending || keywords.length >= 100}
        onClick={() => { save.reset(); setTerm(""); setAdding(true); }}>{t("Add keyword")}</Button>
      </div>}}
      table={{columns,...sort,...columnOptions,...tableSelection,data:rows,getRowId:rowId,isLoading:terms.isLoading,
        emptyMessage:filters.keyword ? msg("No matching keywords.") : msg("No monitored keywords")}}
      pagination={{pageSize,onPageSizeChange:size=>{setPageSize(size);setPage(1);},page:current,total:matching.length,totalPages,onPageChange:setPage}}/>
    <PageDialog open={adding} onOpenChange={open => { if (!save.isPending) setAdding(open); }} title="Add keyword"
      agentClose={{ blocked: () => save.isPending ? "form_busy" : term.trim() ? "unsaved_form_draft" : undefined }}
      description={msg("Enter one keyword per line, up to 100 characters each. You can monitor up to 100 keywords.")}
      footer={<>
        <Button variant="outline" disabled={save.isPending} onClick={() => setAdding(false)}>{t("Cancel")}</Button>
        <Button disabled={!canAdd || save.isPending} onClick={() => save.mutate([...keywords, ...newTerms], { onSuccess: () => { setPage(1); setAdding(false); } })}>{t("Add keyword")}</Button>
      </>}>
      <Textarea aria-label={t("Keyword")} rows={6} value={term} onChange={event => setTerm(event.target.value)} />
      {save.error && <p role="alert">{t(save.error.message)}</p>}
    </PageDialog>
    {configuring && terms.data && <KeywordPlanDialog keywords={configuring} tracked={terms.data} close={() => setConfiguring(undefined)}/>}
    {detail && <KeywordPagesSheet key={detail} keyword={detail} close={() => setDetail(undefined)}
      report={msg("Ranking history")}>
      <KeywordHistory keyword={detail}/>
    </KeywordPagesSheet>}
    {error && <p role="alert">{t(error.message)}</p>}
  </div>;
}
