import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router";
import {
  Area, AreaChart, Bar, BarChart as RechartsBarChart, CartesianGrid, Cell,
  Line, LineChart, Pie, PieChart, XAxis, YAxis,
} from "recharts";
import { formatNumber, intlLocale, t } from "@admin/common/i18n";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@admin/common/ui/card";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@admin/common/ui/chart";
import { Skeleton } from "@admin/common/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@admin/common/ui/table";
import { formatCompactCount } from "@admin/common/utils/format";
import { cn } from "@admin/common/utils/style";
import { useReportData } from "./app-report";
import { formatReportMoney } from "./money";
import { reportDataset, reportMetrics, reportValue } from "./model";
import { reportTimeRows } from "./time";
import type { MetricUnit } from "./types";

function formatValue(value: number | null | undefined, unit: MetricUnit, compact = false, rowCurrency?: string): string {
  const numeric = reportValue(value);
  if (numeric === null) return "—";
  if (unit.kind === "ratio") return formatNumber(numeric, { style: "percent", maximumFractionDigits: 1 });
  if (unit.kind === "milliseconds") return t("{seconds}s", { seconds: formatNumber(numeric / 1000, { maximumFractionDigits: 2 }) });
  if (unit.kind === "money") {
    return formatReportMoney(numeric, typeof unit.currency === "string" ? unit.currency : rowCurrency, intlLocale());
  }
  return compact && unit.kind === "count" ? formatCompactCount(numeric) : formatNumber(numeric, { maximumFractionDigits: 2 });
}

function color(index: number) {
  return `hsl(var(--chart-${(index % 5) + 1}))`;
}

type PanelProps = { title: string; description?: string; href?: string; empty?: string };
type DatasetProps = PanelProps & { datasetId: string };
function Panel({ title, description, href, children }: PanelProps & { children: ReactNode }) {
  return <Card>
    <CardHeader>
      <CardTitle>{href ? <Link to={href} className="inline-flex items-center gap-1 hover:underline">{title}<ArrowUpRight aria-hidden className="size-4" /></Link> : title}</CardTitle>
      {description && <CardDescription>{description}</CardDescription>}
    </CardHeader>
    <CardContent className="min-w-0">{children}</CardContent>
  </Card>;
}

function EmptyReport({ message }: { message?: string }) {
  return <p className="py-8 text-center text-sm text-muted-foreground">{message ?? t("No data for this report.")}</p>;
}

export function MetricGrid({ metricIds, compact = false, className, links, pendingIds = [], hints, compareWith }: {
  metricIds: readonly string[];
  compact?: boolean;
  className?: string;
  links?: Readonly<Record<string, string>>;
  pendingIds?: readonly string[];
  hints?: Readonly<Record<string, string | undefined>>;
  compareWith?: string;
}) {
  const report = useReportData();
  const comparison = report.comparisons?.find(({ id }) => id === compareWith);
  const tiles = reportMetrics(report, metricIds).map(({ id, label, unit }) => {
    const hint = hints?.[id];
    const value = reportValue(report.summary[id]);
    const previous = reportValue(comparison?.values?.[id]);
    const delta = !pendingIds.includes(id) && unit.kind === "count" && previous !== null && previous > 0 && value !== null
      ? (value - previous) / previous : null;
    const content = <>
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        {t(label)}{links?.[id] && <ArrowUpRight aria-hidden className="size-4 shrink-0" />}
      </div>
      {pendingIds.includes(id) ? <Skeleton className="mt-2 h-8 w-12" /> :
        <div className="mt-1 text-2xl font-semibold tabular-nums" title={formatValue(report.summary[id], unit)}>
          {formatValue(report.summary[id], unit, true)}
        </div>}
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      {delta !== null && comparison?.range && <p className="mt-1 text-xs text-muted-foreground tabular-nums"
        title={`${comparison.range.from} – ${comparison.range.to}`}>
        {t("{change} vs {period}", {
          change: formatNumber(delta, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 1 }),
          period: t(comparison.label),
        })}
      </p>}
    </>;
    if (compact) return <div key={id} className="min-w-0 bg-card p-4">{content}</div>;
    return <Card key={id} className="min-w-0 gap-0 py-0">
      {links?.[id] ? <Link to={links[id]} className="block h-full rounded-xl p-4 hover:bg-accent/40">{content}</Link> : <div className="p-4">{content}</div>}
    </Card>;
  });
  return compact
    ? <Card className="@container gap-0 overflow-hidden py-0"><div className={cn("grid gap-px bg-border @lg:grid-cols-3", className)}>{tiles}</div></Card>
    : <div className="@container"><div className={cn("grid gap-4", className ?? "grid-cols-1 @sm:grid-cols-2 @xl:grid-cols-3")}>{tiles}</div></div>;
}

export function TrendChart({ datasetId, metricIds, variant = "line", ...panel }: DatasetProps & {
  metricIds: readonly string[];
  variant?: "line" | "area";
}) {
  const report = useReportData();
  const metrics = reportMetrics(report, metricIds);
  const dataset = reportDataset(report, datasetId, metricIds);
  if (dataset.dimension.kind !== "time") throw new Error(`Time dataset required: ${datasetId}`);
  const unit = metrics[0]?.unit;
  if (metrics.some((metric) => metric.unit.kind !== unit?.kind ||
    (unit?.kind === "money" && metric.unit.kind === "money" &&
      (typeof unit.currency !== "string" || unit.currency !== metric.unit.currency)))) {
    throw new Error(`All series must use compatible units: ${datasetId}`);
  }
  const series = metrics.map((metric, index) => ({ key: `series${index}`, metric, color: color(index) }));
  const config: ChartConfig = Object.fromEntries(series.map(({ key, metric, color }) => [key, { label: t(metric.label), color }]));
  const points = reportTimeRows(dataset.rows, dataset.dimension.grain);
  const data = points.map(({ row, time }) => ({
    time,
    ...Object.fromEntries(series.map(({ key, metric }) => [key, reportValue(row?.values[metric.id])])),
  }));
  const grain = dataset.dimension.grain;
  const first = points[0]?.time;
  const last = points.at(-1)?.time;
  const padding = (grain === "hour" ? 0.5 : grain === "week" ? 84 : grain === "month" ? 360 : 12) * 3_600_000;
  const domain: [number | string, number | string] = first !== undefined && first === last
    ? [first - padding, first + padding] : ["dataMin", "dataMax"];
  const dots = points.length < 2 || points.some(({ row }) =>
    !row || metricIds.some((id) => reportValue(row.values[id]) === null),
  );
  const dateFormat = new Intl.DateTimeFormat(intlLocale(), {
    timeZone: grain === "hour" ? dataset.dimension.timeZone : "UTC",
    month: "short",
    ...(grain === "month" ? { year: "numeric" } : { day: "numeric" }),
    ...(grain === "hour" ? { hour: "numeric" } : {}),
  });
  const bucketLabel = (timestamp: number) => dateFormat.format(timestamp);
  const format = (value: number) => unit ? formatValue(value, unit, true) : String(value);
  const chartParts = <>
    <CartesianGrid vertical={false} />
    <XAxis dataKey="time" type="number" scale="time" domain={domain} tickFormatter={bucketLabel}
      tickLine={false} axisLine={false} minTickGap={28} />
    <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={format} reversed={unit?.kind === "rank"} domain={unit?.kind === "rank" ? [1, "auto"] : undefined} />
    <ChartTooltip content={<ChartTooltipContent valueFormatter={format} indicator="line"
      labelFormatter={(_label, payload) => {
        const time = payload[0]?.payload?.time;
        return typeof time === "number" ? bucketLabel(time) : "";
      }} />} />
    {series.length > 1 && <ChartLegend content={<ChartLegendContent />} />}
  </>;
  return <Panel {...panel}>
    {series.length && points.some(({ row }) => row && metricIds.some((id) => reportValue(row.values[id]) !== null)) ? (
      <ChartContainer config={config} className="h-[280px] w-full aspect-auto">
        {variant === "area" ? <AreaChart accessibilityLayer data={data}>
          {chartParts}
          {series.map(({ key }) => <Area key={key} dataKey={key} type="linear" stroke={`var(--color-${key})`} fill={`var(--color-${key})`} fillOpacity={0.14} strokeWidth={2} dot={dots ? { r: 2 } : false} connectNulls={false} />)}
        </AreaChart> : <LineChart accessibilityLayer data={data}>
          {chartParts}
          {series.map(({ key }) => <Line key={key} dataKey={key} type="linear" stroke={`var(--color-${key})`} dot={dots ? { r: 2 } : false} strokeWidth={2} connectNulls={false} />)}
        </LineChart>}
      </ChartContainer>
    ) : <EmptyReport message={panel.empty} />}
  </Panel>;
}

export function BarChart({ datasetId, metricId, orientation = "horizontal", limit, ...panel }: DatasetProps & {
  metricId: string;
  orientation?: "horizontal" | "vertical";
  limit?: number;
}) {
  const report = useReportData();
  const [metric] = reportMetrics(report, [metricId]);
  const dataset = reportDataset(report, datasetId, [metricId]);
  const data = (limit === undefined ? dataset.rows : dataset.rows.slice(0, limit))
    .map(({ key, label, values }) => ({ bucket: label ?? key, value: reportValue(values[metricId]) }));
  const horizontal = orientation === "horizontal";
  const format = (value: number) => formatValue(value, metric!.unit, true);
  return <Panel {...panel}>
    {data.some(({ value }) => value !== null) ? <ChartContainer
      config={{ value: { label: t(metric!.label), color: color(0) } }}
      className="w-full aspect-auto" style={{ height: horizontal ? Math.max(220, data.length * 32) : 240 }}>
      <RechartsBarChart accessibilityLayer data={data} layout={horizontal ? "vertical" : "horizontal"}>
        <CartesianGrid vertical={horizontal} horizontal={!horizontal} />
        <XAxis type={horizontal ? "number" : "category"} dataKey={horizontal ? undefined : "bucket"} tickLine={false} axisLine={false} tickFormatter={horizontal ? format : undefined} />
        <YAxis type={horizontal ? "category" : "number"} dataKey={horizontal ? "bucket" : undefined} width={horizontal ? 128 : 48} tickLine={false} axisLine={false} tickFormatter={horizontal ? (label: string) => label.length > 18 ? `${label.slice(0, 17)}…` : label : format} />
        <ChartTooltip content={<ChartTooltipContent valueFormatter={format} />} />
        <Bar dataKey="value" fill="var(--color-value)" radius={4} />
      </RechartsBarChart>
    </ChartContainer> : <EmptyReport message={panel.empty} />}
  </Panel>;
}

export function ShareChart({ datasetId, ...panel }: DatasetProps) {
  const report = useReportData();
  const dataset = reportDataset(report, datasetId, []);
  const breakdown = dataset.breakdown;
  if (!breakdown) throw new Error(`Share chart requires a denominator: ${datasetId}`);
  reportDataset(report, datasetId, [breakdown.metricId]);
  const [metric] = reportMetrics(report, [breakdown.metricId]);
  const rows = dataset.rows.map(({ key, label, values }) => ({ key, label: label ?? key, value: reportValue(values[breakdown.metricId]) }));
  const known = rows.filter((row): row is typeof row & { value: number } => row.value !== null && row.value > 0);
  const total = known.reduce((sum, row) => sum + row.value, 0);
  const visible = known.slice(0, 4);
  const rest = breakdown.denominator - visible.reduce((sum, row) => sum + row.value, 0);
  const slices = rest > 0 ? [...visible, { key: "__rest__", label: t("Other"), value: rest }] : visible;
  return <Panel {...panel}>
    {total > 0 && total <= breakdown.denominator &&
      (breakdown.coverage === "all" || total === breakdown.denominator) &&
      rows.every(({ value }) => value !== null && value >= 0) ? (
      <div className="space-y-2">
        {breakdown.coverage === "listed" ? <p className="text-xs text-muted-foreground">{t("Shares are based on the listed data.")}</p> : null}
        <div className="grid items-center gap-4 @container">
          <ChartContainer config={{ value: { label: t(metric!.label) } }} className="mx-auto h-[200px] w-full max-w-[240px] aspect-square">
            <PieChart accessibilityLayer>
              <Pie data={slices} dataKey="value" nameKey="label" innerRadius={52} outerRadius={78}>
                {slices.map((row, index) => <Cell key={row.key} fill={color(index)} />)}
              </Pie>
            </PieChart>
          </ChartContainer>
          <ul className="grid gap-2 text-sm">
            {slices.map((row, index) => <li key={row.key} className="flex justify-between gap-3">
              <span className="flex items-center gap-2"><span aria-hidden className="size-2.5 shrink-0 rounded-sm" style={{ background: color(index) }} />{row.label}</span>
              <span className="shrink-0 tabular-nums">{formatValue(row.value, metric!.unit, true)} · {formatValue(row.value / breakdown.denominator, { kind: "ratio" })}</span>
            </li>)}
          </ul>
        </div>
      </div>
    ) : <EmptyReport message={panel.empty} />}
  </Panel>;
}

export function ReportTable({ datasetId, metricIds, dimensionLabel, ...panel }: DatasetProps & {
  metricIds: readonly string[];
  dimensionLabel: string;
}) {
  const report = useReportData();
  const dataset = reportDataset(report, datasetId, metricIds);
  const metrics = reportMetrics(report, metricIds);
  return <Panel {...panel}>
    {dataset.rows.length ? <Table>
      <TableHeader><TableRow>
        <TableHead>{dimensionLabel}</TableHead>
        {metrics.map(({ id, label }) => <TableHead key={id} className="text-right">{t(label)}</TableHead>)}
      </TableRow></TableHeader>
      <TableBody>{dataset.rows.map(({ key, label, values, currency }) => <TableRow key={key}>
        <TableCell>{label ?? key}</TableCell>
        {metrics.map(({ id, unit }) => <TableCell key={id} className="text-right tabular-nums">{formatValue(values[id], unit, false, currency)}</TableCell>)}
      </TableRow>)}</TableBody>
    </Table> : <EmptyReport message={panel.empty} />}
  </Panel>;
}
