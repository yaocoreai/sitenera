import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";

import { eventApi, type SubscriberDescriptor } from "@admin/api/modules/event";
import { AppDataView } from "@admin/common/data";
import { statusCountDataset, reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Button } from "@admin/common/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { EventQueryError } from "../components/event-query-error";
import { formatAge } from "@admin/common/utils/format-age";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const deliveryStats = [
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
] as const;

const eventStats = [
  { key: "total", label: "Events" },
  { key: "recorded", label: msg("Recorded") },
  { key: "completed", label: msg("Completed") },
  { key: "failed", label: "Failed" },
  { key: "unknown_outcome", label: msg("Unknown outcome") },
] as const;

const consumerLabel = {
  running: msg("Running"),
  idle: msg("Idle"),
  stalled: "Stalled",
  disabled: "Disabled",
} as const;

const failedDelivery = new Set([
  "dispatch_failed",
  "consume_failed",
  "dead_letter",
  "unknown_outcome",
]);


export default function EventOverviewPage({ headerActions }: { headerActions: ReactNode }) {
  const [searchParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const query = useQuery({
    queryKey: ["internal", "event", "overview"],
    queryFn: async () => {
      const [registry, runtime] = await Promise.allSettled([
        eventApi.readRegistry(),
        eventApi.readRuntime(),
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
    id: "event-overview", title: "Events and deliveries", source: query.data,
    status: reportQueryStatus(query, Boolean(query.data && !runtime)),
    refreshing: query.isFetching,
    notes: [
      "Event records and subscriber deliveries are counted separately. One event can have several deliveries.",
      ...(runtime ? [`Consumer: ${runtime.consumer}. Observed at ${runtime.checkedAt}.${runtime.oldestReadyAt ? ` Oldest ready at ${runtime.oldestReadyAt}.` : ""}`] : []),
    ],
    metrics: [
      { id: "events", label: "Events", unit: { kind: "count" } },
      { id: "deliveries", label: "Deliveries", unit: { kind: "count" } },
      { id: "ready", label: "Ready", unit: { kind: "count" } },
      { id: "leased", label: "Leased", unit: { kind: "count" } },
    ],
    summary: { events: runtime?.events.total ?? null, deliveries: runtime?.deliveries.total ?? null, ready: runtime?.ready ?? null, leased: runtime?.running ?? null },
    datasets: [
      statusCountDataset("events-by-status", "Events by status", "events", eventStats.slice(1), runtime?.events.byStatus),
      statusCountDataset("deliveries-by-status", "Deliveries by status", "deliveries", deliveryStats.slice(1), runtime?.deliveries.byStatus),
    ],
  });
  const deliveriesTo = useCallback((status?: string, subscriberKey?: string, eventKey?: string) => {
    const updated = new URLSearchParams(searchParams);
    updated.set("view", "deliveries");
    if (subscriberKey) updated.set("subscriberKey", subscriberKey);
    else updated.delete("subscriberKey");
    if (eventKey) updated.set("eventKey", eventKey);
    else updated.delete("eventKey");
    updated.delete("eventId");
    if (status) updated.set("status", status);
    else updated.delete("status");
    return `?${updated.toString()}`;
  }, [searchParams]);
  const rows = query.data?.registry?.subscribers ?? [];
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  if (currentPage !== page) setPage(currentPage);
  const pageRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const columns = useMemo<AppTableColumnDef<SubscriberDescriptor>[]>(
    () => [
      {
        accessorKey: "key",
        size: 320,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Subscriber")} />,
        meta: { label: "Subscriber", className: "break-all" },
        cell: ({ row }) => <span className="block font-mono text-xs">{row.original.key}</span>,
      },
      {
        id: "eventKey",
        size: 320,
        accessorFn: (row) => row.event.key,
        header: ({ column }) => <AppTableColumnHeader column={column} title={t("Event")} />,
        meta: { label: "Event", className: "break-all" },
        cell: ({ row }) => (
          <span className="block font-mono text-xs">{row.original.event.key}</span>
        ),
      },
      {
        id: "eventVersion",
        accessorFn: (row) => row.event.version,
        header: msg("Event version"),
        meta: { label: msg("Event version") },
      },
      {
        accessorKey: "maxAttempts",
        header: "Attempts",
        meta: { label: "Attempts" },
      },
      {
        accessorKey: "replaySafety",
        header: "Replay",
        meta: { label: "Replay" },
      },
      {
        id: "actions",
        header: "Actions",
        enableHiding: false,
        meta: { label: "Actions", pin: "right" },
        cell: ({ row }) => (
          <Button variant="outline" size="xs" asChild>
            <Link to={deliveriesTo(undefined, row.original.key, row.original.event.key)}>
              {t("Deliveries")}</Link>
          </Button>
        ),
      },
    ],
    [deliveriesTo],
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("Events")}
        description={t("Subscribers and delivery statistics from the active runtime.")}
      >
        {headerActions}
      </PageHeader>
      <EventQueryError
        error={query.error ?? query.data?.problem}
        title={query.data ? t("Part of the Event overview failed") : t("Event overview unavailable")}
      />
      <div className="flex min-w-0 gap-3 overflow-x-auto">
        {[
          [msg("Consumer"), query.data?.runtime ? consumerLabel[query.data.runtime.consumer] : "—"],
          [msg("Ready"), query.data?.runtime?.ready ?? "—"],
          [msg("Oldest ready"), query.data?.runtime ? formatAge(query.data.runtime.oldestReadyAt) : "—"],
          [msg("Leased"), query.data?.runtime?.running ?? "—"],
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
        {deliveryStats.map(({ key, label }) => {
          const count = query.data?.runtime?.deliveries
            ? key === "total"
              ? query.data.runtime.deliveries.total
              : (query.data.runtime.deliveries.byStatus[key] ?? 0)
            : "—";
          const failed = failedDelivery.has(key) && typeof count === "number" && count > 0;
          return (
            <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-0">
              <Link
                to={deliveriesTo(key === "total" ? undefined : key)}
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
      <div className="flex min-w-0 gap-3 overflow-x-auto">
        {eventStats.map(({ key, label }) => {
          const count = query.data?.runtime?.events
            ? key === "total"
              ? query.data.runtime.events.total
              : (query.data.runtime.events.byStatus[key] ?? 0)
            : "—";
          const failed =
            ["failed", "unknown_outcome"].includes(key) && typeof count === "number" && count > 0;
          return (
            <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
              <CardHeader className="px-4">
                <CardTitle className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  {t(label)}
                  {failed ? <Badge variant="destructive">{t("Failed")}</Badge> : null}
                </CardTitle>
              </CardHeader>
              <CardContent className="px-4 text-xl font-semibold whitespace-nowrap">{typeof count === "number" ? formatCompactCount(count) : count}</CardContent>
            </Card>
          );
        })}
      </div>
      {query.isLoading || query.data?.registry ? (
        <AppDataView<never, SubscriberDescriptor>
          table={{
            data: [...pageRows],
            columns,
            getRowId: (row) => row.key,
            isLoading: query.isLoading,
            emptyMessage: msg("No subscribers are registered."),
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
