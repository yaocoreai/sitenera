import { categoryCountDataset, reportQueryStatus, useReportAgent, type ReportMetric } from "@admin/common/report";
import { useEffect, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useSearchParams } from "react-router";

import { commentApi, type CommentActivityReport } from "@admin/api/modules/comment";
import { AccessPageGuard } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@admin/common/ui/chart";
import { publicRecordHref, useCmsSite, type CmsSite } from "@admin/features/cms/public";
import {
  RankChart,
  RangeControls,
  reportRangeQuery,
  shiftDate,
} from "@admin/features/analytics/public";
import { COMMENT_ACTIVITY_MENU_NODE_KEY, commentMarkLabel, commentMarks, toErrorMessage } from "../lib/comment-admin";
import { msg, t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const rangeKey = "sitenera.comment.activity.range";

const trendConfig = {
  comments: { label: "Comments", color: "hsl(var(--chart-1))" },
  replies: { label: "Replies", color: "hsl(var(--chart-2))" },
} satisfies ChartConfig;

const authorLabels = [
  ["anonymous", "Anonymous"],
  ["guest", "Guest"],
  ["member", "Member"],
  ["admin", "Admin"],
] as const;

const stateLabels = [
  ["visible", "Visible"],
  ["hidden", "Hidden"],
  ["deleted", "Removed"],
] as const;

export default function CommentActivityPage() {
  const { activeSite: site, isLoading, error } = useCmsSite();
  return (
    <AccessPageGuard nodeKey={COMMENT_ACTIVITY_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        {site ? (
          <Report site={site} />
        ) : (
          <>
            <PageHeader title={t("Statistics")} description={t("Comments and replies created across the current Service in the selected range.")} />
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
  { id: "comments", label: msg("Comments"), unit: { kind: "count" } },
  { id: "replies", label: msg("Replies"), unit: { kind: "count" } },
  { id: "threads", label: msg("Discussions"), unit: { kind: "count" } },
];

function Report({ site }: { site: CmsSite }) {
  const timeZone = "UTC";
  const range = useCommentRange(timeZone);
  const activity = useQuery({
    queryKey: ["comment", "activity", range.from, range.to, timeZone],
    queryFn: () => commentApi.activity({ from: range.from, to: range.to, timeZone }),
    enabled: range.ready && range.from <= range.to,
  });
  const data = activity.data;
  useReportAgent({
    id: "comment-activity", source: data, title: msg("Comment activity"),
    scope: { range: { from: data?.from ?? range.from, to: data?.to ?? range.to, timeZone: data?.timezone ?? timeZone } },
    status: reportQueryStatus(activity, range.ready && range.from > range.to),
    refreshing: activity.isFetching,
    notes: ["This report covers the comment records in the current Service. The selected site is used to display target links."],
    metrics: activityMetrics, summary: data?.totals ?? {},
    datasets: [
      {
        id: "daily-activity", dimension: { kind: "time", grain: "day", timeZone: data?.timezone ?? timeZone },
        metricIds: ["comments", "replies"],
        rows: (data?.series ?? []).map(({ day, ...values }) => ({ key: day, values })),
      },
      categoryCountDataset("marks", msg("Marks"), "comments", data ? commentMarks.map((key) => ({
        key, label: commentMarkLabel(key), count: data.marks[key],
      })) : [], "Current marks on comments created in this range."),
      categoryCountDataset("visibility", msg("Visibility"), "comments", data ? stateLabels.map(([key, label]) => ({
        key, label: t(label), count: data.states[key],
      })) : [], "Current visibility of comments created in this range."),
      categoryCountDataset("authors", msg("Authors"), "comments", data ? authorLabels.map(([key, label]) => ({
        key, label: t(label), count: data.authors[key],
      })) : [], "Comments created in this range, grouped by author type."),
      categoryCountDataset("associations", msg("Associations"), "comments", data?.targets, "Comments created in this range, grouped by target association."),
    ],
  }, { current: range, change: range.setRange, query: reportRangeQuery });
  return (
    <>
      <PageHeader title={t("Statistics")} description={t("Comments and replies created across the current Service in the selected range.")}>
        <RangeControls from={range.from} to={range.to} timeZone={timeZone} onChange={range.setRange} />
      </PageHeader>
      <div className="w-full space-y-5">
        {range.ready && range.from > range.to ? <p className="text-sm text-destructive">{t("The start date is after the end date.")}</p> : activity.data ? <ActivityReport report={activity.data} site={site} /> : (
          <div className="text-sm text-muted-foreground">
            {activity.isLoading || !range.ready ? t("Loading report...") : toErrorMessage(activity.error, "The report is unavailable.")}
          </div>
        )}
      </div>
    </>
  );
}

function ActivityReport({ report, site }: { report: CommentActivityReport; site: CmsSite }) {
  const totals = report.totals;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Metric label={t("Comments")} value={formatCompactCount(totals.comments)} />
        <Metric label={t("Replies")} value={formatCompactCount(totals.replies)} />
        <Metric label={t("Discussions")} value={formatCompactCount(totals.threads)} />
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        <Split title={t("Marks")} description={t("Pending, useful, or spam on comments created in this range.")}>
          {commentMarks.map((mark) => <Metric key={mark} label={commentMarkLabel(mark)} value={formatCompactCount(report.marks[mark])} />)}
        </Split>
        <Split title={t("Visibility")} description={t("Visible, hidden, or removed comments created in this range.")}>
          {stateLabels.map(([key, label]) => <Metric key={key} label={label} value={formatCompactCount(report.states[key])} />)}
        </Split>
      </div>
      <Split title={t("Authors")} description={t("Who posted the comments created in this range.")} columns={4}>
        {authorLabels.map(([key, label]) => <Metric key={key} label={label} value={formatCompactCount(report.authors[key])} />)}
      </Split>
      <Trend report={report} />
      <RankChart
        title={t("Associations")}
        description={t("Comments by site or module entry.")}
        rows={report.targets.map((row) => ({ key: row.key, label: row.label, href: row.href ? publicPathHref(row.href, site) : undefined, pageviews: row.count }))}
        valueLabel="Comments"
        pathLabels
      />
    </>
  );
}

function Trend({ report }: { report: CommentActivityReport }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Comments and replies")}</CardTitle>
        <CardDescription>{t("By day in {timezone}.", { timezone: report.timezone })}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={trendConfig} className="aspect-auto h-[280px] w-full">
          <AreaChart data={report.series} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} tickFormatter={(value: string) => value.slice(5)} />
            <YAxis tickFormatter={formatCompactCount} width={48} tickLine={false} axisLine={false} allowDecimals={false} domain={[0, (max: number) => (max <= 0 ? 1 : max)]} />
            <ChartTooltip content={<ChartTooltipContent valueFormatter={formatCompactCount} indicator="line" />} />
            <Area dataKey="comments" type="monotone" fill="var(--color-comments)" stroke="var(--color-comments)" fillOpacity={0.18} strokeWidth={2} />
            <Area dataKey="replies" type="monotone" fill="var(--color-replies)" stroke="var(--color-replies)" fillOpacity={0.12} strokeWidth={2} />
            <ChartLegend content={<ChartLegendContent />} />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}

function Split({
  title,
  description,
  columns = 3,
  children,
}: {
  title: string;
  description: string;
  columns?: 3 | 4;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className={columns === 4 ? "grid grid-cols-2 gap-3 sm:grid-cols-4" : "grid grid-cols-3 gap-3"}>
          {children}
        </div>
      </CardContent>
    </Card>
  );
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

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-4">
      <div className="text-sm text-muted-foreground">{t(label)}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function useCommentRange(timeZone: string) {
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
