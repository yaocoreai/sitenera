import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";

import { scheduleApi, type ScheduleClock, type ScheduleDescriptor } from "@admin/api/modules/schedule";
import { AppDataView } from "@admin/common/data";
import { statusCountDataset, reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Switch } from "@admin/common/ui/switch";
import { Button } from "@admin/common/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { useConfirm } from "@admin/common/ui/confirm-provider";
import { ScheduleQueryError } from "../components/schedule-query-error";
import { formatAge } from "@admin/common/utils/format-age";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const runStats = [
  { key: "total", label: msg("Total") },
  { key: "running", label: msg("Running") },
  { key: "completed", label: msg("Completed") },
  { key: "failed", label: "Failed" },
  { key: "consume_failed", label: msg("Consume failed") },
  { key: "unknown_outcome", label: msg("Unknown outcome") },
] as const;

const consumerLabel = {
  running: msg("Running"),
  idle: msg("Idle"),
  stalled: "Stalled",
  disabled: "Disabled",
} as const;

function formatInterval(seconds: number | null) {
  if (!seconds) return "—";
  if (seconds % 86_400 === 0) return t("{days}d", { days: seconds / 86_400 });
  if (seconds % 3_600 === 0) return t("{hours}h", { hours: seconds / 3_600 });
  if (seconds % 60 === 0) return t("{minutes}m", { minutes: seconds / 60 });
  return t("{seconds}s", { seconds });
}

type ScheduleRow = Readonly<{
  key: string;
  registered: boolean;
  revision: number | null;
  cron: string | null;
  replaySafety: string | null;
  enabled: boolean | null;
  intervalSeconds: number | null;
  nextRunAt: string | null;
  lastScheduledAt: string | null;
}>;

export default function ScheduleOverviewPage({
  headerActions,
}: {
  headerActions: ReactNode;
}) {
  const [searchParams] = useSearchParams();
  const confirm = useConfirm();
  const client = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const query = useQuery({
    queryKey: ["internal", "schedule", "overview"],
    queryFn: async () => {
      const [registry, runtime] = await Promise.allSettled([
        scheduleApi.readRegistry(),
        scheduleApi.readRuntime(),
      ]);
      if (registry.status === "rejected" && runtime.status === "rejected") {
        throw registry.reason;
      }
      const problem = [registry, runtime].find((item) => item.status === "rejected");
      return {
        registry: fulfilled(registry),
        runtime: fulfilled(runtime),
        problem: problem?.status === "rejected" ? problem.reason : undefined,
      };
    },
  });
  const runtime = query.data?.runtime;
  useReportAgent({
    id: "schedule-overview", title: "Schedule runs", source: query.data,
    status: reportQueryStatus(query, Boolean(query.data && !runtime)),
    refreshing: query.isFetching,
    notes: [
      "Run counts are persisted execution records. Enabled, disabled, and overdue counts describe the current clocks.",
      ...(runtime ? [`Consumer: ${runtime.consumer}. Observed at ${runtime.checkedAt}.${runtime.oldestOverdueAt ? ` Oldest overdue at ${runtime.oldestOverdueAt}.` : ""}`] : []),
    ],
    metrics: [
      { id: "runs", label: "Schedule runs", unit: { kind: "count" } },
      { id: "enabled", label: "Enabled", unit: { kind: "count" } },
      { id: "disabled", label: "Disabled", unit: { kind: "count" } },
      { id: "overdue", label: "Overdue", unit: { kind: "count" } },
      { id: "leased", label: "Leased", unit: { kind: "count" } },
    ],
    summary: { runs: runtime?.stats.total ?? null, enabled: runtime?.enabled ?? null, disabled: runtime?.disabled ?? null, overdue: runtime?.overdue ?? null, leased: runtime?.running ?? null },
    datasets: [statusCountDataset("runs-by-status", "Schedule runs by status", "runs", runStats.slice(1), runtime?.stats.byStatus)],
  });
  const toggle = useMutation({
    mutationFn: scheduleApi.setEnabled,
    onError: (error) => toast.error(t(error.message)),
    onSettled: () => client.invalidateQueries({ queryKey: ["internal", "schedule"] }),
  });
  const trigger = useMutation({
    mutationFn: (scheduleKey: string) => scheduleApi.trigger({ scheduleKey }),
    onSuccess: async (result) => {
      if (result.accepted) toast.success(t("Schedule run started"));
      else toast.error(t("Schedule run was not accepted{detail}", { detail: result.status ? ` (${result.status})` : "" }));
      await client.invalidateQueries({ queryKey: ["internal", "schedule"] });
    },
    onError: async (error) => {
      toast.error(error instanceof Error ? t(error.message) : t("Schedule run failed"));
      await client.invalidateQueries({ queryKey: ["internal", "schedule"] });
    },
  });
  const runsTo = useCallback((status?: string, scheduleKey?: string) => {
    const updated = new URLSearchParams(searchParams);
    updated.set("view", "runs");
    if (scheduleKey) updated.set("scheduleKey", scheduleKey);
    else updated.delete("scheduleKey");
    if (status) updated.set("status", status);
    else updated.delete("status");
    return `?${updated.toString()}`;
  }, [searchParams]);
  const rows = useMemo<ScheduleRow[]>(() => {
    const schedules = new Map(
      (query.data?.registry?.schedules ?? []).map((schedule) => [schedule.key, schedule]),
    );
    const clocks = new Map(
      (query.data?.runtime?.clocks ?? []).map((clock) => [clock.scheduleKey, clock]),
    );
    return [...new Set([...schedules.keys(), ...clocks.keys()])]
      .map((key) => toRow(key, schedules.get(key), clocks.get(key)))
      .sort((left, right) => {
        const rankDelta = clockRank(left) - clockRank(right);
        if (rankDelta !== 0) return rankDelta;
        if (left.nextRunAt && right.nextRunAt && left.nextRunAt !== right.nextRunAt) {
          return left.nextRunAt < right.nextRunAt ? -1 : 1;
        }
        if (left.nextRunAt && !right.nextRunAt) return -1;
        if (!left.nextRunAt && right.nextRunAt) return 1;
        return left.key.localeCompare(right.key);
      });
  }, [query.data]);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  if (currentPage !== page) setPage(currentPage);
  const pageRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const columns = useMemo<AppTableColumnDef<ScheduleRow>[]>(
    () => [
      {
        accessorKey: "key",
        size: 420,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Schedule")} />,
        meta: { label: "Schedule", className: "break-all" },
        cell: ({ row }) => <span className="block font-mono text-xs">{row.original.key}</span>,
      },
      {
        accessorKey: "cron",
        header: msg("Cron"),
        meta: { label: msg("Cron") },
        cell: ({ row }) => row.original.cron ?? "—",
      },
      {
        accessorKey: "enabled",
        header: msg("Clock"),
        meta: { label: msg("Clock") },
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            {row.original.registered && row.original.enabled !== null && (
              <Switch size="sm" aria-label={row.original.key} checked={row.original.enabled}
                disabled={toggle.isPending}
                onCheckedChange={(enabled) => toggle.mutate({ scheduleKey: row.original.key, enabled })} />
            )}
            {t(
              row.original.enabled === null
                ? msg("Not projected")
                : row.original.enabled
                  ? "Enabled"
                  : "Disabled",
            )}
          </div>
        ),
      },
      {
        accessorKey: "intervalSeconds",
        header: msg("Interval"),
        meta: { label: msg("Interval") },
        cell: ({ row }) => formatInterval(row.original.intervalSeconds),
      },
      {
        accessorKey: "nextRunAt",
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Next run")} />,
        meta: { label: "Next run" },
        size: 220,
        cell: ({ row }) => row.original.nextRunAt ?? "—",
      },
      {
        accessorKey: "lastScheduledAt",
        header: msg("Last scheduled"),
        meta: { label: msg("Last scheduled") },
        size: 220,
        cell: ({ row }) => row.original.lastScheduledAt ?? "—",
      },
      {
        accessorKey: "replaySafety",
        header: "Replay",
        meta: { label: "Replay" },
        cell: ({ row }) => row.original.replaySafety ?? "—",
      },
      {
        id: "actions",
        header: "Actions",
        enableHiding: false,
        meta: { label: "Actions", pin: "right" },
        cell: ({ row }) => (
          <div className="flex items-center gap-1">
            <Button variant="outline" size="xs" asChild>
              <Link to={runsTo(undefined, row.original.key)}>{t("Runs")}</Link>
            </Button>
            {row.original.registered ? (
              <Button
                variant="outline"
                size="xs"
                disabled={trigger.isPending}
                onClick={async () => {
                  if (
                    await confirm({
                      title: t("Run {key} now?", { key: row.original.key }),
                      description:
                        msg("This executes the schedule once at the current time. The next cron time stays where it is."),
                      confirmText: "Run now",
                    })
                  )
                    trigger.mutate(row.original.key);
                }}
              >
                {t("Run now")}</Button>
            ) : null}
          </div>
        ),
      },
    ],
    [confirm, runsTo, toggle, trigger],
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("Schedules")}
        description={t("Schedules, clocks, and run statistics from the active runtime.")}
      >
        {headerActions}
      </PageHeader>
      <ScheduleQueryError
        error={query.error ?? query.data?.problem}
        title={query.data ? t("Part of the Schedule overview failed") : t("Schedule overview unavailable")}
      />
      <div className="flex min-w-0 gap-3 overflow-x-auto">
        {[
          [msg("Consumer"), query.data?.runtime ? consumerLabel[query.data.runtime.consumer] : "—"],
          ["Enabled", query.data?.runtime?.enabled ?? "—"],
          [msg("Overdue"), query.data?.runtime?.overdue ?? "—"],
          [msg("Oldest overdue"), query.data?.runtime ? formatAge(query.data.runtime.oldestOverdueAt) : "—"],
          [msg("Leased"), query.data?.runtime?.running ?? "—"],
          ["Disabled", query.data?.runtime?.disabled ?? "—"],
        ].map(([label, value]) => (
          <Card key={label} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
            <CardHeader className="px-4">
              <CardTitle className="text-xs font-medium text-muted-foreground">{t(String(label))}</CardTitle>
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
        {runStats.map(({ key, label }) => {
          const count = query.data?.runtime?.stats
            ? key === "total"
              ? query.data.runtime.stats.total
              : (query.data.runtime.stats.byStatus[key] ?? 0)
            : "—";
          const failed =
            ["failed", "consume_failed", "unknown_outcome"].includes(key) &&
            typeof count === "number" &&
            count > 0;
          return (
            <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-0">
              <Link
                to={runsTo(key === "total" ? undefined : key)}
                className="flex flex-col gap-1 rounded-xl py-3 outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <CardHeader className="px-4">
                  <CardTitle className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    {t(label)}
                    {failed ? <Badge variant="destructive">{t("Failed")}</Badge> : null}
                  </CardTitle>
                </CardHeader>
                <CardContent className="px-4 text-xl font-semibold whitespace-nowrap">{typeof count === "number" ? formatCompactCount(count) : count}</CardContent>
              </Link>
            </Card>
          );
        })}
      </div>
      {query.isLoading || query.data ? (
        <AppDataView<never, ScheduleRow>
          table={{
            data: pageRows,
            columns,
            getRowId: (row) => row.key,
            isLoading: query.isLoading,
            emptyMessage: msg("No schedules are registered."),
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

function clockRank(row: ScheduleRow) {
  if (row.enabled === true) return 0;
  if (row.enabled === false) return 1;
  return 2;
}

function toRow(
  key: string,
  schedule: ScheduleDescriptor | undefined,
  clock: ScheduleClock | undefined,
): ScheduleRow {
  return {
    key,
    registered: Boolean(schedule),
    revision: schedule?.revision ?? clock?.revision ?? null,
    cron: schedule?.cron ?? null,
    replaySafety: schedule?.replaySafety ?? null,
    enabled: clock ? clock.enabled : null,
    intervalSeconds: clock?.intervalSeconds ?? null,
    nextRunAt: clock?.enabled ? clock.nextRunAt : null,
    lastScheduledAt: clock?.lastScheduledAt ?? null,
  };
}

function fulfilled<T>(result: PromiseSettledResult<T>) {
  return result.status === "fulfilled" ? result.value : undefined;
}
