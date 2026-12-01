import { useMemo, useState } from "react";
import { Button } from "@admin/common/ui/button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { toast } from "sonner";

import { translationApi, type TranslationGroupProgress, type TranslationProgress, type TranslationProgressCounts } from "@admin/api/modules/translation";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView } from "@admin/common/data";
import { categoryCountDataset, reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { t, msg, formatNumber } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";
import { TRANSLATION_STATISTICS_MENU_NODE_KEY } from "../lib/translation";

const progressStats = [
  { key: "translated", label: msg("Translated") },
  { key: "expired", label: msg("Expired") },
  { key: "untranslated", label: msg("Untranslated") },
] as const;

type TranslationFailure = NonNullable<TranslationProgress["failures"]>[number];

const failureColumns: AppTableColumnDef<TranslationFailure>[] = [
  {
    accessorKey: "reason",
    header: msg("Reason"),
    meta: { label: msg("Reason"), className: "[overflow-wrap:anywhere]" },
    cell: ({ row }) => row.original.reason || t("Unknown error"),
  },
  {
    accessorKey: "locale",
    header: "Locale",
    meta: { label: "Locale", fitContent: true, className: "font-mono text-xs text-muted-foreground" },
  },
  {
    accessorKey: "total",
    cell: ({ row }) => formatCompactCount(row.original.total),
    header: msg("Count"),
    meta: { label: msg("Count"), fitContent: true, headerClassName: "text-right", className: "text-right tabular-nums" },
  },
];

function sourcesTo(groupKey?: string, status?: string) {
  const updated = new URLSearchParams();
  if (groupKey) updated.set("groupKey", groupKey);
  if (status) updated.set("status", status);
  const query = updated.toString();
  return query ? `/internal/translation/sources?${query}` : "/internal/translation/sources";
}

export default function TranslationOverviewPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const query = useQuery({
    queryKey: ["internal", "translation", "progress"],
    queryFn: () => translationApi.progress(),
    refetchInterval: (q) => {
      const counts = q.state.data?.declared;
      const stopped = q.state.data?.failures?.reduce((sum, failure) => sum + failure.total, 0) ?? 0;
      return counts && counts.expired + counts.untranslated > stopped ? 10000 : false;
    },
  });
  const retry = useMutation({
    mutationFn: translationApi.retryPending,
    onSuccess: async ({ dispatched, skipped, failed }) => {
      const message = t("Dispatched this time: {dispatched} · Skipped: {skipped} · Failed: {failed}", {
        dispatched: formatNumber(dispatched),
        skipped: formatNumber(skipped),
        failed: formatNumber(failed),
      });
      if (failed > 0) toast.warning(message);
      else toast.success(message);
      await query.refetch();
    },
    onError: (error) => toast.error(error.message),
  });
  const groups = query.data?.groups ?? [];
  const totalPages = Math.max(1, Math.ceil(groups.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  if (currentPage !== page) setPage(currentPage);
  const pageRows = groups.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const columns = useMemo<AppTableColumnDef<TranslationGroupProgress>[]>(() => [
    {
      accessorKey: "groupKey",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Group")} />,
      meta: { label: "Group" },
      cell: ({ row }) => (
        <Link className="font-mono text-xs underline-offset-4 hover:underline" to={sourcesTo(row.original.groupKey)}>
          {row.original.groupKey}
        </Link>
      ),
    },
    {
      accessorKey: "sources",
      header: "Sources",
      meta: { label: "Sources" },
      cell: ({ row }) => (
        <CountLink to={sourcesTo(row.original.groupKey)}>{row.original.sources}</CountLink>
      ),
    },
    {
      id: "progress",
      header: msg("Translated / targets"),
      meta: { label: msg("Translated / targets") },
      cell: ({ row }) => (
        <CountLink to={sourcesTo(row.original.groupKey)}>
          {`${formatNumber(row.original.translated)}/${formatNumber(row.original.targets)}`}
        </CountLink>
      ),
    },
    ...progressStats.map(({ key, label }) => ({
      accessorKey: key,
      header: label,
      meta: { label },
      cell: ({ row }: { row: { original: TranslationGroupProgress } }) => (
        <CountLink to={sourcesTo(row.original.groupKey, key)}>{row.original[key]}</CountLink>
      ),
    })),
  ], []);
  const declared = query.data?.declared;
  const translationMetrics = [
    { key: "sources", label: "Sources" },
    { key: "targets", label: "Targets" },
    ...progressStats,
  ];
  const failures = query.data?.failures;
  const failedByLocale = new Map<string, number>();
  for (const { locale, total } of failures ?? []) failedByLocale.set(locale, (failedByLocale.get(locale) ?? 0) + total);
  useReportAgent({
    id: "translation-progress", title: "Translation progress", source: query.data,
    status: reportQueryStatus({ ...query, data: declared }),
    refreshing: query.isFetching,
    notes: ["These counts cover declared groups in the current Service. Target locales come from each group's owning site. Undeclared sources are counted separately."],
    metrics: [...translationMetrics, { key: "undeclaredSources", label: "Undeclared sources" }, { key: "failures", label: "Failed translation work" }]
      .map(({ key, label }) => ({ id: key, label, unit: { kind: "count" } })),
    summary: query.data ? { ...declared, undeclaredSources: query.data.undeclaredSources,
      failures: failures?.reduce((sum, { total }) => sum + total, 0) ?? null } : {},
    datasets: [{
      id: "progress-by-group", title: "Translation progress by group", dimension: { kind: "category", label: "Group" },
      metricIds: translationMetrics.map(({ key }) => key),
      rows: groups.map(({ groupKey, ...values }) => ({ key: groupKey, values })),
    }, {
      ...categoryCountDataset("failures-by-locale", "Failed translation work by locale", "failures",
        [...failedByLocale].map(([key, count]) => ({ key, count }))),
      ...(!failures ? { unavailable: "Failure counts were not loaded." } : {}),
    }],
  });
  return (
    <AccessPageGuard nodeKey={TRANSLATION_STATISTICS_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        <PageHeader
          title={t("Statistics")}
          description={t("Declared group progress. Locales come from the owning site.")}
        >
          <Button onClick={() => retry.mutate()} disabled={retry.isPending || !declared}>
            {t("Resume pending translations")}
          </Button>
        </PageHeader>
        <div className="flex min-w-0 gap-3 overflow-x-auto">
          <ProgressCard label={t("Sources")} value={declared?.sources} to={sourcesTo()} />
          <ProgressCard label={t("Targets")} value={declared?.targets} to={sourcesTo()} />
          {progressStats.map(({ key, label }) => (
            <ProgressCard key={key} label={t(label)} value={declared?.[key]} to={sourcesTo(undefined, key)} />
          ))}
          <ProgressCard label={t("Undeclared sources")} value={query.data?.undeclaredSources} />
        </div>
        {!!query.data?.failures?.length && (
          <AppDataView<never, TranslationFailure>
            table={{
              data: query.data.failures,
              columns: failureColumns,
              getRowId: ({ locale, reason }) => JSON.stringify([locale, reason]),
            }}
          />
        )}
        <AppDataView<never, TranslationGroupProgress>
          table={{
            data: pageRows,
            columns,
            getRowId: (row) => row.groupKey,
            isLoading: query.isLoading,
            isError: query.isError && query.data === undefined,
            errorMessage: query.error instanceof Error ? query.error.message : msg("Failed to load translation progress."),
            emptyMessage: msg("No declared translation groups"),
          }}
          pagination={{
            total: groups.length,
            page: currentPage,
            totalPages,
            pageSize,
            pageSizeOptions: [10, 20, 50, 100],
            onPageChange: setPage,
            onPageSizeChange: (next) => {
              setPageSize(next);
              setPage(1);
            },
          }}
        />
      </div>
    </AccessPageGuard>
  );
}

function CountLink({ to, children }: { to: string; children: number | string }) {
  return (
    <Link className="underline-offset-4 hover:underline" to={to}>
      {typeof children === "number" ? formatCompactCount(children) : children}
    </Link>
  );
}

function ProgressCard({
  label,
  value,
  to,
}: {
  label: string;
  value: TranslationProgressCounts[keyof TranslationProgressCounts] | number | undefined;
  to?: string;
}) {
  const content = (
    <>
      <CardHeader className="px-4">
        <CardTitle className="text-xs font-medium text-muted-foreground">{label}</CardTitle>
      </CardHeader>
      <CardContent className="px-4 text-xl font-semibold">{value == null ? "—" : formatCompactCount(value)}</CardContent>
    </>
  );
  return (
    <Card className="min-w-40 flex-1 shrink-0 gap-1 py-0">
      {to ? (
        <Link to={to} className="flex flex-col gap-1 rounded-xl py-3 outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50">
          {content}
        </Link>
      ) : (
        <div className="flex flex-col gap-1 py-3">{content}</div>
      )}
    </Card>
  );
}
