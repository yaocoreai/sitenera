import { categoryCountDataset, reportQueryStatus, useReportAgent, type ReportMetric } from "@admin/common/report";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useSearchParams } from "react-router";

import { chatApi, type ChatActivityMarks, type ChatActivityReport } from "@admin/api/modules/chat";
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
import { CHAT_ACTIVITY_MENU_NODE_KEY, chatMarkLabel, chatMarks } from "../lib/chat";
import { t, msg } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const rangeKey = "sitenera.chat.activity.range";

const trendConfig = {
  opens: { label: "Opens", color: "hsl(var(--chart-1))" },
  conversations: { label: "Conversations", color: "hsl(var(--chart-2))" },
} satisfies ChartConfig;

export default function ChatActivityPage() {
  const { activeSite: site, isLoading, error } = useCmsSite();
  return (
    <AccessPageGuard nodeKey={CHAT_ACTIVITY_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        {site ? (
          <Report site={site} />
        ) : (
          <>
            <PageHeader title={t("Statistics")} description={t("Opens, conversations, cards, searches, and submissions.")} />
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
  { id: "keywordUses", label: msg("Uses"), unit: { kind: "count" } },
  { id: "opens", label: msg("Opens"), unit: { kind: "count" } },
  { id: "conversations", label: msg("Conversations"), unit: { kind: "count" } },
  { id: "questions", label: msg("Visitor messages"), unit: { kind: "count" } },
  { id: "cards", label: msg("Cards"), unit: { kind: "count" } },
  { id: "submissions", label: msg("Submissions"), unit: { kind: "count" } },
  { id: "searches", label: msg("Searches"), unit: { kind: "count" } },
  { id: "emptySearches", label: msg("Searches with no results"), unit: { kind: "count" } },
  { id: "failures", label: msg("Reply failures"), unit: { kind: "count" } },
];

function Report({ site }: { site: CmsSite }) {
  const siteId = site.id;
  const timeZone = "UTC";
  const range = useChatRange(timeZone);
  const activity = useQuery({
    queryKey: ["chat", "activity", siteId, range.from, range.to],
    queryFn: () => chatApi.activity({ siteId, from: range.from, to: range.to }),
    enabled: range.ready && range.from <= range.to,
  });
  const data = activity.data;
  useReportAgent({
    id: "chat-activity", source: data, title: msg("Chat activity"),
    scope: { siteId: site.id, range: { from: data?.from ?? range.from, to: data?.to ?? range.to, timeZone: data?.timezone ?? timeZone } },
    status: reportQueryStatus(activity, range.ready && range.from > range.to),
    refreshing: activity.isFetching,
    notes: [
      ...(data?.sampled ? ["Sampled data."] : []),
      ...(data?.unavailable ? ["Some chat telemetry is unavailable. Totals can include stored values and may be incomplete."] : []),
    ],
    metrics: activityMetrics, summary: data?.totals ?? {},
    datasets: [
      {
        id: "daily-activity", dimension: { kind: "time", grain: "day", timeZone: data?.timezone ?? timeZone },
        metricIds: ["opens", "conversations", "questions", "cards", "submissions", "searches", "emptySearches", "failures"],
        rows: (data?.series ?? []).map(({ day, ...values }) => ({ key: day, values })),
      },
      categoryCountDataset("conversation-marks", msg("Conversation marks"), "conversations", data ? chatMarks.map((key) => ({
        key, label: chatMarkLabel(key), count: data.conversationMarks[key],
      })) : [], "Current marks on conversations created in this range."),
      categoryCountDataset("submission-marks", msg("Submission marks"), "submissions", data ? chatMarks.map((key) => ({
        key, label: chatMarkLabel(key), count: data.submissionMarks[key],
      })) : [], "Current marks on submissions created in this range, based on stored records."),
      categoryCountDataset("pages", msg("Pages"), "opens", data?.pages, "Opens by page."),
      categoryCountDataset("languages", msg("Languages"), "opens", data?.locales.map((row) => ({
        ...row, label: row.key === "__other__" ? t("Other") : localeLabel(row.key),
      })), "Opens by language."),
      categoryCountDataset("cards", msg("Cards"), "cards", data?.cards, "Displayed cards, grouped by library keyword."),
      categoryCountDataset("submissions", msg("Submissions"), "submissions", data?.submissions, "Choice and form submissions, grouped by library keyword."),
      categoryCountDataset("keyword-uses", msg("Keywords"), "keywordUses", data?.keywords, "One search can count more than one keyword."),
    ],
  }, { current: range, change: range.setRange, query: reportRangeQuery });
  return (
    <>
      <PageHeader title={t("Statistics")} description={t("Opens, conversations, cards, searches, and submissions. Detail is kept for 90 days.")}>
        <RangeControls from={range.from} to={range.to} timeZone={timeZone} onChange={range.setRange} />
      </PageHeader>
      <div className="w-full space-y-5">
        {range.ready && range.from > range.to ? <p className="text-sm text-destructive">{t("The start date is after the end date.")}</p> : null}
        {activity.data?.unavailable && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("Some chat telemetry is unavailable. Totals can include stored values and may be incomplete.")}
          </p>
        )}
        {activity.data ? <ActivityReport report={activity.data} site={site} /> : (
          <div className="text-sm text-muted-foreground">
            {activity.isLoading ? t("Loading report...") : activity.error instanceof Error ? t(activity.error.message) : t("The report is unavailable.")}
          </div>
        )}
      </div>
    </>
  );
}

function ActivityReport({ report, site }: { report: ChatActivityReport; site: CmsSite }) {
  const totals = report.totals;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label={t("Opens")} value={formatCompactCount(totals.opens)} />
        <Metric label={t("Conversations")} value={formatCompactCount(totals.conversations)} />
        <Metric label={t("Visitor messages")} value={formatCompactCount(totals.questions)} />
        <Metric label={t("Cards")} value={formatCompactCount(totals.cards)} />
        <Metric label={t("Submissions")} value={formatCompactCount(totals.submissions)} />
        <Metric label={t("Searches")} value={formatCompactCount(totals.searches)} />
        <Metric label={t("Searches with no results")} value={formatCompactCount(totals.emptySearches)} />
        <Metric label={t("Reply failures")} value={formatCompactCount(totals.failures)} />
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        <MarkSplit title={t("Conversation marks")} description={t("Pending, useful, or spam on conversations created in this range.")} marks={report.conversationMarks} />
        <MarkSplit title={t("Submission marks")} description={t("Pending, useful, or spam on submissions created in this range.")} marks={report.submissionMarks} />
      </div>
      <Trend report={report} />
      <div className="grid gap-5 xl:grid-cols-2">
        <RankChart title={t("Pages")} description={t("Opens by page.")} rows={pageRows(report.pages, site)} valueLabel="Opens" pathLabels />
        <RankChart title={t("Languages")} description={t("Opens by language.")} rows={report.locales.map((row) => ({ key: row.key, label: row.key === "__other__" ? t("Other") : localeLabel(row.key), pageviews: row.count }))} valueLabel="Opens" />
        <RankChart title={t("Cards")} description={t("Cards shown, by the library keyword.")} rows={bars(report.cards)} valueLabel="Cards" />
        <RankChart title={t("Submissions")} description={t("Choice and form submissions, by the library keyword.")} rows={bars(report.submissions)} valueLabel="Submissions" />
        <div className="xl:col-span-2">
          <RankChart title={t("Keywords")} description={t("Keyword uses. One search can count more than one keyword.")} rows={bars(report.keywords)} valueLabel={msg("Uses")} />
        </div>
      </div>
    </>
  );
}

function Trend({ report }: { report: ChatActivityReport }) {
  const data = report.series.map((row) => ({ day: row.day, opens: row.opens, conversations: row.conversations }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Opens and conversations")}</CardTitle>
        <CardDescription>{t("By day in {timezone}.", { timezone: report.timezone })}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={trendConfig} className="aspect-auto h-[280px] w-full">
          <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} tickFormatter={(value: string) => value.slice(5)} />
            <YAxis tickFormatter={formatCompactCount} width={48} tickLine={false} axisLine={false} allowDecimals={false} domain={[0, (max: number) => (max <= 0 ? 1 : max)]} />
            <ChartTooltip content={<ChartTooltipContent valueFormatter={formatCompactCount} indicator="line" />} />
            <Area dataKey="opens" type="monotone" fill="var(--color-opens)" stroke="var(--color-opens)" fillOpacity={0.18} strokeWidth={2} />
            <Area dataKey="conversations" type="monotone" fill="var(--color-conversations)" stroke="var(--color-conversations)" fillOpacity={0.12} strokeWidth={2} />
            <ChartLegend content={<ChartLegendContent />} />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}

function MarkSplit({ title, description, marks }: { title: string; description: string; marks: ChatActivityMarks }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-3">
          {chatMarks.map((mark) => <Metric key={mark} label={chatMarkLabel(mark)} value={formatCompactCount(marks[mark])} />)}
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

function bars(rows: ChatActivityReport["pages"]) {
  return rows.map((row) => ({ key: row.key, label: row.label, pageviews: row.count }));
}

function pageRows(rows: ChatActivityReport["pages"], site: CmsSite) {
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

function useChatRange(timeZone: string) {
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
