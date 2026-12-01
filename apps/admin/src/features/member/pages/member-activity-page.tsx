import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import { memberApi, type MemberAccountSummary, type MemberActivityReport, type MemberSessionSummary } from "@admin/api/modules/member";
import { AccessPageGuard } from "@admin/common/access";
import { PageHeader } from "@admin/common/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import {
  RangeControls,
  reportRangeQuery,
  shiftDate,
} from "@admin/features/analytics/public";
import { MEMBER_ACTIVITY_MENU_NODE_KEY, memberAccountStatuses, memberSessionStateLabel, memberSessionStates, memberStatusLabel } from "../lib/member";
import { t, msg } from "@admin/common/i18n";
import { AppReport, BarChart, categoryCountDataset, MetricGrid, reportDateRangeMaxDays, reportQueryStatus, TrendChart, type ReportData, type ReportMetric } from "@admin/common/report";
import { formatCompactCount } from "@admin/common/utils/format";

const rangeKey = "sitenera.member.activity.range";
const memberMetrics: readonly ReportMetric[] = [
  { id: "accounts", label: msg("Accounts"), unit: { kind: "count" } },
  { id: "sessions", label: msg("Sessions"), unit: { kind: "count" } },
  { id: "seen", label: msg("Last seen in range"), unit: { kind: "count" } },
  { id: "revoked", label: msg("Revoked in range"), unit: { kind: "count" } },
];

function memberReport(report: MemberActivityReport | undefined, range: { from: string; to: string; timeZone: string }, status: ReportData["status"], refreshing: boolean): ReportData {
  return {
    id: "member-activity", source: report,
    title: msg("Member activity"),
    scope: { range: report ? { from: report.from, to: report.to, timeZone: report.timezone } : range },
    status, refreshing,
    metrics: memberMetrics,
    summary: report?.totals ?? {},
    datasets: [
      {
        id: "daily-activity",
        dimension: { kind: "time", grain: "day", timeZone: report?.timezone ?? range.timeZone },
        metricIds: ["accounts", "sessions"],
        rows: (report?.series ?? []).map(({ day, accounts, sessions }) => ({
          key: day, label: day.slice(5), values: { accounts, sessions },
        })),
      },
      categoryCountDataset("clients", msg("Clients"), "sessions", report?.clients, "Sessions created in this range, grouped by client type."),
      categoryCountDataset("account-status", msg("Account status"), "accounts", report ? memberAccountStatuses.map((key) => ({
        key, label: memberStatusLabel(key), count: report.accountStates[key],
      })) : [], "Current status of member accounts created in this range."),
      categoryCountDataset("session-states", msg("Session states"), "sessions", report ? memberSessionStates.map((key) => ({
        key, label: memberSessionStateLabel(key), count: report.sessionStates[key],
      })) : [], "Current state of member sessions created in this range."),
    ],
  };
}

export default function MemberActivityPage() {
  return (
    <AccessPageGuard nodeKey={MEMBER_ACTIVITY_MENU_NODE_KEY}>
      <div className="flex w-full min-w-0 flex-col gap-5">
        <Report timeZone="UTC" />
      </div>
    </AccessPageGuard>
  );
}

function Report({ timeZone }: { timeZone: string }) {
  const range = useMemberRange(timeZone);
  const activity = useQuery({
    queryKey: ["member", "activity", timeZone, range.from, range.to],
    queryFn: () => memberApi.activity({ from: range.from, to: range.to, timezone: timeZone }),
    enabled: range.ready && range.from <= range.to,
  });
  const status = reportQueryStatus(activity, range.ready && range.from > range.to);
  return (
    <AppReport report={memberReport(activity.data, { from: range.from, to: range.to, timeZone }, status, activity.isFetching)}
      dateControl={{ current: range, maxDays: reportDateRangeMaxDays, change: range.setRange, query: reportRangeQuery }}>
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
    </AppReport>
  );
}

function ActivityReport({ report }: { report: MemberActivityReport }) {
  return (
    <>
      <MetricGrid metricIds={["accounts", "sessions", "seen", "revoked"]} className="gap-3 @sm:grid-cols-2 @3xl:grid-cols-4" />
      <div className="grid gap-5 xl:grid-cols-2">
        <AccountSplit marks={report.accountStates} />
        <StateSplit marks={report.sessionStates} />
      </div>
      <TrendChart variant="area" title={t("Accounts and sessions")} description={t("By day in {timezone}.", { timezone: report.timezone })}
        datasetId="daily-activity" metricIds={["accounts", "sessions"]} />
      <BarChart title={t("Clients")} description={t("Sessions created in this range, by client type.")} datasetId="clients" metricId="sessions" />
    </>
  );
}

function AccountSplit({ marks }: { marks: MemberAccountSummary }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Account status")}</CardTitle>
        <CardDescription>{t("Current status of accounts created in this range.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-3">
          {memberAccountStatuses.map((status) => <Metric key={status} label={memberStatusLabel(status)} value={formatCompactCount(marks[status])} />)}
        </div>
      </CardContent>
    </Card>
  );
}

function StateSplit({ marks }: { marks: MemberSessionSummary }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Session states")}</CardTitle>
        <CardDescription>{t("Current state of sessions created in this range.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-3">
          {memberSessionStates.map((state) => <Metric key={state} label={memberSessionStateLabel(state)} value={formatCompactCount(marks[state])} />)}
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

function useMemberRange(timeZone: string) {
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
