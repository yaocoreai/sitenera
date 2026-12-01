import type { AnalyticsOverview } from "@admin/api/modules/analytics";
import { msg } from "@admin/common/i18n";
import type { ReportComparison, ReportData, ReportDataset, ReportMetric, ReportStatus } from "@admin/common/report/types";
import { countryRows } from "./place-labels";
import { rankRows, shiftDate } from "./format";
import { hasAnalyticsTelemetryIssue, translateAnalyticsNote } from "./note";

const metrics: readonly ReportMetric[] = [
  { id: "pageviews", label: msg("Pageviews"), unit: { kind: "count" } },
  { id: "sessions", label: msg("Sessions"), unit: { kind: "count" } },
  { id: "users", label: msg("Users"), unit: { kind: "count" }, description: "Distinct visitors for the selected period." },
  { id: "newVisitors", label: msg("New visitors"), unit: { kind: "count" } },
  { id: "returningVisitors", label: msg("Returning"), unit: { kind: "count" } },
  { id: "activeUsers7", label: msg("7-day active"), unit: { kind: "count" } },
  { id: "activeUsers30", label: msg("30-day active"), unit: { kind: "count" } },
  { id: "pagesPerSession", label: msg("Pages / session"), unit: { kind: "decimal" } },
  { id: "pagesPerUser", label: msg("Pages / user"), unit: { kind: "decimal" } },
  { id: "bounceRate", label: msg("Bounce rate"), unit: { kind: "ratio" } },
  { id: "engagedSessions", label: msg("Engaged sessions"), unit: { kind: "count" } },
  { id: "engagementMs", label: msg("Engagement time"), unit: { kind: "milliseconds" } },
];

type TrafficScope = { siteId: string; from: string; to: string; timeZone: string };

export const analyticsTopPagesLimit = 8;

export function analyticsSeriesQuality(report: Pick<AnalyticsOverview, "note" | "dailyTrafficAvailable" | "trafficSampled" | "cumulative"> | undefined): Pick<ReportDataset, "description" | "unavailable"> {
  if (report?.dailyTrafficAvailable === false) return { unavailable: "Daily traffic is unavailable for the selected range." };
  if (report?.trafficSampled && !report.cumulative) return { description: "Days with no rows in the sample are unavailable." };
  return hasAnalyticsTelemetryIssue(report?.note)
    ? { description: "The overview reported a telemetry query issue without identifying the affected query. Zero values in this series may be fallback values. Treat them as unverified." }
    : {};
}

export function hasSampledDailyGap(report: AnalyticsOverview | undefined, row: { pageviews: number; sessions: number }) {
  return report?.trafficSampled === true && !report.cumulative && row.pageviews === 0 && row.sessions === 0;
}

export function analyticsDetailCoverage(
  report: Pick<AnalyticsOverview, "scope" | "cumulative"> | undefined,
  rowCount: number,
): Pick<ReportDataset, "description" | "unavailable"> {
  if (!report?.cumulative) return {};
  if (rowCount > 0 && report.scope === "telemetry") {
    return { description: "These rows cover live telemetry only. Saved daily totals do not include this detail." };
  }
  if (rowCount > 0) return {};
  return { unavailable: report.scope === "telemetry"
    ? "Detail is not stored in daily totals."
    : "Detail is available within the 90-day detail window." };
}

export function trafficReport(
  scope: TrafficScope,
  report: AnalyticsOverview | undefined,
  status: ReportStatus,
  refreshing: boolean,
  receivedAt?: number,
): ReportData {
  const { siteId, from, to, timeZone } = scope;
  const receivedOn = report && receivedAt ? shiftDate(0, timeZone, new Date(receivedAt)) : undefined;
  const includesFuture = receivedOn && report && report.to > receivedOn;
  const totalsUnverified = report?.trafficAvailable === false ||
    (report?.trafficAvailable == null && report?.scope === "telemetry" && !report.cumulative && report.usersAvailable === false);
  const summary = report ? {
    ...report.totals,
    ...report.quality,
    ...(totalsUnverified ? { pageviews: null, sessions: null, newVisitors: null } : {}),
  } : {};
  const quality = report ? [
    report.sampled ? "Sampled data." : undefined,
    report.scope === "rollup" ? "Daily rollup totals." : report.scope === "mixed" ? "Daily totals plus live telemetry." : undefined,
    includesFuture ? "The selected range extends beyond the date this report was received. Empty future buckets may be placeholders. Treat their zeros as unverified." : undefined,
    totalsUnverified
      ? "Traffic totals are unavailable for the selected range." : undefined,
    !report.usersAvailable ? "Distinct visitors are unavailable for this range." : undefined,
    report.note ? translateAnalyticsNote(report.note, report.countriesIncludeArchive) : undefined,
  ].filter((item): item is string => Boolean(item)) : [];
  return {
    id: "site-traffic", source: report,
    title: msg("Visitor activity"),
    scope: { siteId, range: { from: report?.from ?? from, to: report?.to ?? to, timeZone }, ...(receivedOn ? { receivedOn } : {}) },
    status, refreshing, notes: quality, metrics, summary,
    comparisons: report ? [
      { id: "previous-period", label: msg("Previous period"), data: report.comparison },
      { id: "year-earlier", label: msg("Year earlier"), data: report.yearAgo },
    ].map(({ id, label, data }): ReportComparison => data ? {
      id, label, range: { from: data.from, to: data.to, timeZone },
      values: { pageviews: data.pageviews, sessions: data.sessions, users: data.users, newVisitors: data.newVisitors },
    } : { id, label, unavailable: "The comparison period could not be read." }) : [],
    datasets: [
      {
        id: "daily-traffic",
        dimension: { kind: "time", grain: "day", timeZone },
        metricIds: ["pageviews", "sessions", "users"],
        rows: (report?.series ?? []).map(({ day, ...values }) => {
          const placeholder = receivedOn && day > receivedOn && values.pageviews === 0 && values.sessions === 0 && values.users === null;
          return {
            key: day, label: day.slice(5),
            values: placeholder || report?.dailyTrafficAvailable === false || hasSampledDailyGap(report, values)
              ? { pageviews: null, sessions: null, users: null } : values,
          };
        }),
        ...analyticsSeriesQuality(report),
      },
      ...[
        { id: "channels", label: msg("Channels"), rows: rankRows(report?.channels ?? [], "channel") },
        { id: "devices", label: msg("Devices"), rows: rankRows(report?.devices ?? [], "device") },
        { id: "countries", label: msg("Countries"), rows: countryRows(report?.countries ?? []) },
      ].map(({ id, label, rows }) => {
        const listed = rows.reduce((sum, row) => sum + row.pageviews, 0);
        const coversAll = Boolean(report && !totalsUnverified && !report.sampled && listed === report.totals.pageviews &&
          (id === "channels" || !report.cumulative));
        return {
          id,
          dimension: { kind: "category" as const, label },
          metricIds: ["pageviews"],
          rows: rows.map(({ key, label, pageviews }) => ({ key, label, values: { pageviews } })),
          ...(report?.scope === "telemetry" && (!report.cumulative || id !== "channels") ? { rowLimit: 20 } : {}),
          ...(id === "countries" && report?.countriesIncludeArchive
            ? { description: "Includes archived traffic and available live telemetry." }
            : id === "channels" ? {} : analyticsDetailCoverage(report, rows.length)),
          ...(id === "countries" ? {} : {
            breakdown: { metricId: "pageviews", coverage: coversAll ? "all" as const : "listed" as const, denominator: listed },
          }),
        };
      }),
    ],
  };
}

export function reportRangeQuery(range: { from: string; to: string }) {
  return `?${new URLSearchParams({ from: range.from, to: range.to })}`;
}
