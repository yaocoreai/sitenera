import { analyticsDetailOnly, BreakdownTable, RankChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { rankRows } from "../lib/format";
import { t, msg } from "@admin/common/i18n";


export default function AnalyticsActionsPage() {
  return (
    <AnalyticsReportPage view="actions" title={t("Actions")} description={t("Clicks, outbound links, copies, shares, downloads, and video plays recorded on the page.")}>
      {(report) => (
        <div className="space-y-5">
          <div className="grid gap-5 xl:grid-cols-2">
            <RankChart title={t("Clicks")} description={t("data-analytics-action, then aria-label or the text. Otherwise click.")} rows={rankRows(report.clicks, "text")} valueLabel="Clicks" detailOnly={analyticsDetailOnly(report)} />
            <RankChart title={t("Outbound links")} description={t("Another host, or a mailto or tel link. The row is the host or the protocol.")} rows={rankRows(report.externals, "text")} valueLabel="Clicks" detailOnly={analyticsDetailOnly(report)} />
          </div>
          <div className="grid gap-5 xl:grid-cols-2">
            <RankChart title={t("Downloads")} description={t("Clicks on common file types.")} rows={rankRows(report.downloads, "text")} valueLabel="Downloads" detailOnly={analyticsDetailOnly(report)} />
            <RankChart title={t("Video plays")} description={t("The first play on a media element.")} rows={rankRows(report.videos, "text")} valueLabel={msg("Plays")} detailOnly={analyticsDetailOnly(report)} />
          </div>
          <div className="grid gap-5 xl:grid-cols-2">
            <BreakdownTable title={t("Copies")} rows={rankRows(report.copies, "text")} total={report.copies.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel="Events" detailOnly={analyticsDetailOnly(report)} />
            <BreakdownTable title={t("Shares")} rows={rankRows(report.shares, "text")} total={report.shares.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel="Events" detailOnly={analyticsDetailOnly(report)} />
          </div>
        </div>
      )}
    </AnalyticsReportPage>
  );
}
