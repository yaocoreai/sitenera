import type { AnalyticsOverview } from "@admin/api/modules/analytics";
import { t } from "@admin/common/i18n";
import { reportPath } from "../lib/format";
import { useAnalyticsPageRows } from "../lib/page-paths";
import { analyticsTopPagesLimit } from "../lib/report";
import { RankChart } from "./analytics-charts";

export function AnalyticsTopPages({ report }: { report: Pick<AnalyticsOverview, "from" | "to" | "pages"> }) {
  const pages = useAnalyticsPageRows(report.pages.slice(0, analyticsTopPagesLimit));
  return (
    <RankChart
      title={t("Top pages")}
      description={t("Your eight most viewed pages.")}
      href={reportPath("/cms/analytics/pages", report)}
      rows={pages.rows}
      pathLabels
      pending={pages.pending}
    />
  );
}
