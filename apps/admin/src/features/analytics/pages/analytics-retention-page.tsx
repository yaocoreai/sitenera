import { analyticsDetailMessage, analyticsDetailOnly, BreakdownTable, MetricGrid } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { formatPercent, rankRows } from "../lib/format";
import { Card, CardContent, CardHeader, CardTitle } from "@admin/common/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@admin/common/ui/table";
import { translateAnalyticsNote } from "../lib/note";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

export default function AnalyticsRetentionPage() {
  return (
    <AnalyticsReportPage view="retention" title={t("Retention")} description={t("New and returning visitors, active users, and return gaps inside the 90-day detail.")}>
      {(report) => (
        <div className="space-y-5">
          <MetricGrid report={report} />
          <div className="grid gap-5 xl:grid-cols-2">
            <BreakdownTable title={t("Days active")} rows={rankRows(report.retention.frequency, "frequency")} total={report.retention.frequency.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel={msg("Visitors")} detailOnly={analyticsDetailOnly(report)} />
            <BreakdownTable title={t("Longest consecutive days")} rows={rankRows(report.retention.streaks, "frequency")} total={report.retention.streaks.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel={msg("Visitors")} detailOnly={analyticsDetailOnly(report)} />
            <div className="xl:col-span-2">
              <BreakdownTable title={t("Gap between visits")} rows={rankRows(report.retention.gaps, "frequency")} total={report.retention.gaps.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel={msg("Gaps")} detailOnly={analyticsDetailOnly(report)} />
            </div>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>{t("Cohorts")}</CardTitle>
            </CardHeader>
            <CardContent>
              {report.retention.note ? <p className="mb-3 text-sm text-muted-foreground">{translateAnalyticsNote(report.retention.note)}</p> : null}
              {report.retention.cohorts.length ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Day")}</TableHead>
                      <TableHead className="text-right">{t("Users")}</TableHead>
                      <TableHead className="text-right">{t("Next day")}</TableHead>
                      <TableHead className="text-right">{t("Day 7")}</TableHead>
                      <TableHead className="text-right">{t("Day 30")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.retention.cohorts.map((row) => (
                      <TableRow key={row.day}>
                        <TableCell>{row.day}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatCompactCount(row.users)}</TableCell>
                        <TableCell className="text-right tabular-nums">{rate(row.day1, row.users)}</TableCell>
                        <TableCell className="text-right tabular-nums">{rate(row.day7, row.users)}</TableCell>
                        <TableCell className="text-right tabular-nums">{rate(row.day30, row.users)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : <p className="text-sm text-muted-foreground">{t(analyticsDetailMessage(report) ?? msg("No cohort rows for this range."))}</p>}
            </CardContent>
          </Card>
        </div>
      )}
    </AnalyticsReportPage>
  );
}

function rate(returned: number | null, users: number) {
  if (returned == null) return "—";
  if (users <= 0) return "0";
  return `${formatCompactCount(returned)} (${formatPercent(returned, users)})`;
}
