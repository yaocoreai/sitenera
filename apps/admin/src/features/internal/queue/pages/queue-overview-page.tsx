import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";

import { queueApi, type JobDefinition } from "@admin/api/modules/queue";
import { AppDataView } from "@admin/common/data";
import { statusCountDataset, reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { QueueQueryError } from "../components/queue-query-error";
import { formatAge } from "@admin/common/utils/format-age";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const queueStats = [
  { key: "total", label: msg("Total") },
  { key: "recorded", label: msg("Recorded") },
  { key: "dispatching", label: msg("Dispatching") },
  { key: "dispatched", label: msg("Dispatched") },
  { key: "dispatch_failed", label: msg("Dispatch failed") },
  { key: "running", label: msg("Running") },
  { key: "completed", label: msg("Completed") },
  { key: "consume_failed", label: msg("Consume failed") },
  { key: "dead_letter", label: msg("Dead letter") },
  { key: "unknown_outcome", label: msg("Unknown outcome") },
  { key: "cancelled", label: msg("Cancelled") },
  { key: "expired", label: msg("Expired") },
] as const;

const consumerLabel = {
  running: msg("Running"),
  idle: msg("Idle"),
  stalled: "Stalled",
  disabled: "Disabled",
} as const;

type RegisteredJob = JobDefinition &
  Readonly<{
    maxDeliveryAttempts: number;
    deadLetter: boolean;
  }>;

export default function QueueOverviewPage({
  headerActions,
}: {
  headerActions: ReactNode;
}) {
  const [searchParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const query = useQuery({
    queryKey: ["internal", "queue", "overview"],
    queryFn: async () => {
      const [registry, executions, runtime] = await Promise.allSettled([
        queueApi.readRegistry(),
        queueApi.listJobs({ limit: 1 }),
        queueApi.readRuntime(),
      ]);
      if (
        registry.status === "rejected" &&
        executions.status === "rejected" &&
        runtime.status === "rejected"
      ) {
        throw registry.reason;
      }
      const problem = [registry, executions, runtime].find((item) => item.status === "rejected");
      return {
        registry: fulfilled(registry),
        stats: executions.status === "fulfilled" ? executions.value.stats : undefined,
        runtime: fulfilled(runtime),
        problem: problem?.status === "rejected" ? problem.reason : undefined,
      };
    },
  });
  const runtime = query.data?.runtime;
  const stats = query.data?.stats;
  useReportAgent({
    id: "queue-overview", title: "Queue executions", source: query.data,
    status: reportQueryStatus(query, Boolean(query.data && !stats && !runtime)),
    refreshing: query.isFetching,
    notes: [
      "Execution counts cover persisted queue records in the current Service, across all queues and jobs.",
      ...(runtime ? [`Consumer: ${runtime.consumer}. Observed at ${runtime.checkedAt}.${runtime.oldestReadyAt ? ` Oldest ready at ${runtime.oldestReadyAt}.` : ""}`] : ["Queue runtime status is unavailable."]),
    ],
    metrics: [
      { id: "executions", label: "Queue executions", unit: { kind: "count" } },
      { id: "ready", label: "Ready", unit: { kind: "count" } },
    ],
    summary: { executions: stats?.total ?? null, ready: runtime?.ready ?? null },
    datasets: [statusCountDataset("executions-by-status", "Queue executions by status", "executions", queueStats.slice(1), stats?.byStatus)],
  });
  const executionsTo = (status?: string) => {
    const updated = new URLSearchParams(searchParams);
    updated.set("view", "executions");
    updated.delete("queueKey");
    updated.delete("jobKey");
    if (status) updated.set("status", status);
    else updated.delete("status");
    return `?${updated.toString()}`;
  };
  const rows = useMemo<RegisteredJob[]>(() => {
    const queues = new Map(
      (query.data?.registry?.queues ?? []).map((queue) => [queue.key, queue]),
    );
    return (query.data?.registry?.jobs ?? []).map((job) => {
      const queue = queues.get(job.defaultQueueKey);
      return {
        ...job,
        maxDeliveryAttempts: queue?.transport.maxDeliveryAttempts ?? 0,
        deadLetter: queue?.transport.deadLetter ?? false,
      };
    });
  }, [query.data]);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  if (currentPage !== page) setPage(currentPage);
  const pageRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const columns = useMemo<AppTableColumnDef<RegisteredJob>[]>(
    () => [
      {
        accessorKey: "key",
        size: 460,
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Job")} />
        ),
        meta: { label: "Job", className: "break-all" },
        cell: ({ row }) => (
          <span className="block font-mono text-xs">{row.original.key}</span>
        ),
      },
      {
        accessorKey: "defaultQueueKey",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Default queue")} />
        ),
        meta: { label: "Default queue" },
      },
      {
        accessorKey: "delivery",
        header: msg("Delivery"),
        meta: { label: msg("Delivery") },
      },
      {
        accessorKey: "payloadVersion",
        header: msg("Payload version"),
        meta: { label: msg("Payload version") },
      },
      {
        accessorKey: "maxAttempts",
        header: msg("Business attempts"),
        meta: { label: msg("Business attempts") },
      },
      {
        accessorKey: "maxDeliveryAttempts",
        minSize: 240,
        header: msg("Default queue delivery attempts"),
        meta: { label: msg("Default queue delivery attempts") },
      },
      {
        accessorKey: "deadLetter",
        header: msg("Dead letter"),
        meta: { label: msg("Dead letter") },
        cell: ({ row }) =>
          t(row.original.deadLetter ? "Enabled" : "Disabled"),
      },
    ],
    [],
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("Queues")}
        description={t("Registered jobs and execution statistics from the active runtime.")}
      >
        {headerActions}
      </PageHeader>
      <QueueQueryError
        error={query.error ?? query.data?.problem}
        title={query.data ? t("Part of the Queue overview failed") : t("Queue overview unavailable")}
      />
      <div className="flex min-w-0 gap-3 overflow-x-auto">
        {[
          [msg("Consumer"), query.data?.runtime ? consumerLabel[query.data.runtime.consumer] : "—"],
          [msg("Ready"), query.data?.runtime?.ready ?? "—"],
          [msg("Oldest ready"), query.data?.runtime ? formatAge(query.data.runtime.oldestReadyAt) : "—"],
        ].map(([label, value]) => (
          <Card key={label} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
            <CardHeader className="px-4">
              <CardTitle className="text-xs font-medium text-muted-foreground">
                {t(String(label))}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2 px-4 text-xl font-semibold">
              {typeof value === "number" ? formatCompactCount(value) : label === "Consumer" && value !== "—" ? t(value) : value}
              {label === "Consumer" && query.data?.runtime?.consumer === "stalled" ? (
                <Badge variant="destructive">{t("Stalled")}</Badge>
              ) : null}
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="flex min-w-0 gap-3 overflow-x-auto">
        {queueStats.map(({ key, label }) => {
          const count = query.data?.stats
            ? key === "total"
              ? query.data.stats.total
              : (query.data.stats.byStatus[key] ?? 0)
            : "—";
          const failed =
            ["dispatch_failed", "consume_failed", "dead_letter", "unknown_outcome"].includes(key) &&
            typeof count === "number" &&
            count > 0;
          return (
            <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-0">
              <Link
                to={executionsTo(key === "total" ? undefined : key)}
                className="flex flex-col gap-1 rounded-xl py-3 outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <CardHeader className="px-4">
                  <CardTitle className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    {t(label)}
                    {failed ? <Badge variant="destructive">{t("Failed")}</Badge> : null}
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 text-xl font-semibold whitespace-nowrap">
                  {typeof count === "number" ? formatCompactCount(count) : count}
                </CardContent>
              </Link>
            </Card>
          );
        })}
      </div>
      {query.isLoading || query.data?.registry ? (
        <AppDataView<never, RegisteredJob>
          table={{
            data: pageRows,
            columns,
            getRowId: (job) => job.key,
            isLoading: query.isLoading,
            emptyMessage: msg("No Queue jobs are registered."),
          }}
          pagination={{
            total: rows.length,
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
      ) : null}
    </div>
  );
}

function fulfilled<T>(result: PromiseSettledResult<T>) {
  return result.status === "fulfilled" ? result.value : undefined;
}
