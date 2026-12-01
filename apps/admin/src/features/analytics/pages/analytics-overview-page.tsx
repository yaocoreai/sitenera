import { AnalyticsHistory } from "../components/analytics-history";
import { t } from "@admin/common/i18n";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { TrafficReportViews } from "../components/traffic-report-views";

export default function AnalyticsOverviewPage() {
  return <AnalyticsReportPage title={t("Overview")} description={t("Visitors, sessions, and how long they stay.")}>
    {(report) => <><TrafficReportViews report={report} /><AnalyticsHistory /></>}
  </AnalyticsReportPage>;
}
