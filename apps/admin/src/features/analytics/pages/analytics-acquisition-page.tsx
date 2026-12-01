import { analyticsDetailOnly, BreakdownTable, RankChart, ShareChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { rankRows } from "../lib/format";
import { t } from "@admin/common/i18n";


export default function AnalyticsAcquisitionPage() {
  return (
    <AnalyticsReportPage view="acquisition" title={t("Acquisition")} description={t("How visits are grouped into channels.")}>
      {(report) => {
        const rows = rankRows(report.channels, "channel");
        const sources = rankRows(report.sources, "page");
        const referrers = rankRows(report.referrers, "text");
        const campaigns = rankRows(report.campaigns, "text");
        return (
          <div className="space-y-5">
            <div className="grid gap-5 xl:grid-cols-2">
              <ShareChart title={t("Channels")} description={t("Direct, organic search, paid search, organic social, email, referral, or unassigned.")} rows={rows} />
              <RankChart title={t("Pageviews by channel")} description={t("Every page view is counted, not only the first page of the session.")} rows={rows} />
            </div>
            {rows.length ? <BreakdownTable title={t("Channel detail")} rows={rows} total={report.sampled || report.cumulative || report.trafficAvailable === false ? null : report.totals.pageviews} /> : null}
            <div className="grid gap-5 xl:grid-cols-2">
              <RankChart title={t("Sources")} description={t("The source stored on each page view. A search referral keeps the host.")} rows={sources} detailOnly={analyticsDetailOnly(report)} />
              <RankChart title={t("Referrers")} description={t("The referrer host stored on the first page view, including this site.")} rows={referrers} detailOnly={analyticsDetailOnly(report)} />
            </div>
            <BreakdownTable title={t("Campaigns")} rows={campaigns} total={report.sampled || report.cumulative || report.trafficAvailable === false ? null : report.totals.pageviews} detailOnly={analyticsDetailOnly(report)} />
          </div>
        );
      }}
    </AnalyticsReportPage>
  );
}
