import { useQuery } from "@tanstack/react-query";
import { type ReactNode } from "react";

import { AccessPageGuard } from "@admin/common/access";
import { AppReport, reportDateRangeMaxDays, reportQueryStatus } from "@admin/common/report";
import { analyticsViewReport, type AnalyticsView } from "../lib/view-report";
import { trafficReport, reportRangeQuery } from "../lib/report";
import { PageHeader } from "@admin/common/shell/page-header";
import { Badge } from "@admin/common/ui/badge";
import { type AnalyticsOverview } from "@admin/api/modules/analytics";
import { useCmsSite } from "@admin/features/cms/public";
import { RangeControls, useAnalyticsRange } from "./analytics-range";
import { analyticsOverviewQueryOptions, analyticsSettingsQueryOptions } from "../lib/overview-query";
import { translateAnalyticsNote } from "../lib/note";
import { t, msg } from "@admin/common/i18n";

const menuKey = "cms-analytics";

export function AnalyticsReportPage({
  title,
  view = "overview",
  description,
  children,
}: {
  title: string;
  view?: AnalyticsView;
  description: string;
  children: (report: AnalyticsOverview) => ReactNode;
}) {
  const { activeSite: site, isLoading, error } = useCmsSite();
  return (
    <AccessPageGuard nodeKey={menuKey}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        {site ? (
          <ReportBody siteId={site.id} view={view} title={title} description={description}>
            {children}
          </ReportBody>
        ) : (
          <>
            <PageHeader title={title} description={description} />
            <div className="w-full">
              <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
                {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
              </div>
            </div>
          </>
        )}
      </div>
    </AccessPageGuard>
  );
}

function ReportBody({
  siteId,
  view,
  title,
  description,
  children,
}: {
  siteId: string;
  view: AnalyticsView;
  title: string;
  description: string;
  children: (report: AnalyticsOverview) => ReactNode;
}) {
  const settings = useQuery(analyticsSettingsQueryOptions(siteId));
  const timeZone = settings.data?.timezone ?? "UTC";
  const range = useAnalyticsRange(Boolean(settings.data), timeZone);
  const overview = useQuery({
    ...analyticsOverviewQueryOptions(siteId, range.from, range.to, timeZone),
    enabled: Boolean(settings.data) && range.ready && range.from <= range.to,
  });
  const status = reportQueryStatus(settings.isError ? settings : overview, range.ready && range.from > range.to);
  const base = trafficReport({ siteId, from: range.from, to: range.to, timeZone }, overview.data, status, overview.isFetching, overview.dataUpdatedAt);
  return (
    <AppReport report={{ ...analyticsViewReport(base, view, overview.data), title }}
      dateControl={{ current: range, maxDays: reportDateRangeMaxDays, change: range.setRange, query: reportRangeQuery }}>
      <PageHeader title={title} description={description}>
        {settings.data && <RangeControls
          from={range.from}
          to={range.to}
          timeZone={timeZone}
          onChange={range.setRange}
        />}
      </PageHeader>
      <div className="w-full space-y-5">
        {range.ready && range.from > range.to ? <p className="text-sm text-destructive">{t("The start date is after the end date.")}</p> : null}
        {overview.error instanceof Error && overview.data ? <p className="text-sm text-destructive">{t(overview.error.message)}</p> : null}
        {overview.data ? (
          <>
            <AnalyticsReportMarks report={overview.data} />
            {children(overview.data)}
          </>
        ) : (
          <div className="text-sm text-muted-foreground">
            {settings.isPending || overview.isLoading ? t("Loading report...") : settings.error instanceof Error ? t(settings.error.message) : overview.error instanceof Error ? t(overview.error.message) : t("The report is unavailable.")}
          </div>
        )}
      </div>
    </AppReport>
  );
}

export function AnalyticsReportMarks({ report }: { report: AnalyticsOverview }) {
  const marks = [
    report.sampled ? msg("Sampled") : "",
    report.scope === "rollup" ? msg("Daily totals") : report.scope === "mixed" ? msg("Daily totals plus live") : report.cumulative ? msg("Includes daily totals") : "",
    report.usersAvailable ? "" : msg("Unique users unavailable"),
  ].filter(Boolean);
  if (!marks.length && !report.note) return null;
  return (
    <div className="space-y-2">
      {marks.length ? (
        <div className="flex flex-wrap gap-2">
          {marks.map((mark) => <Badge key={mark} variant="outline">{t(mark)}</Badge>)}
        </div>
      ) : null}
      {report.note ? <p className="text-sm text-muted-foreground">{translateAnalyticsNote(report.note, report.countriesIncludeArchive)}</p> : null}
    </div>
  );
}
