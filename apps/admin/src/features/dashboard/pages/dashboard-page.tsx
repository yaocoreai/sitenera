import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import { Card, CardContent } from "@admin/common/ui/card";
import { Button } from "@admin/common/ui/button";
import { Skeleton } from "@admin/common/ui/skeleton";

import { cmsApi } from "@admin/api/modules/cms";
import { AccessPageGuard } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { siteModulesQueryOptions, themeListQueryOptions, useCmsSite } from "@admin/features/cms/public";
import {
  AnalyticsReportMarks,
  RangeControls,
  useAnalyticsRange,
  TrafficReportViews,
  trafficReport,
  analyticsViewReport,
  reportRangeQuery,
  analyticsOverviewQueryOptions,
  analyticsSettingsQueryOptions,
  shiftDate,
} from "@admin/features/analytics/public";
import { AppReport, MetricGrid, reportDateRangeMaxDays, reportQueryStatus, type ReportData, type ReportMetric } from "@admin/common/report";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

export default function DashboardPage() {
  const { activeSite: site, isLoading, error } = useCmsSite();
  return (
    <AccessPageGuard nodeKey="dashboard">
      <div className="flex w-full min-w-0 flex-col gap-5">
        {!site ? (
          <>
            <PageHeader title={t("Dashboard")} description={t("Your site content and visitor activity at a glance.")} />
            <div className="w-full">
              <p className="text-sm text-muted-foreground">
                {isLoading ? t("Loading site...") : error ? t("Failed to load the site.") : t("Site could not be loaded")}
              </p>
            </div>
          </>
        ) : (
          <DashboardSite site={site} />
        )}
      </div>
    </AccessPageGuard>
  );
}

function DashboardSite({ site }: { site: NonNullable<ReturnType<typeof useCmsSite>["activeSite"]> }) {
  const settings = useQuery(analyticsSettingsQueryOptions(site.id));
  const timeZone = settings.data?.timezone ?? "UTC";
  const range = useAnalyticsRange(Boolean(settings.data), timeZone, true);
  return (
    <>
      <PageHeader title={t("Dashboard")} description={t("Your site content and visitor activity at a glance.")}>
        {settings.data && <RangeControls from={range.from} to={range.to} timeZone={timeZone} rollingDays={range.rollingDays} onChange={range.setRange} />}
      </PageHeader>
      <div className="w-full space-y-5">
        <Inventory siteId={site.id} domains={site.domains.length} locales={site.supportedLocales.length} />
        {settings.data
          ? <Traffic siteId={site.id} from={range.from} to={range.to} timeZone={timeZone} enabled={range.ready} changeRange={range.setRange} />
          : settings.isError
            ? <Button variant="outline" size="sm" onClick={() => void settings.refetch()}>{t("Retry")}</Button>
            : <Skeleton className="h-48 w-full" />}
      </div>
    </>
  );
}

const dashboardCountFreshMs = 5 * 60_000;
const dashboardTrafficRefreshMs = 5 * 60_000;

function Inventory({
  siteId,
  domains,
  locales,
}: {
  siteId: string;
  domains: number;
  locales: number;
}) {
  const modules = useQuery(siteModulesQueryOptions(siteId));
  const themes = useQuery(themeListQueryOptions(siteId));
  const inventory = useQuery({
    queryKey: ["dashboard", "inventory", siteId],
    queryFn: () => loadRedirectCount(siteId),
    staleTime: dashboardCountFreshMs,
  });
  const assets = useQuery({
    queryKey: ["dashboard", "assets", siteId],
    queryFn: () => loadAssetCount(siteId),
    staleTime: dashboardCountFreshMs,
  });
  const summary = {
    domains, locales, modules: modules.data?.length ?? null, redirects: inventory.data?.redirects ?? null,
    themes: themeCount(themes.data) ?? null, assets: assets.data ?? null,
  };
  const queries = [modules, themes, inventory, assets];
  const status = queries.some((query) => query.isError) ? "error" : queries.some((query) => query.isLoading) ? "loading" : "ready";
  const report: ReportData = {
    id: "site-inventory", title: msg("Site content"), scope: { siteId }, status,
    refreshing: queries.some((query) => query.isFetching), metrics: inventoryMetrics, summary, datasets: [],
  };
  return (
    <AppReport report={report}>
    <div className="@container space-y-3">
      <h2 className="text-sm font-semibold">{t("Site content")}</h2>
      <MetricGrid metricIds={inventoryMetrics.map(({ id }) => id)} className="grid-cols-2 gap-3 @min-[40rem]:grid-cols-3 @min-[64rem]:grid-cols-6"
        links={inventoryLinks} hints={{ modules: entriesHint(modules.data?.reduce((sum, item) => sum + item.entryCount, 0)) }}
        pendingIds={[modules.isLoading && "modules", themes.isLoading && "themes", inventory.isLoading && "redirects", assets.isLoading && "assets"].filter((id): id is string => Boolean(id))} />
      {modules.isError || themes.isError || inventory.isError || assets.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <p className="text-destructive">{modules.isError || themes.isError || inventory.isError ? t("Some content counts could not be loaded.") : t("The asset count could not be loaded.")}</p>
          <Button variant="outline" size="sm" onClick={() => {
            if (modules.isError) void modules.refetch();
            if (themes.isError) void themes.refetch();
            if (inventory.isError) void inventory.refetch();
            if (assets.isError) void assets.refetch();
          }} disabled={modules.isFetching || themes.isFetching || inventory.isFetching || assets.isFetching}>{t("Retry")}</Button>
        </div>
      ) : null}
    </div>
    </AppReport>
  );
}

const inventoryMetrics: readonly ReportMetric[] = [
  { id: "domains", label: msg("Domains"), unit: { kind: "count" } },
  { id: "locales", label: msg("Locales"), unit: { kind: "count" } },
  { id: "modules", label: msg("Modules"), unit: { kind: "count" } },
  { id: "redirects", label: msg("Redirects"), unit: { kind: "count" } },
  { id: "themes", label: msg("Themes"), unit: { kind: "count" } },
  { id: "assets", label: msg("Assets"), unit: { kind: "count" } },
];

const inventoryLinks = {
  domains: "/cms/domains", locales: "/cms/sites?view=settings", modules: "/cms/modules",
  redirects: "/cms/redirects", themes: "/cms/themes", assets: "/cms/assets",
};

function Traffic({ siteId, from, to, timeZone, enabled, changeRange }: {
  siteId: string;
  from: string;
  to: string;
  timeZone: string;
  enabled: boolean;
  changeRange: (range: { from: string; to: string }) => void;
}) {
  const invalidRange = enabled && from > to;
  const includesToday = () => {
    const today = shiftDate(0, timeZone);
    return from <= today && today <= to;
  };
  const overview = useQuery({
    ...analyticsOverviewQueryOptions(siteId, from, to, timeZone),
    enabled: enabled && !invalidRange,
    refetchInterval: () => includesToday() ? dashboardTrafficRefreshMs : false,
    refetchIntervalInBackground: false,
  });
  const { dataUpdatedAt, refetch } = overview;
  useEffect(() => {
    if (!enabled || invalidRange) return;
    const refresh = () => {
      const today = shiftDate(0, timeZone);
      if (document.visibilityState === "visible" && from <= today && today <= to
        && Date.now() - dataUpdatedAt >= dashboardTrafficRefreshMs) {
        void refetch({ cancelRefetch: false });
      }
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [dataUpdatedAt, enabled, from, invalidRange, refetch, timeZone, to]);
  const status = reportQueryStatus(overview, invalidRange);
  return <AppReport report={analyticsViewReport(trafficReport({ siteId, from, to, timeZone }, overview.data, status, overview.isFetching, overview.dataUpdatedAt), "overview", overview.data)}
    dateControl={{ current: { from, to }, maxDays: reportDateRangeMaxDays, change: changeRange, query: reportRangeQuery }}>
    {invalidRange ? <p className="text-sm text-destructive">{t("The start date is after the end date.")}</p> : overview.data ? <div className="space-y-5">
      {overview.error instanceof Error && <p className="text-sm text-destructive">{t(overview.error.message)}</p>}
      <AnalyticsReportMarks report={overview.data} />
      <h2 className="text-sm font-semibold">{t("Visitor activity")}</h2>
      <TrafficReportViews report={overview.data} />
    </div> : <Card>
      <CardContent role={overview.isError ? "alert" : "status"} className="space-y-3">
        <p className="text-sm text-muted-foreground">{status === "loading" ? t("Loading traffic...") : t("Traffic could not be loaded.")}</p>
        {status === "loading" ? <Skeleton className="h-48 w-full" /> :
          <Button variant="outline" size="sm" onClick={() => void overview.refetch()} disabled={overview.isFetching}>{t("Retry")}</Button>}
      </CardContent>
    </Card>}
  </AppReport>;
}

async function loadRedirectCount(siteId: string) {
  const redirects = await cmsApi.redirect.list({ siteId, page: 1, pageSize: 1 });
  return { redirects: redirects.total };
}

function themeCount(themes: { items?: readonly unknown[]; total?: number } | undefined) {
  if (!themes) return undefined;
  return themes.total ?? themes.items?.length ?? 0;
}

async function loadAssetCount(siteId: string) {
  const result = await cmsApi.asset.source.count({ siteId });
  const total = result?.total;
  if (typeof total !== "number" || !Number.isFinite(total)) throw new Error(msg("Asset total is unavailable."));
  return total;
}

function entriesHint(count: number | undefined) {
  if (count == null) return undefined;
  const formatted = formatCompactCount(count);
  return t(count === 1 ? "{count} entry" : "{count} entries", { count: formatted });
}
