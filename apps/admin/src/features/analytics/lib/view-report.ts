import type { AnalyticsOverview } from "@admin/api/modules/analytics";
import type { ReportData, ReportDataset, ReportMetric } from "@admin/common/report/types";
import { analyticsDetailCoverage, analyticsSeriesQuality, analyticsTopPagesLimit } from "./report";

export type AnalyticsView = "overview" | "trends" | "pages" | "acquisition" | "audience" | "engagement" |
  "actions" | "search" | "features" | "goals" | "retention" | "experience";

type WireRows = readonly { key: string; pageviews: number; label?: string; path?: string }[];

const pageviews = "pageviews";
const telemetryRowLimits = new Map([
  ["landing-pages", 20], ["page-engagement", 20], ["sources", 20], ["referrers", 20],
  ["campaigns", 20], ["regions", 20], ["operating-systems", 20],
  ["browsers", 20], ["screen-widths", 20], ["domains", 20],
]);
const countMetrics: readonly ReportMetric[] = [
  { id: "landingPageviews", label: "Landing pageviews", unit: { kind: "count" }, description: "Page view events marked as the first page view in a session." },
  { id: "events", label: "Events", unit: { kind: "count" } },
  { id: "searches", label: "Searches", unit: { kind: "count" } },
  { id: "conversions", label: "Conversions", unit: { kind: "count" } },
  { id: "errors", label: "Errors", unit: { kind: "count" } },
  { id: "samples", label: "Samples", unit: { kind: "count" } },
  { id: "averageMs", label: "Average duration", unit: { kind: "milliseconds" } },
  { id: "averageThousandths", label: "Average layout shift in thousandths", unit: { kind: "decimal" } },
  { id: "visitGaps", label: "Visit gaps", unit: { kind: "count" }, description: "Intervals between consecutive visit days. One visitor can contribute multiple intervals." },
  { id: "day1", label: "Day 1 retention", unit: { kind: "ratio" } },
  { id: "day7", label: "Day 7 retention", unit: { kind: "ratio" } },
  { id: "day30", label: "Day 30 retention", unit: { kind: "ratio" } },
];

export function analyticsViewReport(base: ReportData, view: AnalyticsView, source?: AnalyticsOverview): ReportData {
  const category = (id: string, title: string, rows: WireRows = [], metricId = pageviews, detail = false): ReportDataset => ({
    id, title, dimension: { kind: "category", label: title }, metricIds: [metricId],
    rows: rows.map(({ key, label, path, pageviews }) => ({ key, label: label ?? path ?? key, values: { [metricId]: pageviews } })),
    ...(detail ? analyticsDetailCoverage(source, rows.length) : {}),
  });
  const fromBase = (id: string) => base.datasets.find((dataset) => dataset.id === id)!;
  const timeZone = base.scope?.range?.timeZone ?? "UTC";
  const grouped = (id: string, title: string, rows: AnalyticsOverview["weeks"] = [], grain?: "week" | "month"): ReportDataset => ({
    id, title, dimension: grain ? { kind: "time", grain, timeZone } : { kind: "category", label: title },
    metricIds: ["pageviews", "sessions"],
    rows: rows.map(({ key, pageviews, sessions }) => ({ key, values: { pageviews, sessions } })),
    ...analyticsSeriesQuality(source),
  });
  const retentionUnavailable = source?.retention.available === false
    ? source.retention.note || "Retention is unavailable for this range." : undefined;
  const retention = (id: string, title: string, rows?: WireRows, metricId = "users") => ({
    ...category(id, title, rows, metricId, true),
    ...(retentionUnavailable && !rows?.length ? { unavailable: retentionUnavailable } : {}),
  });
  const retentionRows = source?.retention.cohorts ?? [];
  const retentionRate = (value: number | null, total: number) => value === null || total <= 0 ? null : value / total;
  const vitals = (layoutShift: boolean): ReportDataset => {
    const metricId = layoutShift ? "averageThousandths" : "averageMs";
    const rows = (source?.vitals ?? []).filter(({ key }) => layoutShift ? key === "cls" || key === "cls-window" : ["load", "lcp", "inp"].includes(key));
    return {
      id: layoutShift ? "layout-shift" : "experience-duration",
      title: layoutShift ? "Layout shift" : "Experience timings",
      dimension: { kind: "category", label: "Vital" },
      metricIds: ["samples", metricId],
      rows: rows.map(({ key, pageviews, metric }) => ({
        key, values: { samples: pageviews, [metricId]: pageviews > 0 ? metric / pageviews : null },
      })),
      ...analyticsDetailCoverage(source, rows.length),
    };
  };
  const datasets: Record<AnalyticsView, () => readonly ReportDataset[]> = {
    overview: () => [...base.datasets, category("top-pages", "Top pages", source?.pages.slice(0, analyticsTopPagesLimit))],
    trends: () => [
      fromBase("daily-traffic"), {
        ...category("hours", "Hour of day", source?.hours, pageviews, true),
        ...(source?.scope === "telemetry" && !source.cumulative && source.hours?.length === 0
          ? { unavailable: "Hourly telemetry could not be read." } : {}),
      },
      grouped("weekdays", "Weekdays", source ? [
        { key: "weekday", ...source.weekday }, { key: "weekend", ...source.weekend },
      ] : []),
      grouped("weeks", "Weeks", source?.weeks, "week"), grouped("months", "Months", source?.months, "month"),
    ],
    pages: () => [
      category("pages", "Pages", source?.pages),
      category("landing-pages", "Landing pages", source?.landingPages, "landingPageviews", true),
      category("page-engagement", "Engagement by page", source?.pageEngagement, "engagementMs", true),
    ],
    acquisition: () => [
      fromBase("channels"), category("sources", "Sources", source?.sources, pageviews, true),
      category("referrers", "Referrers", source?.referrers, pageviews, true),
      category("campaigns", "Campaigns", source?.campaigns, pageviews, true),
    ],
    audience: () => [
      fromBase("devices"), fromBase("countries"), category("regions", "Regions", source?.regions, pageviews, true),
      category("languages", "Languages", source?.locales), category("operating-systems", "Operating systems", source?.operatingSystems, pageviews, true),
      category("browsers", "Browsers", source?.browsers, pageviews, true),
      category("screen-widths", "Screen width", source?.screens, pageviews, true),
      category("domains", "Domains", source?.domains, pageviews, true),
    ],
    engagement: () => [
      category("page-engagement", "Engagement by page", source?.pageEngagement, "engagementMs", true),
      category("scroll-depth", "Scroll depth", source?.scrolls, pageviews, true),
      retention("active-days", "Days active", source?.retention.frequency),
      retention("streaks", "Longest consecutive days", source?.retention.streaks),
    ],
    actions: () => [
      category("clicks", "Clicks", source?.clicks, "events", true), category("outbound-links", "Outbound links", source?.externals, "events", true),
      category("downloads", "Downloads", source?.downloads, "events", true), category("video-plays", "Video plays", source?.videos, "events", true),
      category("copies", "Copies", source?.copies, "events", true), category("shares", "Shares", source?.shares, "events", true),
    ],
    search: () => [
      category("search-terms", "Search terms", source?.searches, "searches", true),
      category("empty-searches", "Searches with no results", source?.searchMisses, "searches", true),
      category("result-clicks", "Result clicks", source?.searchClicks, "events", true),
    ],
    features: () => [category("feature-uses", "Feature uses", source?.features, "events", true)],
    goals: () => [category("conversions", "Conversions", source?.conversions, "conversions", true)],
    retention: () => [
      retention("active-days", "Days active", source?.retention.frequency),
      retention("streaks", "Longest consecutive days", source?.retention.streaks),
      retention("visit-gaps", "Gap between visits", source?.retention.gaps, "visitGaps"),
      {
        id: "cohorts", title: "Retention cohorts", dimension: { kind: "time", grain: "day", timeZone },
        metricIds: ["users", "day1", "day7", "day30"],
        rows: retentionRows.map(({ day, users, day1, day7, day30 }) => ({
          key: day, values: { users, day1: retentionRate(day1, users), day7: retentionRate(day7, users), day30: retentionRate(day30, users) },
        })),
        ...analyticsDetailCoverage(source, retentionRows.length),
        ...(retentionUnavailable && !retentionRows.length ? { unavailable: retentionUnavailable } : {}),
      },
    ],
    experience: () => [vitals(false), vitals(true), category("errors", "Errors", source?.errors, "errors", true)],
  };
  const selected = datasets[view]().map((dataset) => {
    const rowLimit = dataset.id === "top-pages" ? analyticsTopPagesLimit
      : dataset.id === "pages" && source?.scope === "telemetry" && !source.cumulative ? 120
      : source?.scope === "telemetry" ? telemetryRowLimits.get(dataset.id) : undefined;
    return rowLimit === undefined ? dataset : { ...dataset, rowLimit };
  });
  const showTotals = view === "overview" || view === "trends" || view === "engagement" || view === "retention";
  const selectedIds = new Set(selected.flatMap(({ metricIds }) => metricIds));
  return {
    ...base,
    id: view === "overview" ? base.id : `analytics-${view}`,
    scope: { ...base.scope, filters: { ...base.scope?.filters, view } },
    metrics: [...base.metrics, ...countMetrics].filter(({ id }) => selectedIds.has(id) || (showTotals && base.metrics.some((metric) => metric.id === id))),
    summary: showTotals ? base.summary : {},
    comparisons: view === "overview" || view === "trends" ? base.comparisons : undefined,
    datasets: selected,
  };
}
