import type { AnalyticsOverview } from "@admin/api/modules/analytics";
import { analyticsDetailOnly, BreakdownTable, MetricGrid, RankChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { formatEngagement, rankRows } from "../lib/format";
import { useAnalyticsPageRows } from "../lib/page-paths";
import { translateAnalyticsNote } from "../lib/note";
import { t, msg } from "@admin/common/i18n";

export default function AnalyticsEngagementPage() {
  return (
    <AnalyticsReportPage view="engagement" title={t("Engagement")} description={t("How long people stay, how far they scroll, and how many days they return.")}>
      {(report) => <EngagementReport report={report} />}
    </AnalyticsReportPage>
  );
}

function EngagementReport({ report }: { report: AnalyticsOverview }) {
  const pages = useAnalyticsPageRows(report.pageEngagement);
  return (
    <div className="space-y-5">
      <MetricGrid report={report} />
      <div className="grid gap-5 xl:grid-cols-2">
        <RankChart title={t("Engagement by page")} description={t("Visible time recorded on each path.")} rows={pages.rows} valueLabel={msg("Time")} formatValue={formatEngagement} pathLabels pending={pages.pending} detailOnly={analyticsDetailOnly(report)} />
        <RankChart title={t("Scroll depth")} description={t("Page views that reached each depth mark.")} rows={rankRows(report.scrolls, "scroll")} valueLabel={msg("Page views")} detailOnly={analyticsDetailOnly(report)} />
      </div>
      <BreakdownTable title={t("Engagement time")} rows={pages.rows} total={report.sampled || report.cumulative ? null : report.totals.engagementMs} valueLabel={msg("Time")} formatValue={formatEngagement} detailOnly={analyticsDetailOnly(report)} wrapLabel pending={pages.pending} />
      <div className="grid gap-5 xl:grid-cols-2">
        <BreakdownTable title={t("Days active in this range")} rows={rankRows(report.retention.frequency, "frequency")} total={report.retention.frequency.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel={msg("Visitors")} detailOnly={analyticsDetailOnly(report)} />
        <BreakdownTable title={t("Longest consecutive days")} rows={rankRows(report.retention.streaks, "frequency")} total={report.retention.streaks.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel={msg("Visitors")} detailOnly={analyticsDetailOnly(report)} />
      </div>
      {report.retention.note ? <p className="text-sm text-muted-foreground">{translateAnalyticsNote(report.retention.note)}</p> : null}
    </div>
  );
}
