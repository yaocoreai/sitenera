import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";

import { emailApi, type EmailUsage } from "@admin/api/modules/email";
import { AppDataView } from "@admin/common/data";
import { categoryCountDataset, reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { AppTableColumnHeader, type AppTableColumnDef } from "@admin/common/table";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { emailUsageQueryKey } from "../email-state";
import { formatAge } from "@admin/common/utils/format-age";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const stats = [
  { key: "sends", label: "Sends" },
  { key: "purposes", label: "Purposes" },
] as const;

type PurposeRow = EmailUsage["purposes"][number];

function pageOf<T>(items: readonly T[], page: number, pageSize: number) {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(page, totalPages);
  return {
    current,
    totalPages,
    rows: items.slice((current - 1) * pageSize, current * pageSize),
  };
}

export default function EmailOverviewPage({
  headerActions,
}: {
  headerActions: ReactNode;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const query = useQuery({
    queryKey: emailUsageQueryKey,
    queryFn: emailApi.overview,
  });
  const purposes = query.data?.purposes ?? [];
  const slice = pageOf(purposes, page, pageSize);
  const columns = useMemo<AppTableColumnDef<PurposeRow>[]>(() => [
    {
      accessorKey: "key",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Purpose")} />,
      meta: { label: "Purpose", className: "break-all" },
      cell: ({ row }) => <span className="block font-mono text-xs">{row.original.key}</span>,
    },
    {
      accessorKey: "sends",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Sends")} />,
      meta: { label: "Sends" },
      cell: ({ row }) => <span className="tabular-nums">{formatCompactCount(row.original.sends)}</span>,
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <AppTableColumnHeader column={column} title={t("Updated")} />,
      meta: { label: "Updated" },
      size: 220,
    },
  ], []);
  const counts = query.data?.stats;
  useReportAgent({
    id: "email-usage", title: "Email usage", source: query.data,
    status: reportQueryStatus({ ...query, data: counts }),
    refreshing: query.isFetching,
    notes: [
      "Counts record successful SMTP acceptance in the current Service. They do not measure inbox delivery.",
      ...(counts?.lastSentAt ? [`Last accepted send: ${counts.lastSentAt}.`] : []),
    ],
    metrics: stats.map(({ key, label }) => ({ id: key, label, unit: { kind: "count" } })),
    summary: { sends: counts?.sends ?? null, purposes: counts?.purposes ?? null },
    datasets: counts ? [categoryCountDataset("sends-by-purpose", "Accepted sends by purpose", "sends",
      purposes.map(({ key, sends }) => ({ key, count: sends })),
    )] : [],
  });
  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <PageHeader
        title={t("Email")}
        description={t("Successful sends by purpose, counted after the SMTP server accepts them.")}
      >
        {headerActions}
      </PageHeader>
      {query.isError ? (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>{t("Email usage unavailable")}</AlertTitle>
          <AlertDescription>
            {query.error instanceof Error ? t(query.error.message) : t("The Service request failed.")}
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex min-w-0 gap-3 overflow-x-auto">
        {stats.map(({ key, label }) => (
          <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
            <CardHeader className="px-4">
              <CardTitle className="text-xs font-medium text-muted-foreground">{t(label)}</CardTitle>
            </CardHeader>
            <CardContent className="px-4 text-xl font-semibold tabular-nums">
              {counts ? formatCompactCount(counts[key]) : "—"}
            </CardContent>
          </Card>
        ))}
        <Card className="min-w-40 flex-1 shrink-0 gap-1 py-3">
          <CardHeader className="px-4">
            <CardTitle className="text-xs font-medium text-muted-foreground">{t("Last sent")}</CardTitle>
          </CardHeader>
          <CardContent className="px-4 text-xl font-semibold whitespace-nowrap">
            {counts ? formatAge(counts.lastSentAt) : "—"}
          </CardContent>
        </Card>
      </div>
      {query.isLoading || query.data ? (
        <section className="flex min-w-0 flex-col gap-3">
          <h2 className="text-lg font-semibold">{t("Purposes")}</h2>
          <AppDataView<never, PurposeRow>
            table={{
              data: slice.rows,
              columns,
              getRowId: (row) => row.key,
              isLoading: query.isLoading,
              pinColumnsOnNarrow: true,
              emptyMessage: msg("No messages have been sent."),
            }}
            pagination={{
              total: purposes.length,
              page: slice.current,
              totalPages: slice.totalPages,
              pageSize,
              pageSizeOptions: [10, 20, 50, 100],
              onPageChange: setPage,
              onPageSizeChange: (next) => {
                setPageSize(next);
                setPage(1);
              },
            }}
          />
        </section>
      ) : null}
    </div>
  );
}
