import { ChartNoAxesCombined } from "lucide-react";
import { Link } from "react-router";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, XAxis, YAxis } from "recharts";

import { Button } from "@admin/common/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { Skeleton } from "@admin/common/ui/skeleton";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@admin/common/ui/empty";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@admin/common/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@admin/common/ui/table";
import type { AnalyticsOverview } from "@admin/api/modules/analytics";
import { chartColor, chartSlices, formatDecimal, formatEngagement, formatPercent, type RankRow, shareBase } from "../lib/format";
import { t, msg } from "@admin/common/i18n";
import { cn } from "@admin/common/utils/style";
import { formatCompactCount } from "@admin/common/utils/format";
import { hasSampledDailyGap } from "../lib/report";

const scrollableBodyClass = "max-h-[32rem] overflow-y-auto overscroll-contain";

export const analyticsDetailWindow = msg("Available inside the 90-day detail.");
export const analyticsClosedDayDetail = msg("Not stored on daily totals.");

export function analyticsDetailOnly(report: { cumulative: boolean; scope: string }) {
  if (!report.cumulative) return false;
  if (report.scope === "telemetry") return analyticsClosedDayDetail;
  return true;
}

export function analyticsDetailMessage(report: { cumulative: boolean; scope: string }) {
  const value = analyticsDetailOnly(report);
  if (value === true) return analyticsDetailWindow;
  return value || undefined;
}

const trendConfig = {
  pageviews: { label: "Pageviews", color: "hsl(var(--chart-1))" },
  sessions: { label: "Sessions", color: "hsl(var(--chart-2))" },
  users: { label: "Users", color: "hsl(var(--chart-3))" },
} satisfies ChartConfig;

export function MetricGrid({ report }: { report: AnalyticsOverview }) {
  const { totals } = report;
  const sessions = totals.sessions;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Metric label={t("Pageviews")} value={formatCompactCount(totals.pageviews)} />
        <Metric label={t("Sessions")} value={formatCompactCount(totals.sessions)} />
        <Metric label={t("Users")} value={totals.users == null ? "—" : formatCompactCount(totals.users)} hint={totals.users == null ? msg("Unavailable for this range") : msg("Distinct visitors")} />
      </div>
      <Card className="gap-0 overflow-hidden py-0">
        <dl className="grid gap-px bg-border sm:grid-cols-3">
          <Metric compact label={t("New visitors")} value={formatCompactCount(totals.newVisitors)} />
          <Metric compact label={t("Returning")} value={report.quality.returningVisitors == null ? "—" : formatCompactCount(report.quality.returningVisitors)} />
          <Metric compact label={t("7-day active")} value={report.quality.activeUsers7 == null ? "—" : formatCompactCount(report.quality.activeUsers7)} hint={report.quality.activeUsers7 == null ? msg("Unavailable for this range") : msg("Distinct visitors in the 7 days ending on the end date")} />
          <Metric compact label={t("30-day active")} value={report.quality.activeUsers30 == null ? "—" : formatCompactCount(report.quality.activeUsers30)} hint={report.quality.activeUsers30 == null ? msg("Unavailable for this range") : msg("Distinct visitors in the 30 days ending on the end date")} />
          <Metric compact label={t("Pages / session")} value={report.quality.pagesPerSession == null ? "—" : formatDecimal(report.quality.pagesPerSession)} hint={report.quality.pagesPerSession == null ? undefined : msg("Pageviews divided by sessions")} />
          <Metric compact label={t("Pages / user")} value={report.quality.pagesPerUser == null ? "—" : formatDecimal(report.quality.pagesPerUser)} hint={report.totals.users == null ? msg("Needs distinct visitors") : report.quality.pagesPerUser == null ? undefined : msg("Pageviews divided by visitors")} />
          <Metric compact label={t("Bounce rate")} value={report.quality.bounceRate == null ? "—" : formatPercent(report.quality.bounceRate, 1)} hint={report.quality.bounceRate == null ? (report.totals.sessions > 0 ? msg("Unavailable for this range") : undefined) : msg("Sessions that started here, stayed on one page, and did not engage")} />
          <Metric compact label={t("Engaged sessions")} value={totals.engagedSessions == null ? "—" : formatCompactCount(totals.engagedSessions)} hint={!report.sampled && totals.engagedSessions != null && sessions > 0 && totals.engagedSessions <= sessions ? formatPercent(totals.engagedSessions, sessions) : undefined} />
          <Metric compact label={t("Engagement time")} value={totals.engagementMs == null ? "—" : formatEngagement(totals.engagementMs)} hint={msg("Visible time recorded on the days in this range")} />
        </dl>
      </Card>
    </div>
  );
}

export function TrendChart({ report }: { report: AnalyticsOverview }) {
  const showUsers = report.series.some((row) => typeof row.users === "number");
  const data = report.dailyTrafficAvailable === false ? [] : report.series.map(row => hasSampledDailyGap(report, row)
    ? { day: row.day, pageviews: null, sessions: null, users: null } : row);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Traffic")}</CardTitle>
        <CardDescription>{showUsers ? t("Pageviews, sessions, and daily active users.") : t("Pageviews and sessions by day.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={trendConfig} className="aspect-auto h-[280px] w-full">
          <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} tickFormatter={(value: string) => value.slice(5)} />
            <YAxis tickFormatter={formatCompactCount} width={48} tickLine={false} axisLine={false} allowDecimals={false} domain={[0, (max: number) => (max <= 0 ? 1 : max)]} />
            <ChartTooltip content={<ChartTooltipContent valueFormatter={formatCompactCount} indicator="line" />} />
            <Area dataKey="pageviews" type="monotone" fill="var(--color-pageviews)" stroke="var(--color-pageviews)" fillOpacity={0.18} strokeWidth={2} />
            <Area dataKey="sessions" type="monotone" fill="var(--color-sessions)" stroke="var(--color-sessions)" fillOpacity={0.12} strokeWidth={2} />
            {showUsers ? <Area dataKey="users" type="monotone" fill="var(--color-users)" stroke="var(--color-users)" fillOpacity={0.08} strokeWidth={2} /> : null}
            <ChartLegend content={<ChartLegendContent />} />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}

export function ShareChart({ title, description, href, rows, detailOnly = false }: { title: string; description: string; href?: string; rows: readonly RankRow[]; detailOnly?: boolean | string }) {
  const slices = chartSlices(rows);
  const config = Object.fromEntries(slices.map((row, index) => [row.key, { label: t(row.label), color: chartColor(index) }])) satisfies ChartConfig;
  return (
    <Card>
      <ChartHeading title={title} description={description} href={href} />
      <CardContent>
        {slices.length ? (
          <div className="grid items-center gap-4 md:grid-cols-[220px_1fr]">
            <ChartContainer config={config} className="mx-auto aspect-square h-[220px] w-full">
              <PieChart>
                <ChartTooltip content={<ChartTooltipContent valueFormatter={formatCompactCount} nameKey="key" hideLabel />} />
                <Pie data={slices} dataKey="pageviews" nameKey="key" innerRadius={58} outerRadius={84} strokeWidth={2}>
                  {slices.map((row, index) => <Cell key={row.key} fill={chartColor(index)} />)}
                </Pie>
              </PieChart>
            </ChartContainer>
            <ul className="grid gap-2 text-sm">
              {slices.map((row, index) => (
                <li key={row.key} className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: chartColor(index) }} />
                    <span className="truncate">{t(row.label)}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{formatCompactCount(row.pageviews)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : <ChartEmpty description={detailText(detailOnly)} />}
      </CardContent>
    </Card>
  );
}

export function RankChart({ title, description, href, rows, valueLabel = "Pageviews", formatValue = formatCompactCount, detailOnly = false, labelWidth = 148, pathLabels = false, pending = false, scrollable = false }: { title: string; description: string; href?: string; rows: readonly RankRow[]; valueLabel?: string; formatValue?: (value: number) => string; detailOnly?: boolean | string; labelWidth?: number; pathLabels?: boolean; pending?: boolean; scrollable?: boolean }) {
  const height = Math.max(220, rows.length * 32);
  const config = { pageviews: { label: t(valueLabel), color: "hsl(var(--chart-1))" } } satisfies ChartConfig;
  const chartRows = rows.map((row) => ({ ...row, label: t(row.label) }));
  return (
    <Card>
      <ChartHeading title={title} description={description} href={href} />
      <CardContent className={cn(scrollable && scrollableBodyClass)}>
        {pending ? <Skeleton className="h-40 w-full" /> : pathLabels && rows.length ? <PathRank rows={chartRows} formatValue={formatValue} /> : rows.length ? (
          <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
            <BarChart data={chartRows} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 4 }}>
              <CartesianGrid horizontal={false} />
              <XAxis type="number" hide />
              <YAxis
                type="category"
                dataKey="label"
                width={labelWidth}
                tickLine={false}
                axisLine={false}
                tickFormatter={(value: string) => {
                  const limit = Math.max(12, Math.floor(labelWidth / 7));
                  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
                }}
              />
              <ChartTooltip content={<ChartTooltipContent valueFormatter={formatValue} hideIndicator />} />
              <Bar dataKey="pageviews" fill="var(--color-pageviews)" radius={4} />
            </BarChart>
          </ChartContainer>
        ) : <ChartEmpty description={detailText(detailOnly)} />}
      </CardContent>
    </Card>
  );
}

function PathRank({ rows, formatValue }: { rows: readonly RankRow[]; formatValue: (value: number) => string }) {
  if (!rows.length) return null;
  const max = rows.reduce((peak, row) => Math.max(peak, row.pageviews), 0);
  return (
    <ul className="grid gap-3">
      {rows.map((row) => (
        <li key={row.key}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 break-all" title={row.label}><PageAddress label={row.label} href={row.href} /></span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{formatValue(row.pageviews)}</span>
          </div>
          <div className="mt-1.5 h-2 overflow-hidden rounded-sm bg-muted">
            <div className="h-full rounded-sm" style={{ width: `${max > 0 ? (row.pageviews / max) * 100 : 0}%`, background: "hsl(var(--chart-1))" }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function HourChart({ rows, detailOnly = false }: { rows: readonly RankRow[]; detailOnly?: boolean | string }) {
  const outside = typeof detailOnly === "string" ? detailOnly : msg("Hourly counts are available inside the 90-day detail.");
  const missing = msg("Hourly counts were not returned for this range.");
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Hour of day")}</CardTitle>
        <CardDescription>
          {rows.length
            ? t("Pageviews by hour in the analytics timezone.")
            : t(detailOnly ? outside : missing)}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length ? (
          <ChartContainer config={trendConfig} className="aspect-auto h-[240px] w-full">
            <BarChart data={[...rows]}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} interval={2} />
              <YAxis tickFormatter={formatCompactCount} width={40} tickLine={false} axisLine={false} allowDecimals={false} />
              <ChartTooltip content={<ChartTooltipContent valueFormatter={formatCompactCount} />} />
              <Bar dataKey="pageviews" fill="var(--color-pageviews)" radius={4} />
            </BarChart>
          </ChartContainer>
        ) : <ChartEmpty description={detailText(detailOnly) ?? missing} />}
      </CardContent>
    </Card>
  );
}

export function BreakdownTable({
  title,
  rows,
  total,
  valueLabel = "Pageviews",
  formatValue = formatCompactCount,
  detailOnly = false,
  description,
  wrapLabel = false,
  pending = false,
  scrollable = false,
}: {
  title: string;
  rows: readonly (RankRow & { sessions?: number })[];
  total: number | null;
  valueLabel?: string;
  formatValue?: (value: number) => string;
  detailOnly?: boolean | string;
  description?: string;
  wrapLabel?: boolean;
  pending?: boolean;
  scrollable?: boolean;
}) {
  const base = shareBase(rows, total ?? 0);
  const listedShare = total == null || base !== total;
  const showSessions = rows.some((row) => typeof row.sessions === "number");
  const sessionBase = rows.reduce((sum, row) => sum + (typeof row.sessions === "number" ? row.sessions : 0), 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        {pending ? <Skeleton className="h-40 w-full" /> : rows.length ? (
          <Table
            containerClassName={scrollable ? cn(scrollableBodyClass, "pe-3") : undefined}
            className={scrollable ? "border-separate border-spacing-0 [&_th]:border-b [&_td]:border-b [&_tr:last-child_td]:border-b-0" : undefined}
          >
            <TableHeader className={scrollable ? "[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-card" : undefined}>
              <TableRow>
                <TableHead>{t("Name")}</TableHead>
                <TableHead className="text-right">{t(valueLabel)}</TableHead>
                <TableHead className="text-right">{listedShare ? t("Share of listed rows") : showSessions ? t("Pageview share") : t("Share")}</TableHead>
                {showSessions ? <TableHead className="text-right">{t("Sessions")}</TableHead> : null}
                {showSessions ? <TableHead className="text-right">{t("Session share")}</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.key}>
                  <TableCell className={wrapLabel ? "max-w-[36rem] break-all whitespace-normal" : "max-w-[28rem] truncate"} title={t(row.label)}><PageAddress label={t(row.label)} href={row.href} /></TableCell>
                  <TableCell className="text-right tabular-nums">{formatValue(row.pageviews)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatPercent(row.pageviews, base)}</TableCell>
                  {showSessions ? <TableCell className="text-right tabular-nums">{formatCompactCount(row.sessions ?? 0)}</TableCell> : null}
                  {showSessions ? <TableCell className="text-right tabular-nums">{formatPercent(row.sessions ?? 0, sessionBase)}</TableCell> : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : <ChartEmpty description={detailText(detailOnly)} />}
      </CardContent>
    </Card>
  );
}

function PageAddress({ label, href }: { label: string; href?: string }) {
  if (!href) return label;
  return (
    <a className="text-primary underline decoration-foreground/40 underline-offset-4 hover:decoration-foreground" href={href} target="_blank" rel="noreferrer">
      {label}
    </a>
  );
}

function detailText(detailOnly: boolean | string) {
  if (detailOnly === true) return analyticsDetailWindow;
  if (typeof detailOnly === "string" && detailOnly) return detailOnly;
  return undefined;
}

function ChartHeading({ title, description, href }: { title: string; description: string; href?: string }) {
  return (
    <CardHeader>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
        {href ? (
          <Button variant="ghost" size="sm" asChild>
            <Link aria-label={t("Open {title}", { title: title })} to={href}>{t("Open")}</Link>
          </Button>
        ) : null}
      </div>
    </CardHeader>
  );
}

function Metric({ label, value, hint, compact = false }: { label: string; value: string; hint?: string; compact?: boolean }) {
  if (compact) {
    return (
      <div className="min-w-0 bg-card p-4">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd className="mt-2">
          <span className="text-xl font-semibold tabular-nums">{value}</span>
          {hint ? <p className="mt-1 text-xs text-muted-foreground">{t(hint)}</p> : null}
        </dd>
      </div>
    );
  }
  return (
    <Card className="gap-3 py-4">
      <CardHeader>
        <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-semibold tabular-nums">{value}</div>
        {hint ? <p className="mt-1 text-xs text-muted-foreground">{t(hint)}</p> : null}
      </CardContent>
    </Card>
  );
}

export function ChartEmpty({ description = msg("Try another date range to see this breakdown.") }: { description?: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon"><ChartNoAxesCombined /></EmptyMedia>
        <EmptyTitle>{t("No data in this range")}</EmptyTitle>
        <EmptyDescription>{t(description)}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
