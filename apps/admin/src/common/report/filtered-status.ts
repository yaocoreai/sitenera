import { statusCountDataset } from "./category.ts";
import type { ReportData, ReportStatus } from "./types.ts";

type StatusCounts = Readonly<{ total: number; byStatus: Readonly<Record<string, number>> }>;

export function filteredStatusReport({
  id, title, filters, states, counts, status, refreshing,
}: {
  id: string;
  title: string;
  filters: Readonly<Record<string, string>>;
  states: readonly { key: string; label: string }[];
  counts: StatusCounts | undefined;
  status: ReportStatus;
  refreshing: boolean;
}): ReportData {
  const statusFilter = filters.status;
  const listed = statusFilter ? states.filter(({ key }) => key === statusFilter) : states;
  const visibleCounts = status === "error" || status === "loading" ? undefined : counts;
  return {
    id, title, refreshing, source: visibleCounts,
    scope: { filters },
    status,
    notes: ["Counts cover all records matching the applied list filters. The page size and cursor only limit visible rows."],
    metrics: [{ id: "records", label: "Matching records", unit: { kind: "count" } }],
    summary: { records: visibleCounts?.total ?? null },
    datasets: [statusCountDataset("records-by-status", "Matching records by status", "records", listed, visibleCounts?.byStatus)],
  };
}
