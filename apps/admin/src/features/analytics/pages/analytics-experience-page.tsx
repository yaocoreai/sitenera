import { analyticsDetailMessage, analyticsDetailOnly, BreakdownTable, ChartEmpty } from "../components/analytics-charts";
import { AnalyticsReportPage } from "../components/analytics-frame";
import { formatDecimal } from "../lib/format";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@admin/common/ui/table";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const vitalLabels: Record<string, string> = {
  load: msg("Load (ms)"),
  lcp: msg("Largest content (ms)"),
  cls: msg("Legacy layout shift (thousandths)"),
  "cls-window": msg("Layout shift (thousandths)"),
  inp: msg("Longest observed interaction (ms)"),
};

export default function AnalyticsExperiencePage() {
  return (
    <AnalyticsReportPage view="experience" title={t("Experience")} description={t("Load time, largest content, layout shift, observed interaction latency, JavaScript errors, and the document status.")}>
      {(report) => (
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>{t("Page experience")}</CardTitle>
              <CardDescription>{t("Averages use reported browser measurements. Observed interaction latency includes events of at least 40 ms. Layout shift is stored in thousandths.")}</CardDescription>
            </CardHeader>
            <CardContent>
              {report.vitals.length ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Metric")}</TableHead>
                      <TableHead className="text-right">{t("Samples")}</TableHead>
                      <TableHead className="text-right">{t("Average")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.vitals.map((row) => (
                      <TableRow key={row.key}>
                        <TableCell>{t(vitalLabels[row.key] ?? row.key)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatCompactCount(row.pageviews)}</TableCell>
                        <TableCell className="text-right tabular-nums">{row.pageviews > 0 ? formatDecimal(row.metric / row.pageviews) : "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : <ChartEmpty description={analyticsDetailMessage(report)} />}
            </CardContent>
          </Card>
          <BreakdownTable title={t("Errors")} rows={report.errors.map((row) => ({ key: row.key, label: row.key, pageviews: row.pageviews }))} total={report.errors.reduce((sum, row) => sum + row.pageviews, 0)} valueLabel="Errors" detailOnly={analyticsDetailOnly(report)} />
        </div>
      )}
    </AnalyticsReportPage>
  );
}