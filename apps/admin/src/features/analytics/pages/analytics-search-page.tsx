import { analyticsDetailOnly, BreakdownTable, RankChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { rankRows } from "../lib/format";
import { t } from "@admin/common/i18n";


export default function AnalyticsSearchPage() {
  return (
    <AnalyticsReportPage view="search" title={t("Site search")} description={t("Search queries. Empty results and clicks are recorded only when the page marks them.")}>
      {(report) => (
        <div className="space-y-5">
          <div className="grid gap-5 xl:grid-cols-2">
            <RankChart title={t("Search terms")} description={t("The text submitted in the search field.")} rows={rankRows(report.searches, "text")} valueLabel="Searches" detailOnly={analyticsDetailOnly(report)} />
            <RankChart title={t("Searches with no results")} description={t("Each row is the query. Any element with data-analytics-search-empty marks the search.")} rows={rankRows(report.searchMisses, "text")} valueLabel="Searches" detailOnly={analyticsDetailOnly(report)} />
          </div>
          <BreakdownTable title={t("Result clicks")} rows={rankRows(report.searchClicks, "text")} total={report.searchClicks.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel="Clicks" detailOnly={analyticsDetailOnly(report)} />
        </div>
      )}
    </AnalyticsReportPage>
  );
}
