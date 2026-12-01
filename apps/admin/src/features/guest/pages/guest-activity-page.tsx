import { categoryCountDataset, reportQueryStatus, useReportAgent, type ReportMetric } from "@admin/common/report";
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { useSearchParams } from "react-router";

import { guestApi, type GuestActivityReport, type GuestSessionSummary } from "@admin/api/modules/guest";
import { AccessPageGuard } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@admin/common/ui/chart";
import {
  RankChart,
  RangeControls,
  reportRangeQuery,
  shiftDate,
} from "@admin/features/analytics/public";
import { GUEST_ACTIVITY_MENU_NODE_KEY, guestSessionStateLabel, guestSessionStates } from "../lib/guest";
import { msg, t } from "@admin/common/i18n";
import { formatCompactCount } from "@admin/common/utils/format";

const rangeKey = "sitenera.guest.activity.range";
const trendConfig = {
  accounts: { label: "Accounts", color: "hsl(var(--chart-1))" },
  sessions: { label: "Sessions", color: "hsl(var(--chart-2))" },
} satisfies ChartConfig;

export default function GuestActivityPage() {
  return (
    <AccessPageGuard nodeKey={GUEST_ACTIVITY_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        <Report timeZone="UTC" />
      </div>
    </AccessPageGuard>
  );
}

const activityMetrics: readonly ReportMetric[] = [
  { id: "accounts", label: msg("Accounts"), unit: { kind: "count" } },
  { id: "sessions", label: msg("Sessions"), unit: { kind: "count" } },
  { id: "seen", label: msg("Last seen in range"), unit: { kind: "count" } },
  { id: "revoked", label: msg("Revoked in range"), unit: { kind: "count" } },
];

function Report({ timeZone }: { timeZone: string }) {
  const range = useGuestRange(timeZone);
  const activity = useQuery({
    queryKey: ["guest", "activity", timeZone, range.from, range.to],
    queryFn: () => guestApi.activity({ from: range.from, to: range.to, timezone: timeZone }),
    enabled: range.ready && range.from <= range.to,
  });
  const data = activity.data;
  useReportAgent({
    id: "guest-activity", source: data, title: msg("Guest activity"),
    scope: { range: { from: data?.from ?? range.from, to: data?.to ?? range.to, timeZone: data?.timezone ?? timeZone } },
    status: reportQueryStatus(activity, range.ready && range.from > range.to),
    refreshing: activity.isFetching,
    metrics: activityMetrics, summary: data?.totals ?? {},
    datasets: [
      {
        id: "daily-activity", dimension: { kind: "time", grain: "day", timeZone: data?.timezone ?? timeZone },
        metricIds: ["accounts", "sessions"],
        rows: (data?.series ?? []).map(({ day, ...values }) => ({ key: day, values })),
      },
      categoryCountDataset("clients", msg("Clients"), "sessions", data?.clients, "Sessions created in this range, grouped by client type."),
      categoryCountDataset("session-states", msg("Session states"), "sessions", data ? guestSessionStates.map((key) => ({
        key, label: guestSessionStateLabel(key), count: data.sessionStates[key],
      })) : [], "Current state of guest sessions created in this range."),
    ],
  }, { current: range, change: range.setRange, query: reportRangeQuery });
  return (
    <>
      <PageHeader title={t("Statistics")} description={t("Creations, last seen, and revocations in this range.")}>
        <RangeControls from={range.from} to={range.to} timeZone={timeZone} onChange={range.setRange} />
      </PageHeader>
      <div className="w-full space-y-5">
        {range.ready && range.from > range.to ? <p className="text-sm text-destructive">{t("The start date is after the end date.")}</p> : null}
        {activity.data ? <ActivityReport report={activity.data} /> : (
          <div className="text-sm text-muted-foreground">
            {activity.isLoading ? t("Loading report...") : activity.error instanceof Error ? t(activity.error.message) : t("The report is unavailable.")}
          </div>
        )}
      </div>
    </>
  );
}

function ActivityReport({ report }: { report: GuestActivityReport }) {
  const totals = report.totals;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label={t("Accounts")} value={formatCompactCount(totals.accounts)} />
        <Metric label={t("Sessions")} value={formatCompactCount(totals.sessions)} />
        <Metric label={t("Last seen in range")} value={formatCompactCount(totals.seen)} />
        <Metric label={t("Revoked in range")} value={formatCompactCount(totals.revoked)} />
      </div>
      <StateSplit title={t("Session states")} description={t("Current state of sessions created in this range.")} marks={report.sessionStates} />
      <Trend report={report} />
      <RankChart title={t("Clients")} description={t("Sessions created in this range, by client type.")} rows={bars(report.clients)} valueLabel="Sessions" />
    </>
  );
}

function Trend({ report }: { report: GuestActivityReport }) {
  const data = report.series.map((row) => ({ day: row.day, accounts: row.accounts, sessions: row.sessions }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Accounts and sessions")}</CardTitle>
        <CardDescription>{t("By day in {timezone}.", { timezone: report.timezone })}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={trendConfig} className="aspect-auto h-[280px] w-full">
          <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} tickFormatter={(value: string) => value.slice(5)} />
            <YAxis tickFormatter={formatCompactCount} width={48} tickLine={false} axisLine={false} allowDecimals={false} domain={[0, (max: number) => (max <= 0 ? 1 : max)]} />
            <ChartTooltip content={<ChartTooltipContent valueFormatter={formatCompactCount} indicator="line" />} />
            <Area dataKey="accounts" type="monotone" fill="var(--color-accounts)" stroke="var(--color-accounts)" fillOpacity={0.18} strokeWidth={2} />
            <Area dataKey="sessions" type="monotone" fill="var(--color-sessions)" stroke="var(--color-sessions)" fillOpacity={0.12} strokeWidth={2} />
            <ChartLegend content={<ChartLegendContent />} />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}

function StateSplit({ title, description, marks }: { title: string; description: string; marks: GuestSessionSummary }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-3">
          {guestSessionStates.map((state) => <Metric key={state} label={guestSessionStateLabel(state)} value={formatCompactCount(marks[state])} />)}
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

function bars(rows: GuestActivityReport["clients"]) {
  return rows.map((row) => ({ key: row.key, label: row.label, pageviews: row.count }));
}

function useGuestRange(timeZone: string) {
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
