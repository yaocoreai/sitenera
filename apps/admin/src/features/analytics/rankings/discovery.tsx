import { KeywordActions } from "./keyword-actions";
import { PerformanceTrend } from "./trends";
import { countryAlpha3Options } from "@admin/common/utils/countries";
import { KeywordPagesSheet } from "./keyword-pages-sheet";
import { sortableHeader, useRankingSort } from "./sorting";
import { useWatchlist, useWatchlistSelection } from "./watchlist";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { bingPerformanceApi, searchPerformanceApi, type SearchPerformance } from "@admin/api/modules/analytics";
import { intlLocale, msg, t as translate, useT } from "@admin/common/i18n";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { AppTableColumnDef } from "@admin/common/table";
import { Button } from "@admin/common/ui/button";
import { formatCompactCount } from "@admin/common/utils/format";
import { useRankFilters, type RankFilters } from "./filters";
import { bingKey, queryKey } from "./connection-forms";

type Metric = SearchPerformance["daily"][number];
type Source = "Google" | "Bing";
type Row = { keyword: string; source: Source; metrics: Metric[]; clicks: number; impressions: number; position: number };
const rowId = (row: Row) => JSON.stringify([row.source, row.keyword]);
function sortValue(row: Row, field: string) {
  switch (field) {
    case "keyword": return row.keyword;
    case "source": return row.source;
    case "googleCountry": return row.source === "Google" ? 1 : null;
    case "clicks": return row.clicks;
    case "ctr": return row.impressions ? row.clicks / row.impressions : null;
    case "position": return row.impressions ? row.position / row.impressions : null;
    default: return row.impressions;
  }
}

function summarize(reports: [Source, Metric[]][]) {
  const grouped = new Map<string, Row>();
  for (const [source, metrics] of reports) {
    for (const metric of metrics) {
      const key = JSON.stringify([source, metric.keyword]);
      let row = grouped.get(key);
      if (!row) {
        row = { keyword: metric.keyword, source, metrics: [], clicks: 0, impressions: 0, position: 0 };
        grouped.set(key, row);
      }
      row.metrics.push(metric);
      row.clicks += metric.clicks;
      row.impressions += metric.impressions;
      row.position += metric.position * metric.impressions;
    }
  }
  return [...grouped.values()];
}

export function Discovery() {
  const t = useT();
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const columnOptions = { columnVisibility, columnOrder, onColumnVisibilityChange: setColumnVisibility, onColumnOrderChange: setColumnOrder };
  const client = useQueryClient();
  const google = useQuery({ queryKey, queryFn: searchPerformanceApi.read });
  const bing = useQuery({ queryKey: bingKey, queryFn: bingPerformanceApi.read });
  const watchlist = useWatchlist();
  const { tracked, save, keywords } = watchlist;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const sort = useRankingSort("impressions", setPage);
  const [order] = sort.sorting;
  const { filters, filterForm, filterCount } = useRankFilters("discover", setPage);
  const source = filters.engine === "google" ? "Google" : filters.engine === "bing" ? "Bing" : "";
  const country = source !== "Bing" ? google.data?.country.trim().toUpperCase() : "";
  const countryScope = country && (countryAlpha3Options().find(option => option.value === country)?.label ?? country);
  const filter = filters.keyword;
  const [selected, select] = useState<Pick<Row, "keyword" | "source">>();
  const sync = useMutation({ mutationFn: async () => {
    const jobs = [];
    if (source !== "Bing" && google.data?.configured) jobs.push(searchPerformanceApi.sync());
    if (source !== "Google" && bing.data?.configured) jobs.push(bingPerformanceApi.sync());
    const results = await Promise.allSettled(jobs);
    const failed = results.find(result => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }, onSettled: () => client.invalidateQueries({ queryKey }) });
  const merged = useMemo(() => {
    const reports: [Source, Metric[]][] = [];
    if (source !== "Bing") reports.push(["Google", google.data?.daily ?? []]);
    if (source !== "Google") reports.push(["Bing", bing.data?.weekly ?? []]);
    const rows = summarize(reports);
    const followed = new Set(tracked.data?.keywords ?? []);
    return rows.filter(row => row.keyword.toLowerCase().includes(filter.toLowerCase())
      && (filters.follow === "all" || (tracked.data && followed.has(row.keyword) === (filters.follow === "followed"))))
      .sort((a, b) => {
        const left = sortValue(a, order?.id ?? "impressions");
        const right = sortValue(b, order?.id ?? "impressions");
        if (left === null && right !== null) return 1;
        if (right === null && left !== null) return -1;
        const compare = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
        return (order?.desc ? -compare : compare) || a.keyword.localeCompare(b.keyword) || a.source.localeCompare(b.source);
      });
  }, [google.data, bing.data, tracked.data, source, filter, filters.follow, order]);
  const last = Math.max(1, Math.ceil(merged.length / pageSize));
  const current = Math.min(page, last);
  const details = merged.find(row => selected?.keyword === row.keyword && selected.source === row.source);
  const rows = merged.slice((current-1)*pageSize, current*pageSize);
  const { tableSelection, selection, unfollow } = useWatchlistSelection(rows, rowId, watchlist);
  const columns: AppTableColumnDef<Row>[] = [
    { accessorKey: "keyword", ...sortableHeader(msg("Keyword")), cell: ({row}) => <Button className="h-auto p-0" variant="link" onClick={() => select({ keyword: row.original.keyword, source: row.original.source })}>{row.original.keyword}</Button> },
    { id: "source", accessorFn: row => sortValue(row, "source"), ...sortableHeader("Search engine") },
    ...(countryScope ? [{
      id: "googleCountry", ...sortableHeader(msg("Google country scope")),
      accessorFn: (row: Row) => row.source === "Google" ? countryScope : "—",
    }] : []),
    { accessorKey: "impressions", ...sortableHeader(msg("Impressions")), cell: ({ row }) => formatCompactCount(row.original.impressions) },
    { accessorKey: "clicks", ...sortableHeader(msg("Clicks")), cell: ({ row }) => formatCompactCount(row.original.clicks) },
    { id: "ctr", accessorFn: row => sortValue(row, "ctr"), ...sortableHeader("CTR"), cell: ({row}) => row.original.impressions ? (100*row.original.clicks/row.original.impressions).toFixed(1)+"%" : "—" },
    { id: "position", accessorFn: row => sortValue(row, "position"), ...sortableHeader("Average position"), cell: ({row}) => row.original.impressions ? (row.original.position/row.original.impressions).toFixed(1) : "—" },
    { id: "actions", header: t("Actions"), size: 80, meta: { className: "px-1" }, cell: ({row}) => {
      const keyword = row.original.keyword;
      const followed = keywords.includes(keyword);
      return <KeywordActions onDetails={() => select({ keyword, source: row.original.source })} followed={followed} disabled={!tracked.data || save.isPending || (!followed && keywords.length >= 100)}
        onToggle={() => followed ? unfollow(keyword) : save.mutate([...keywords, keyword])}/>;
    } },
  ];
  const error = (tracked.error || google.error || bing.error || save.error || sync.error)?.message;
  const googleError = source !== "Bing" ? google.data?.error : null;
  const bingError = source !== "Google" ? bing.data?.error : null;
  useEffect(() => {
    for (const message of new Set([error, googleError, bingError])) {
      if (message) toast.error(translate(message), { id: `keyword-discovery:${message}` });
    }
  }, [error, googleError, bingError]);
  const reports = [
    { name: "Google", data: google.data, frequency: msg("Daily") },
    { name: "Bing", data: bing.data, frequency: msg("Weekly") },
  ].filter(({ name, data }) => data?.configured && (!source || source === name));
  return <div className="grid gap-4">
    <AppDataView<RankFilters, Row> initialFilterVisible filterForm={filterForm} toolbar={{className: "max-md:[&>div:first-child]:order-last max-md:[&>div:first-child]:ml-auto", showFilterToggle: true, filterCount, selection,
      right: <AppDataViewOptions columns={columns} {...columnOptions}/>,
      left: <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="button" variant="outline" size="sm" disabled={sync.isPending || reports.length === 0} onClick={() => sync.mutate()}>
          {t(sync.isPending ? msg("Syncing...") : msg("Sync now"))}
        </Button>
        {reports.length > 0 && <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {reports.map(({ name, data, frequency }) => {
            if (!data) return null;
            const syncedAt = data.syncedAt ? new Date(data.syncedAt) : null;
            const details = [name, `${data.from} – ${data.to}`, t(frequency)];
            if (syncedAt) details.push(`${t("Last synced")} ${syncedAt.toLocaleString(intlLocale())}`);
            return <p key={name} className="whitespace-nowrap" title={details.join(" · ")}>
              {name}{syncedAt && ` · ${syncedAt.toLocaleString(intlLocale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`}
            </p>;
          })}
        </div>}
      </div>}}
      table={{columns,...sort,...columnOptions,...tableSelection,data:rows,getRowId:rowId,isLoading:google.isLoading||bing.isLoading||(filters.follow !== "all" && tracked.isLoading),
        emptyMessage:filterCount ? msg("No matching keywords.") : msg("Connect Google or Bing and sync to discover keywords.")}}
      pagination={{pageSize,onPageSizeChange:size=>{setPageSize(size);setPage(1);},page:current,total:merged.length,totalPages:last,onPageChange:setPage}} />
    {selected && <KeywordPagesSheet key={`${selected.source}:${selected.keyword}`} keyword={selected.keyword} close={() => select(undefined)}>
      {details && <DiscoveryReport {...details} />}
    </KeywordPagesSheet>}
  </div>;
}

function DiscoveryReport({ keyword, source, metrics }: Pick<Row, "keyword" | "source" | "metrics">) {
  return <section className="grid min-w-0 gap-4">
    <PerformanceTrend rows={metrics} keyword={keyword} engine={source} />
    <AppDataView<never,Metric> table={{data:metrics,columns:[
      { accessorKey: "day", ...sortableHeader(msg("Date")) },
      { accessorKey: "clicks", ...sortableHeader(msg("Clicks")), cell: ({ row }) => formatCompactCount(row.original.clicks) },
      { accessorKey: "impressions", ...sortableHeader(msg("Impressions")), cell: ({ row }) => formatCompactCount(row.original.impressions) },
      { accessorKey: "position", ...sortableHeader("Average position") },
    ],emptyMessage:"No data"}}/>
  </section>;
}
