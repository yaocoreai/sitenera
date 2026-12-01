import type { ReportData, ReportDataset, ReportMetric, ReportStatus } from "./types.ts";

export const reportDateRangeMaxDays = 3660;

export function reportQueryStatus(
  query: { data?: object; isError: boolean; isRefetchError: boolean },
  unavailable = false,
): Exclude<ReportStatus, "empty"> {
  if (unavailable) return "error";
  if (query.isRefetchError && query.data) return "stale";
  if (query.isError) return "error";
  return query.data ? "ready" : "loading";
}

export function reportMetrics(report: ReportData, ids: readonly string[]): ReportMetric[] {
  return ids.map((id) => {
    const metric = report.metrics.find((item) => item.id === id);
    if (!metric) throw new Error(`Unknown report metric: ${report.id}/${id}`);
    return metric;
  });
}

export function reportDataset(report: ReportData, id: string, metricIds: readonly string[]): ReportDataset {
  const dataset = report.datasets.find((item) => item.id === id);
  if (!dataset) throw new Error(`Unknown report dataset: ${report.id}/${id}`);
  reportMetrics(report, metricIds);
  for (const metricId of metricIds) {
    if (!dataset.metricIds.includes(metricId)) throw new Error(`Unknown dataset metric: ${id}/${metricId}`);
  }
  return dataset;
}

export function reportValue(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
