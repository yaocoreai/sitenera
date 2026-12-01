import { useMemo, useState, type ReactNode } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";

import { storageApi, type StorageSession } from "@admin/api/modules/storage";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import { reportQueryStatus, statusCountDataset, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Badge } from "@admin/common/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { formatBytes, formatCompactCount } from "@admin/common/utils/format";
import { OverviewQueryError } from "../components/overview-query-error";
import { t, msg } from "@admin/common/i18n";


type Filters = { status: string; storageKey: string };
const defaults: Filters = { status: "", storageKey: "" };

export default function StorageOverviewPage({
  headerActions,
}: {
  headerActions: ReactNode;
}) {
  const [filters, setFilters] = useState(defaults);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const query = useQuery({
    queryKey: ["internal", "storage", filters],
    queryFn: async () =>
      storageApi.readRuntime({
        status: filters.status || undefined,
        storageKey: filters.storageKey || undefined,
      }),
    refetchInterval: 30_000,
  });
  const columns = useMemo<AppTableColumnDef<StorageSession>[]>(
    () => [
      {
        accessorKey: "logicalPath",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Path")} />
        ),
        meta: { label: "Path", pin: "left" },
        cell: ({ row }) => (
          <div>
            <div className="font-mono text-xs">{row.original.logicalPath}</div>
            <div className="text-xs text-muted-foreground">
              {row.original.storageKey} / {row.original.mountKey}
            </div>
          </div>
        ),
      },
      {
        accessorKey: "status",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Status")} />
        ),
        meta: { label: "Status" },
        cell: ({ row }) => (
          <Badge
            variant={
              row.original.status === "cleanup_pending"
                ? "destructive"
                : "secondary"
            }
          >
            {t(
              row.original.status === "cleanup_pending"
                ? msg("Cleanup pending")
                : row.original.status === "pending"
                  ? msg("Pending")
                  : row.original.status === "completed"
                    ? msg("Completed")
                    : row.original.status === "aborted"
                      ? msg("Aborted")
                      : row.original.status,
            )}
          </Badge>
        ),
      },
      {
        accessorKey: "transport",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Transport")} />
        ),
        meta: { label: "Transport" },
        cell: ({ row }) =>
          t(
            row.original.transport === "direct"
              ? msg("Direct transfer")
              : row.original.transport ?? "—",
          ),
      },
      {
        accessorKey: "uploadMode",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Mode")} />
        ),
        meta: { label: "Mode" },
        cell: ({ row }) =>
          t(
            row.original.uploadMode === "single"
              ? msg("Single upload")
              : row.original.uploadMode === "multipart"
                ? msg("Multipart")
                : row.original.uploadMode === "auto"
                  ? msg("Auto")
                  : row.original.uploadMode,
          ),
      },
      {
        accessorKey: "sizeBytes",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Size")} />
        ),
        meta: { label: "Size" },
        cell: ({ row }) =>
          row.original.sizeBytes === null
            ? "—"
            : formatBytes(row.original.sizeBytes),
      },
      {
        accessorKey: "expiresAt",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Expires")} />
        ),
        meta: { label: "Expires" },
      },
      {
        accessorKey: "updatedAt",
        header: ({ column }) => (
          <AppTableColumnHeader column={column} title={t("Updated")} />
        ),
        meta: { label: "Updated" },
      },
    ],
    [],
  );
  const runtime = query.data;
  const summary = runtime?.available ? runtime.summary : undefined;
  const byStatus = runtime?.available ? runtime.byStatus : [];
  const statusCount = (status: string) =>
    byStatus.find((row) => row.status === status)?.count ?? 0;
  useReportAgent({
    id: "storage-overview", title: "Storage overview", source: runtime,
    status: reportQueryStatus({ ...query, data: summary }, runtime?.available === false),
    refreshing: query.isFetching,
    notes: [
      "Capacity sums cataloged object bytes and is unavailable if the total exceeds the safe integer range. The status and storage-key filters only filter the upload session list.",
      ...(runtime ? [`Provider ${runtime.available ? "available" : "unavailable"}. Observed at ${runtime.checkedAt}.`] : []),
    ],
    metrics: [
      { id: "objects", label: "Objects", unit: { kind: "count" } },
      { id: "bytes", label: "Capacity in bytes", unit: { kind: "decimal" } },
      { id: "sessions", label: "Upload sessions", unit: { kind: "count" } },
      { id: "expiredPending", label: "Expired pending uploads", unit: { kind: "count" } },
    ],
    summary: { objects: summary?.objects ?? null, bytes: summary?.bytes ?? null, sessions: summary?.uploadSessions ?? null, expiredPending: summary?.expiredPending ?? null },
    datasets: [statusCountDataset("upload-sessions-by-status", "Upload sessions by status", "sessions", [
      { key: "pending", label: "Pending uploads" },
      { key: "cleanup_pending", label: "Cleanup pending" },
      { key: "completed", label: "Completed" },
      { key: "aborted", label: "Aborted" },
    ], summary ? Object.fromEntries(byStatus.map(({ status, count }) => [status, count])) : undefined)],
  });
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("Storage overview")}
        description={t("Provider availability, catalog capacity, and upload-session cleanup health.")}
      >
        {headerActions}
      </PageHeader>
      <OverviewQueryError
        error={query.error}
        title={t("Storage overview unavailable")}
      />
      <div className="flex min-w-0 gap-3 overflow-x-auto">
        {[
          ["Provider", runtime ? runtime.available ? msg("Available") : msg("Unavailable") : "—"],
          [msg("Objects"), summary?.objects ?? "—"],
          [msg("Capacity"), summary?.bytes == null ? "—" : formatBytes(summary.bytes)],
          [msg("Pending uploads"), summary ? statusCount("pending") : "—"],
          [msg("Cleanup pending"), summary ? statusCount("cleanup_pending") : "—"],
          [msg("Expired pending"), summary?.expiredPending ?? "—"],
        ].map(([label, value]) => (
          <Card key={String(label)} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
            <CardHeader className="px-4">
              <CardTitle className="text-xs font-medium text-muted-foreground">
                {t(String(label))}
              </CardTitle>
            </CardHeader>
            <CardContent className="px-4 text-xl font-semibold whitespace-nowrap">
              {typeof value === "number" ? formatCompactCount(value) : t(value)}
            </CardContent>
          </Card>
        ))}
      </div>
      <section className="flex min-w-0 flex-col gap-5">
        <AppDataView<Filters, StorageSession>
          filterForm={{
            defaultValues: filters,
            fields: [
              {
                name: "status",
                label: msg("Session status"),
                type: "select",
                options: [
                  { label: msg("All statuses"), value: "" },
                  { label: msg("Pending"), value: "pending" },
                  { label: msg("Cleanup pending"), value: "cleanup_pending" },
                  { label: msg("Completed"), value: "completed" },
                  { label: msg("Aborted"), value: "aborted" },
                ],
              },
              { name: "storageKey", label: msg("Storage key"), type: "input" },
            ],
            layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
            onSubmit: async (values) => setFilters(values),
            onReset: () => setFilters(defaults),
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: [filters.status, filters.storageKey].filter(Boolean)
              .length,
            right: (
              <AppDataViewOptions<StorageSession>
                columns={columns}
                columnVisibility={columnVisibility}
                columnOrder={columnOrder}
                onColumnVisibilityChange={setColumnVisibility}
                onColumnOrderChange={setColumnOrder}
              />
            ),
          }}
          table={{
            data: [...(query.data?.sessions ?? [])],
            columns,
            getRowId: (row) => row.id,
            isLoading: query.isLoading,
            isError: query.isError && query.data === undefined,
            errorMessage:
              query.error instanceof Error
                ? query.error.message
                : "Storage overview unavailable",
            emptyMessage: msg("No upload sessions match the filters."),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
          }}
        />
      </section>
    </div>
  );
}
