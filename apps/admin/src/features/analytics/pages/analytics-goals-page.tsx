import { analyticsDetailOnly, BreakdownTable, RankChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { rankRows } from "../lib/format";
import { t } from "@admin/common/i18n";


export default function AnalyticsGoalsPage() {
  return (
    <AnalyticsReportPage view="goals" title={t("Goals")} description={t("Successful surveys, other form submit events, and elements marked data-analytics-conversion.")}>
      {(report) => {
        const rows = rankRows(report.conversions, "text");
        const total = rows.reduce((sum, row) => sum + row.pageviews, 0);
        return (
          <div className="space-y-5">
            <RankChart title={t("Conversions")} description={t("Each row is one recorded action.")} rows={rows} valueLabel="Conversions" detailOnly={analyticsDetailOnly(report)} />
            <BreakdownTable title={t("Conversion detail")} rows={rows} total={total} valueLabel="Conversions" detailOnly={analyticsDetailOnly(report)} />
          </div>
        );
      }}
    </AnalyticsReportPage>
  );
}
