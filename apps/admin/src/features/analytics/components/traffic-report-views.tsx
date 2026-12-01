import { t } from "@admin/common/i18n";
import { BarChart, MetricGrid, ShareChart, TrendChart } from "@admin/common/report";
import type { AnalyticsOverview } from "@admin/api/modules/analytics";
import { reportPath } from "../lib/format";
import { analyticsDetailMessage } from "./analytics-charts";
import { AnalyticsTopPages } from "./analytics-top-pages";

export function TrafficReportViews({ report }: { report: AnalyticsOverview }) {
  return <>
    <div className="space-y-4">
      <MetricGrid metricIds={["pageviews", "sessions", "users"]} className="@lg:grid-cols-3" compareWith="previous-period"
        hints={{ users: report.usersAvailable ? t("Distinct visitors") : t("Unavailable for this range") }} />
      <MetricGrid compact metricIds={["newVisitors", "returningVisitors", "activeUsers7", "activeUsers30", "pagesPerSession", "pagesPerUser", "bounceRate", "engagedSessions", "engagementMs"]} />
    </div>
    <TrendChart variant="area" title={t("Traffic")} description={t("Pageviews and sessions by day.")}
      datasetId="daily-traffic" metricIds={report.series.some(({ users }) => users !== null) ? ["pageviews", "sessions", "users"] : ["pageviews", "sessions"]} />
    <div className="grid gap-5 xl:grid-cols-2">
      <ShareChart title={t("Channels")} description={t("How visitors find your site.")} datasetId="channels" href={reportPath("/cms/analytics/acquisition", report)} />
      <ShareChart title={t("Devices")} description={t("Pageviews by device type.")} datasetId="devices"
        empty={analyticsDetailMessage(report)} href={reportPath("/cms/analytics/audience", report)} />
    </div>
    <div className="grid gap-5 xl:grid-cols-2">
      <AnalyticsTopPages report={report} />
      <BarChart title={t("Countries")} description={t("Where the requests came from.")} datasetId="countries" metricId="pageviews" limit={8}
        empty={analyticsDetailMessage(report)} href={reportPath("/cms/analytics/audience", report)} />
    </div>
  </>;
}
