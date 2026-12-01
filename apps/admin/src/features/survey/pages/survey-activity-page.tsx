import { categoryCountDataset, reportQueryStatus, useReportAgent, type ReportMetric } from "@admin/common/report";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useSearchParams } from "react-router";

import { surveyApi, type SurveyActivityMarks, type SurveyActivityReport } from "@admin/api/modules/survey";
import { AccessPageGuard } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@admin/common/ui/chart";
import { publicRecordHref, useCmsSite, type CmsSite } from "@admin/features/cms/public";
import {
  RankChart,
  RangeControls,
  reportRangeQuery,
  localeLabel,
  shiftDate,
} from "@admin/features/analytics/public";
import { SURVEY_ACTIVITY_MENU_NODE_KEY, surveyMarkLabel, surveyMarks } from "../lib/survey";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const rangeKey = "sitenera.survey.activity.range";

const trendConfig = {
  collections: { label: msg("Collections"), color: "hsl(var(--chart-1))" },
  surveys: { label: "Surveys", color: "hsl(var(--chart-2))" },
} satisfies ChartConfig;

export default function SurveyActivityPage() {
  const { activeSite: site, isLoading, error } = useCmsSite();
  return (
    <AccessPageGuard nodeKey={SURVEY_ACTIVITY_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        {site ? (
          <Report site={site} />
        ) : (
          <>
            <PageHeader title={t("Statistics")} description={t("Submissions, definitions, marks, pages, and languages in this range.")} />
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

const activityMetrics: readonly ReportMetric[] = [
  { id: "submissions", label: msg("Submissions"), unit: { kind: "count" } },
  { id: "definitions", label: msg("Definitions"), unit: { kind: "count" } },
  { id: "collections", label: msg("Collection submissions"), unit: { kind: "count" } },
  { id: "surveys", label: msg("Survey submissions"), unit: { kind: "count" } },
];

function Report({ site }: { site: CmsSite }) {
  const siteId = site.id;
  const timeZone = "UTC";
  const range = useSurveyRange(timeZone);
  const activity = useQuery({
    queryKey: ["survey", "activity", siteId, range.from, range.to],
    queryFn: () => surveyApi.activity({ siteId, from: range.from, to: range.to }),
    enabled: range.ready && range.from <= range.to,
  });
  const data = activity.data;
  useReportAgent({
    id: "survey-activity", source: data, title: msg("Survey activity"),
    scope: { siteId: site.id, range: { from: data?.from ?? range.from, to: data?.to ?? range.to, timeZone: data?.timezone ?? timeZone } },
    status: reportQueryStatus(activity, range.ready && range.from > range.to),
    refreshing: activity.isFetching,
    metrics: activityMetrics, summary: data?.totals ?? {},
    datasets: [
      {
        id: "daily-activity", dimension: { kind: "time", grain: "day", timeZone: data?.timezone ?? timeZone },
        metricIds: ["submissions", "collections", "surveys"],
        rows: (data?.series ?? []).map(({ day, ...values }) => ({ key: day, values })),
      },
      categoryCountDataset("marks", msg("Marks"), "submissions", data ? surveyMarks.map((key) => ({
        key, label: surveyMarkLabel(key), count: data.marks[key],
      })) : [], "Current marks on submissions created in this range."),
      categoryCountDataset("identities", msg("Respondent identities"), "submissions", data ? [
        { key: "member", label: t("Member"), count: data.identities.member },
        { key: "guest", label: t("Guest"), count: data.identities.guest },
        { key: "anonymous", label: t("Anonymous"), count: data.identities.anonymous },
      ] : [], "Submissions by respondent identity."),
      categoryCountDataset("definitions", msg("Definitions"), "submissions", data?.definitions, "Submissions by definition."),
      categoryCountDataset("pages", msg("Pages"), "submissions", data?.pages, "Submissions by page."),
      categoryCountDataset("languages", msg("Languages"), "submissions", data?.locales.map((row) => ({
        ...row, label: row.key === "__other__" ? t("Other") : localeLabel(row.key),
      })), "Submissions by language."),
    ],
  }, { current: range, change: range.setRange, query: reportRangeQuery });
  return (
    <>
      <PageHeader title={t("Statistics")} description={t("Submissions, definitions, marks, pages, and languages in this range.")}>
        <RangeControls from={range.from} to={range.to} timeZone={timeZone} onChange={range.setRange} />
      </PageHeader>
      <div className="w-full space-y-5">
        {range.ready && range.from > range.to ? (
          <p className="text-sm text-destructive">{t("The start date is after the end date.")}</p>
        ) : activity.data ? (
          <ActivityReport report={activity.data} site={site} />
        ) : (
          <div className="text-sm text-muted-foreground">
            {!range.ready || activity.isLoading ? t("Loading report...") : activity.error instanceof Error ? t(activity.error.message) : t("The report is unavailable.")}
          </div>
        )}
      </div>
    </>
  );
}

function ActivityReport({ report, site }: { report: SurveyActivityReport; site: CmsSite }) {
  const totals = report.totals;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label={t("Submissions")} value={formatCompactCount(totals.submissions)} />
        <Metric label={t("Definitions")} value={formatCompactCount(totals.definitions)} />
        <Metric label={t("Collection submissions")} value={formatCompactCount(totals.collections)} />
        <Metric label={t("Survey submissions")} value={formatCompactCount(totals.surveys)} />
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        <MarkSplit title={t("Marks")} description={t("Pending, useful, or spam on submissions in this range.")} marks={report.marks} />
        <Card>
          <CardHeader>
            <CardTitle>{t("Identity")}</CardTitle>
            <CardDescription>{t("Submissions by member, guest, or anonymous identity.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 gap-3">
              <Metric label={t("Member")} value={formatCompactCount(report.identities.member)} />
              <Metric label={t("Guest")} value={formatCompactCount(report.identities.guest)} />
              <Metric label={t("Anonymous")} value={formatCompactCount(report.identities.anonymous)} />
            </div>
          </CardContent>
        </Card>
      </div>
      <Trend report={report} />
      <div className="grid gap-5 xl:grid-cols-2">
        <RankChart title={t("Definitions")} description={t("Submissions by definition.")} rows={bars(report.definitions)} valueLabel="Submissions" />
        <RankChart title={t("Pages")} description={t("Submissions by page.")} rows={pageRows(report.pages, site)} valueLabel="Submissions" pathLabels />
        <div className="xl:col-span-2">
          <RankChart title={t("Languages")} description={t("Submissions by language.")} rows={report.locales.map((row) => ({ key: row.key, label: row.key === "__other__" ? t("Other") : localeLabel(row.key), pageviews: row.count }))} valueLabel="Submissions" />
        </div>
      </div>
    </>
  );
}

function Trend({ report }: { report: SurveyActivityReport }) {
  const data = report.series.map((row) => ({ day: row.day, collections: row.collections, surveys: row.surveys }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Submissions")}</CardTitle>
        <CardDescription>{t("Collection and survey submissions by day in {timezone}.", { timezone: report.timezone })}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={trendConfig} className="aspect-auto h-[280px] w-full">
          <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} tickFormatter={(value: string) => value.slice(5)} />
            <YAxis tickFormatter={formatCompactCount} width={48} tickLine={false} axisLine={false} allowDecimals={false} domain={[0, (max: number) => (max <= 0 ? 1 : max)]} />
            <ChartTooltip content={<ChartTooltipContent valueFormatter={formatCompactCount} indicator="line" />} />
            <Area dataKey="collections" type="monotone" fill="var(--color-collections)" stroke="var(--color-collections)" fillOpacity={0.18} strokeWidth={2} />
            <Area dataKey="surveys" type="monotone" fill="var(--color-surveys)" stroke="var(--color-surveys)" fillOpacity={0.12} strokeWidth={2} />
            <ChartLegend content={<ChartLegendContent />} />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}

function MarkSplit({ title, description, marks }: { title: string; description: string; marks: SurveyActivityMarks }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-3">
          {surveyMarks.map((mark) => <Metric key={mark} label={surveyMarkLabel(mark)} value={formatCompactCount(marks[mark])} />)}
        </div>
      </CardContent>
    </Card>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-4">
      <div className="text-sm text-muted-foreground">{t(label)}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function bars(rows: SurveyActivityReport["definitions"]) {
  return rows.map((row) => ({ key: row.key, label: row.label, pageviews: row.count }));
}

function pageRows(rows: SurveyActivityReport["pages"], site: CmsSite) {
  return rows.map((row) => ({ key: row.key, label: row.label, href: publicPathHref(row.label, site), pageviews: row.count }));
}

function publicPathHref(label: string, site: CmsSite) {
  const path = label.trim();
  if (!path.startsWith("/") || path.startsWith("//")) return undefined;
  try {
    return publicRecordHref(path, site);
  } catch {
    return undefined;
  }
}

function useSurveyRange(timeZone: string) {
  const [params, setParams] = useSearchParams();
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  useEffect(() => {
    if (isDate(from) && isDate(to)) {
      storeRange({ from, to });
      return;
    }
    const stored = readRange();
    const next = stored ?? { from: shiftDate(-6, timeZone), to: shiftDate(0, timeZone) };
    setParams(next, { replace: true });
  }, [from, setParams, timeZone, to]);
  return {
    from,
    to,
    ready: isDate(from) && isDate(to),
    setRange(range: { from: string; to: string }) {
      if (!isDate(range.from) || !isDate(range.to)) return;
      storeRange(range);
      setParams(range);
    },
  };
}

function isDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function readRange() {
  try {
    const raw = sessionStorage.getItem(rangeKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { from?: string; to?: string };
    if (!parsed.from || !parsed.to || !isDate(parsed.from) || !isDate(parsed.to)) return null;
    return { from: parsed.from, to: parsed.to };
  } catch {
    return null;
  }
}

function storeRange(range: { from: string; to: string }) {
  try {
    sessionStorage.setItem(rangeKey, JSON.stringify(range));
  } catch {
    return;
  }
}
