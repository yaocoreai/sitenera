import type { AnalyticsOverview } from "@admin/api/modules/analytics";
import { analyticsDetailOnly, BreakdownTable, RankChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { formatEngagement } from "../lib/format";
import { useAnalyticsPageRows } from "../lib/page-paths";
import { t, msg } from "@admin/common/i18n";


export default function AnalyticsPagesPage() {
  return (
    <AnalyticsReportPage view="pages" title={t("Pages")} description={t("Viewed entries. Languages of one entry share a row. Unmatched paths stay separate for 90 days, then fold into Other.")}>
      {(report) => <PagesReport report={report} />}
    </AnalyticsReportPage>
  );
}

function PagesReport({ report }: { report: AnalyticsOverview }) {
  const pages = useAnalyticsPageRows(report.pages);
  const landing = useAnalyticsPageRows(report.landingPages);
  const engagement = useAnalyticsPageRows(report.pageEngagement);
  const rows = pages.rows;
  const pageviewsDescription = report.scope === "telemetry" && report.cumulative
    ? msg("Days read from daily totals list every stored entry and fold pages without an entry into Other. Days that still have detail list up to 100 entries, plus paths with no entry id.")
    : report.scope === "telemetry"
      ? msg("Entries, up to 100. Paths are included only when the page view has no entry id.")
    : report.scope === "mixed"
      ? msg("Older days list every stored entry and fold pages without an entry into Other. The live part of this range still lists up to 100 entries, plus paths with no entry id.")
      : msg("Every stored entry is listed. Pages without an entry are folded into Other.");
  return (
    <div className="space-y-5">
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <RankChart title={t("Pageviews")} description={t(pageviewsDescription)} rows={rows} pathLabels pending={pages.pending} scrollable />
        <RankChart title={t("Landing pages")} description={t("The first page of each session.")} rows={landing.rows} pathLabels pending={landing.pending} detailOnly={analyticsDetailOnly(report)} scrollable />
      </div>
      {rows.length ? <BreakdownTable title={t("All listed pages")} rows={rows} total={report.sampled || report.cumulative || report.trafficAvailable === false ? null : report.totals.pageviews} wrapLabel pending={pages.pending} scrollable /> : null}
      <BreakdownTable title={t("Time on page")} rows={engagement.rows} total={report.sampled || report.cumulative ? null : report.totals.engagementMs} valueLabel={msg("Time")} formatValue={formatEngagement} detailOnly={analyticsDetailOnly(report)} wrapLabel pending={engagement.pending} scrollable />
    </div>
  );
}
