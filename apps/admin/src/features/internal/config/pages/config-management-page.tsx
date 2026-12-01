import { useMemo, useState } from "react";
import type { ColumnOrderState, VisibilityState } from "@tanstack/react-table";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { configApi, type ConfigOverview } from "@admin/api/modules/config";
import { AccessPageGuard } from "@admin/common/access";
import { AppDataView, AppDataViewOptions } from "@admin/common/data";
import type { FormFieldSchema } from "@admin/common/form/types";
import { reportQueryStatus, useReportAgent } from "@admin/common/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@admin/common/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { createConfigColumns } from "../components/config-columns";
import { ConfigExpandedValue } from "../components/config-value";
import { CONFIG_MENU_NODE_KEY, configKeyPattern, type ConfigRecord } from "../lib/config";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const querySchema = z.object({
  key: z.string().refine((value) => {
    const key = value.trim();
    return key.length === 0 || (key.length <= 240 && configKeyPattern.test(key));
  }, msg("Use letters, numbers, and . _ : -")),
  visibility: z.enum(["", "private", "public"]),
});
type QueryValues = z.infer<typeof querySchema>;
const defaults: QueryValues = { key: "", visibility: "" };
const stats = [
  { key: "records", label: "Records" },
  { key: "private", label: msg("Private") },
  { key: "public", label: msg("Public") },
] as const;

function CountCards({
  stats: cards,
  counts,
}: {
  stats: readonly { key: keyof ConfigOverview; label: string }[];
  counts: ConfigOverview | undefined;
}) {
  return (
    <div className="flex min-w-0 gap-3 overflow-x-auto">
      {cards.map(({ key, label }) => (
        <Card key={key} className="min-w-40 flex-1 shrink-0 gap-1 py-3">
          <CardHeader className="px-4">
            <CardTitle className="text-xs font-medium text-muted-foreground">{t(label)}</CardTitle>
          </CardHeader>
          <CardContent className="px-4 text-xl font-semibold tabular-nums">
            {counts ? formatCompactCount(counts[key]) : "—"}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function requestError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? t(error.message) : t(fallback);
}

export default function ConfigManagementPage() {
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>([]);
  const key = filters.key.trim();
  const visibility = filters.visibility || undefined;
  const overviewQuery = useQuery({
    queryKey: ["internal", "config", "overview"],
    queryFn: configApi.overview,
  });
  useReportAgent({
    id: "config-overview", title: "Configuration counts", source: overviewQuery.data,
    status: reportQueryStatus(overviewQuery),
    refreshing: overviewQuery.isFetching,
    notes: ["Counts cover the current Service’s live configuration records across all visibility values. The table filters do not change these totals."],
    metrics: stats.map(({ key, label }) => ({ id: key, label, unit: { kind: "count" } })),
    summary: overviewQuery.data ?? {},
    datasets: [],
  });
  const recordsQuery = useQuery({
    queryKey: ["internal", "config", key, visibility, page, pageSize],
    queryFn: () => configApi.list({
      page,
      pageSize,
      ...(key ? { key } : {}),
      ...(visibility ? { visibility } : {}),
    }),
  });
  const columns = useMemo(() => createConfigColumns(), []);
  const fields = useMemo<FormFieldSchema<QueryValues>[]>(
    () => [
      { name: "key", label: "Key", type: "input", placeholder: msg("Exact key") },
      {
        name: "visibility",
        label: "Visibility",
        type: "select",
        options: [
          { label: msg("All"), value: "" },
          { label: msg("Private"), value: "private" },
          { label: msg("Public"), value: "public" },
        ],
      },
    ],
    [],
  );
  const total = recordsQuery.data?.total ?? 0;
  return (
    <AccessPageGuard nodeKey={CONFIG_MENU_NODE_KEY}>
      <div className="flex flex-col gap-5">
        <PageHeader
          title={t("Config management")}
          description={t("JSON config by exact key, such as email.account. Counts cover every live record. Expand a row to read its value.")}
        />
        {overviewQuery.isError ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Config counts unavailable")}</AlertTitle>
            <AlertDescription>{requestError(overviewQuery.error, msg("Failed to load config counts."))}</AlertDescription>
          </Alert>
        ) : null}
        <CountCards stats={stats} counts={overviewQuery.data} />
        <AppDataView<QueryValues, ConfigRecord>
          filterForm={{
            schema: querySchema,
            defaultValues: filters,
            fields,
            layout: { columns: { base: 1, md: 2 }, maxWidth: "full" },
            onSubmit: async (values) => {
              setFilters(values);
              setPage(1);
            },
            onReset: () => {
              setFilters(defaults);
              setPage(1);
            },
          }}
          toolbar={{
            showFilterToggle: true,
            filterCount: [key, visibility].filter(Boolean).length,
            right: (
              <AppDataViewOptions<ConfigRecord>
                columns={columns}
                columnVisibility={columnVisibility}
                columnOrder={columnOrder}
                onColumnVisibilityChange={setColumnVisibility}
                onColumnOrderChange={setColumnOrder}
              />
            ),
          }}
          table={{
            data: recordsQuery.data?.items ?? [],
            columns,
            getRowId: (record) => record.key,
            expandable: {
              renderExpandedContent: (record) => <ConfigExpandedValue record={record} />,
            },
            emptyMessage: msg("No config records"),
            isLoading: recordsQuery.isLoading,
            isError: recordsQuery.isError && recordsQuery.data === undefined,
            errorMessage: requestError(recordsQuery.error, msg("Failed to load config records.")),
            columnVisibility,
            onColumnVisibilityChange: setColumnVisibility,
            columnOrder,
            onColumnOrderChange: setColumnOrder,
          }}
          pagination={{
            total,
            page,
            totalPages: Math.max(1, recordsQuery.data?.pageCount ?? Math.ceil(total / pageSize)),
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
