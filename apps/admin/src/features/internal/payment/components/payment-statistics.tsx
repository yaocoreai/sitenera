import { PaymentEmpty } from "./payment-empty";
import { useQuery } from "@tanstack/react-query";
import { paymentApi, type PaymentListFilters, type PaymentRecordKind } from "@admin/api/modules/payment";
import { t, msg } from "@admin/common/i18n";
import { categoryCountDataset, useReportAgent } from "@admin/common/report";
import { paymentStatusLabel } from "../lib/status";
import { paymentRecordLabels } from "../lib/report";
import { PaymentMetricCards } from "./payment-metric-cards";

const statusLabel = paymentStatusLabel;

export function PaymentStateStatistics({ kind, filters }: { kind: PaymentRecordKind; filters: PaymentListFilters }) {
  const { mode, pageSize: _pageSize, ...recordFilters } = filters;
  const query = useQuery({
    queryKey: ["internal", "payment", "statistics", kind, mode, recordFilters],
    queryFn: () => paymentApi.stateStatistics({ ...recordFilters, mode, kind }),
  });
  const states = query.data?.groups[kind];
  const rows = states ?? [];
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  useReportAgent({
    id: "payment-list-statistics", title: paymentRecordLabels[kind], source: query.data,
    scope: { mode, filters: { kind, ...recordFilters } },
    status: query.isError ? "error" : states ? "ready" : query.data ? "error" : "loading",
    refreshing: query.isFetching,
    notes: ["Counts cover the entire set matching the current record filters, across all list pages."],
    metrics: [{ id: "records", label: "Matching records", unit: { kind: "count" } }],
    summary: { records: states ? total : null },
    datasets: states ? [categoryCountDataset("records-by-status", "Matching records by status", "records",
      states.map(({ status, count }) => ({ key: status, label: statusLabel(status), count })),
    )] : [],
  });
  if (query.isError) return <PaymentEmpty error description={msg("Could not load payment statistics.")} />;
  const stats = [
    { key: "total", label: t("Matching records"), value: total },
    ...rows.map((row) => ({ key: row.status, label: statusLabel(row.status), value: row.count })),
  ];
  return <PaymentMetricCards items={stats} loading={!states} />;
}
