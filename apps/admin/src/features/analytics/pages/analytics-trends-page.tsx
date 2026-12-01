import { analyticsDetailOnly, BreakdownTable, HourChart, TrendChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { formatPercent, rankRows, weekSpanLabel } from "../lib/format";
import { t, msg, formatNumber } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

export default function AnalyticsTrendsPage() {
  return (
    <AnalyticsReportPage view="trends" title={t("Trends")} description={t("Daily, hourly, weekly, and monthly totals for the selected range.")}>
      {(report) => (
        <div className="space-y-5">
          <TrendChart report={report} />
          <HourChart rows={rankRows(report.hours, "hour")} detailOnly={analyticsDetailOnly(report)} />
          <div className="grid gap-5 xl:grid-cols-2">
            <BreakdownTable title={t("Weekdays")} rows={report.dailyTrafficAvailable === false ? [] : [{ key: "weekday", label: msg("Monday–Friday"), pageviews: report.weekday.pageviews, sessions: report.weekday.sessions }, { key: "weekend", label: msg("Saturday–Sunday"), pageviews: report.weekend.pageviews, sessions: report.weekend.sessions }]} total={report.weekday.pageviews + report.weekend.pageviews} />
            <div className="space-y-5">
              <Comparison title={t("Previous period")} period={report.comparison} report={report} empty={msg("The previous period could not be read.")} />
              <Comparison title={t("Year earlier")} period={report.yearAgo} report={report} empty={msg("The same dates one year earlier could not be read.")} />
            </div>
          </div>
          <div className="grid gap-5 xl:grid-cols-2">
            <BreakdownTable title={t("Weeks")} description={t("Each row is the days inside the selected range.")} rows={report.dailyTrafficAvailable === false ? [] : report.weeks.map((row) => ({ key: row.key, label: weekSpanLabel(row.key, report.from, report.to), pageviews: row.pageviews, sessions: row.sessions }))} total={report.totals.pageviews} />
            <BreakdownTable title={t("Months")} description={t("Each row counts only the days inside the selected range.")} rows={report.dailyTrafficAvailable === false ? [] : report.months.map((row) => ({ key: row.key, label: row.key, pageviews: row.pageviews, sessions: row.sessions }))} total={report.totals.pageviews} />
          </div>
        </div>
      )}
    </AnalyticsReportPage>
  );
}

function Comparison({ title, period, report, empty }: { title: string; period: Parameters<typeof TrendChart>[0]["report"]["comparison"]; report: Parameters<typeof TrendChart>[0]["report"]; empty: string }) {
  return (
    <div className="rounded-xl border bg-card p-4 text-card-foreground">
      <div className="text-base font-semibold">{title}</div>
      <p className="mt-1 text-sm text-muted-foreground">{period ? t("{from} to {to}, then the selected range.", { from: period.from, to: period.to }) : t(empty)}</p>
      {period ? (
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <Change label={t("Pageviews")} current={report.totals.pageviews} previous={period.pageviews} />
          <Change label={t("Sessions")} current={report.totals.sessions} previous={period.sessions} />
          <Change label={t("Users")} current={report.totals.users} previous={period.users} />
          <Change label={t("New visitors")} current={report.totals.newVisitors} previous={period.newVisitors} />
        </dl>
      ) : null}
    </div>
  );
}

function Change({ label, current, previous }: { label: string; current: number | null; previous: number | null }) {
  const delta = current == null || previous == null || previous === 0 ? null : (current - previous) / previous;
  let value = "—";
  if (current != null && previous != null) {
    const before = formatCompactCount(previous);
    const after = formatCompactCount(current);
    value = previous !== current && before === after
      ? `${formatNumber(previous)} → ${formatNumber(current)}`
      : `${before} → ${after}`;
  }
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-medium tabular-nums">{value}{delta == null ? "" : ` (${delta > 0 ? "+" : ""}${formatPercent(delta, 1)})`}</dd>
    </div>
  );
}
