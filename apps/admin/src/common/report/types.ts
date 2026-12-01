export type MetricUnit =
  | Readonly<{ kind: "count" | "decimal" | "ratio" | "milliseconds" | "rank" }>
  | Readonly<{ kind: "money"; currency: string | { from: "row" }; scale: "minor" }>;

export type ReportMetric = Readonly<{ id: string; label: string; unit: MetricUnit; description?: string }>;
export type ReportValues = Readonly<Record<string, number | null>>;
export type ReportDateRange = Readonly<{ from: string; to: string; timeZone: string }>;
export type ReportComparison = Readonly<{ id: string; label: string } & (
  | { range: ReportDateRange; values: ReportValues; unavailable?: never }
  | { unavailable: string; range?: never; values?: never }
)>;
export type ReportScope = Readonly<{
  siteId?: string;
  mode?: "test" | "live";
  filters?: Readonly<Record<string, string>>;
  range?: ReportDateRange;
  receivedOn?: string;
}>;
export type ReportStatus = "loading" | "ready" | "stale" | "empty" | "error";

export type ReportDataset = Readonly<{
  id: string;
  title?: string;
  description?: string;
  dimension:
    | Readonly<{ kind: "time"; grain: "hour" | "day" | "week" | "month"; timeZone: string }>
    | Readonly<{ kind: "category"; label: string }>;
  metricIds: readonly string[];
  rows: readonly Readonly<{ key: string; label?: string; currency?: string; values: ReportValues }>[];
  rowLimit?: number;
  unavailable?: string;
  breakdown?: Readonly<{ metricId: string; denominator: number; coverage: "all" | "listed" }>;
}>;

export type ReportData = Readonly<{
  id: string;
  title: string;
  source?: object;
  scope?: ReportScope;
  status: ReportStatus;
  refreshing?: boolean;
  notes?: readonly string[];
  metrics: readonly ReportMetric[];
  summary: ReportValues;
  comparisons?: readonly ReportComparison[];
  datasets: readonly ReportDataset[];
}>;

export type ReportDateControl = Readonly<{
  current?: Pick<ReportDateRange, "from" | "to">;
  maxDays?: number;
  change: (range: Pick<ReportDateRange, "from" | "to">) => void;
  query?: (range: Pick<ReportDateRange, "from" | "to">) => string;
}>;
