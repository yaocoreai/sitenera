import { analyticsDetailOnly, BreakdownTable, RankChart } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { rankRows } from "../lib/format";
import { t, msg } from "@admin/common/i18n";


export default function AnalyticsFeaturesPage() {
  return (
    <AnalyticsReportPage view="features" title={t("Features")} description={t("Uses of data-analytics-feature. An outcome is appended only for success or failure.")}>
      {(report) => {
        const rows = rankRows(report.features, "text");
        return (
          <div className="space-y-5">
            <RankChart title={t("Feature uses")} description={t("Each name is the feature marker, not an inferred product step.")} rows={rows} valueLabel={msg("Uses")} detailOnly={analyticsDetailOnly(report)} />
            <BreakdownTable title={t("Feature detail")} rows={rows} total={rows.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel={msg("Uses")} detailOnly={analyticsDetailOnly(report)} />
          </div>
        );
      }}
    </AnalyticsReportPage>
  );
}
