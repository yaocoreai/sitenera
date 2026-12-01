import { useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import type { SearchPerformance, SerpTrendPoint, SerpTrendRange } from "@admin/api/modules/analytics";
import { useReportAgent, type ReportMetric, type ReportStatus } from "@admin/common/report";
import { msg, useT } from "@admin/common/i18n";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@admin/common/ui/chart";
import { NativeSelect } from "@admin/common/ui/native-select";
import { formatCompactCount } from "@admin/common/utils/format";
import { providerName } from "./providers";

type Point = { day: string; value: number | null };
const channelPalette = ["221 83% 53%", "160 60% 40%", "32 95% 50%", "262 70% 55%", "346 77% 55%"];
const dayMs = 86_400_000;
const dateLabel = (time: number) => new Date(time).toISOString().slice(0, 10);
const metricLabels = {
  clicks: msg("Clicks"),
  impressions: msg("Impressions"),
  ctr: msg("CTR"),
  position: msg("Average position"),
} as const;
type Metric = keyof typeof metricLabels;

function TrendLine({ points, label, ranking, percent }: {
  points: Point[]; label: string; ranking?: boolean; percent?: boolean;
}) {
  const t = useT();
  if (!points.some(point => point.value !== null)) return <p className="py-3 text-sm text-muted-foreground">{t("No chart data for this period.")}</p>;
  const countMetric = !percent && !ranking;
  const data = points.map(point => ({ ...point, time: Date.parse(point.day) })).sort((a,b) => a.time-b.time);
  const start = data[0]!.time;
  const end = data[data.length-1]!.time;
  const domain = start === end ? [start-dayMs, end+dayMs] : [start,end];
  return <ChartContainer config={{value:{label, color:"hsl(var(--chart-1))"}}} className="w-full min-w-0 aspect-auto" style={{height:192, contain:"inline-size"}}>
    <LineChart data={data} accessibilityLayer margin={{top:8, right:18, bottom:4}}>
      <CartesianGrid vertical={false}/>
      <XAxis type="number" dataKey="time" scale="time" domain={domain} tickCount={4} minTickGap={30}
        tickFormatter={time=>dateLabel(time).slice(5)} tickLine={false} axisLine={false}/>
      <YAxis reversed={ranking} domain={ranking ? [1,"auto"] : [0,"auto"]}
        tickFormatter={countMetric ? formatCompactCount : undefined} allowDecimals={!countMetric} unit={percent ? "%" : undefined} width={48} tickLine={false} axisLine={false}/>
      <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, payload)=>payload[0]?.payload?.day ?? ""}
        formatter={value=><span>{label} · {countMetric && typeof value === "number" ? formatCompactCount(value) : value}{percent ? "%" : ""}</span>}/>}/>
      <Line dataKey="value" type="linear" stroke="var(--color-value)" strokeWidth={2} dot={{r:3}} connectNulls={false} isAnimationActive={false}/>
    </LineChart>
  </ChartContainer>;
}

export function PerformanceTrend({ rows, keyword, engine, children }: {
  rows: SearchPerformance["daily"];
  keyword: string;
  engine: "Google" | "Bing";
  children?: ReactNode;
}) {
  const t = useT();
  const [metric,setMetric] = useState<Metric>("clicks");
  const definitions: readonly ReportMetric[] = [
    { id: "clicks", label: metricLabels.clicks, unit: { kind: "count" } },
    { id: "impressions", label: metricLabels.impressions, unit: { kind: "count" } },
    { id: "ctr", label: metricLabels.ctr, unit: { kind: "ratio" } },
    { id: "position", label: metricLabels.position, unit: { kind: "rank" } },
  ];
  const reportRows = rows.map(({ day, clicks, impressions, position }) => ({
    key: day,
    values: { clicks, impressions, position, ctr: impressions > 0 ? clicks / impressions : null },
  }));
  useReportAgent({
    id: "search-performance", title: msg("Search performance trend"), source: rows, status: rows.length ? "ready" : "empty",
    scope: { filters: { keyword, engine, metric } }, metrics: definitions, summary: {},
    datasets: [{
      id: "search-series", dimension: { kind: "time", grain: engine === "Bing" ? "week" : "day", timeZone: engine === "Google" ? "America/Los_Angeles" : "UTC" },
      metricIds: definitions.map(({ id }) => id), rows: reportRows,
    }],
  });
  const points = reportRows.map(({ key, values }) => ({
    day: key,
    value: metric === "ctr" && values.ctr !== null ? Number((100 * values.ctr).toFixed(2)) : values[metric],
  }));
  return <section className="grid min-w-0 gap-3 rounded-lg border p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-medium">{t("Search performance trend")}</h3>
      <div className="ml-auto grid max-w-full grid-cols-2 gap-2">
        {children}
        <NativeSelect size="sm" aria-label={t("Metric")} value={metric} onChange={e=>setMetric(e.target.value as Metric)}>
        {Object.entries(metricLabels).map(([value,label])=><option key={value} value={value}>{t(label)}</option>)}
        </NativeSelect>
      </div>
    </div>
    <TrendLine points={points} label={t(metricLabels[metric])} ranking={metric==="position"} percent={metric==="ctr"}/>
  </section>;
}

export function RankingTrends({ samples, range, keyword, channelId, refreshing, status }: {
  samples: SerpTrendPoint[];
  range: SerpTrendRange;
  keyword: string;
  channelId?: string;
  refreshing: boolean;
  status: ReportStatus;
}) {
  const t = useT();
  const allChannels = !channelId;
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  function toggleChannel(key: string) {
    setHidden(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  const groups = new Map<string,{label:string; id:string | null; days:Map<string,Point>}>();
  for (const sample of samples) {
    const market = [sample.engine === "google" ? "Google" : "Bing", providerName(sample.provider), sample.domain, sample.language + " / " + sample.country].join(" · ");
    const key = JSON.stringify([sample.engine, sample.channel_id ?? market]);
    const group = groups.get(key) ?? {label:market, id:sample.channel_id, days:new Map<string,Point>()};
    group.label = market;
    group.days.set(sample.day,{day:sample.day,value:sample.status === "complete" ? sample.position : null});
    groups.set(key,group);
  }
  const labelCounts = new Map<string,number>();
  for (const group of groups.values()) labelCounts.set(group.label, (labelCounts.get(group.label) ?? 0) + 1);
  const days = new Map<string, { time:number; [key:string]:number }>();
  const config: ChartConfig = {};
  const lines: string[] = [];
  const channels = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key,group], index) => {
    const label = (labelCounts.get(group.label) ?? 0) > 1 && group.id ? group.label + " · " + group.id : group.label;
    const color = index < channelPalette.length ? `hsl(var(--chart-${index+1}, ${channelPalette[index]}))` : `hsl(${(index*137.508)%360} 65% 48%)`;
    const visible = !allChannels || !hidden.has(key);
    const channel = { key, label, color, visible, datasetId: `channel-${index + 1}` };
    if (!visible) return channel;
    let segment: string | undefined;
    let segmentIndex = 0;
    for (const point of [...group.days.values()].sort((a,b)=>a.day.localeCompare(b.day))) {
      if (point.value === null) {
        segment = undefined;
        continue;
      }
      if (!segment) {
        segment = `series${index}_${segmentIndex++}`;
        lines.push(segment);
        config[segment] = { label, color };
      }
      const day = days.get(point.day) ?? { time:Date.parse(point.day) };
      day[segment] = point.value;
      days.set(point.day,day);
    }
    return channel;
  });
  const visibleChannels = channels.filter(({ visible }) => visible);
  useReportAgent({
    id: "keyword-ranking", title: msg("Ranking trend by channel · last 28 days"), source: samples,
    status: status === "ready" && !samples.length ? "empty" : status, refreshing,
    scope: {
      filters: { keyword, ...(channelId ? { channelId } : {}) },
      range,
    },
    metrics: [{ id: "position", label: metricLabels.position, unit: { kind: "rank" } }],
    notes: ["A null position means a completed check did not find the target in the reported rankings. Failed checks are listed in history."],
    summary: {},
    datasets: visibleChannels.map(({ key, label, datasetId }) => ({
      id: datasetId, title: label,
      dimension: { kind: "time", grain: "day", timeZone: range.timeZone },
      metricIds: ["position"],
      rows: [...(groups.get(key)?.days.values() ?? [])].sort((a, b) => a.day.localeCompare(b.day))
        .map(({ day, value }) => ({ key: day, values: { position: value } })),
    })),
  });
  const allHidden = channels.length > 0 && channels.every(channel => !channel.visible);
  const data = [...days.values()].sort((a,b)=>a.time-b.time);
  return <section className="grid min-w-0 gap-3 rounded-lg border p-3 sm:p-4">
    <h3 className="text-sm font-medium">{t("Ranking trend by channel · last 28 days")}</h3>
    {data.length ? <ChartContainer config={config} className="w-full min-w-0 aspect-auto" style={{height:224, contain:"inline-size"}}>
      <LineChart data={data} accessibilityLayer margin={{top:8,right:18,bottom:4}}>
        <CartesianGrid vertical={false}/>
        <XAxis type="number" dataKey="time" scale="time" domain={[Date.parse(range.from), Date.parse(range.to)]}
          tickFormatter={time=>dateLabel(time).slice(5)} minTickGap={30} tickLine={false} axisLine={false}/>
        <YAxis reversed domain={[1,10]} ticks={[1,3,5,7,10]} allowDecimals={false} width={40} tickLine={false} axisLine={false}/>
        <ChartTooltip content={<ChartTooltipContent labelFormatter={(_,payload)=>dateLabel(payload[0]?.payload?.time)}/>}/>
        {lines.map(key=><Line key={key} dataKey={key} type="linear" stroke={config[key]!.color}
          strokeWidth={2} dot={{r:3}} connectNulls isAnimationActive={false}/>)}
      </LineChart>
    </ChartContainer> : <p className="text-sm text-muted-foreground">{t(allHidden ? msg("Select a channel in the legend to show its trend.") : samples.length ? msg("No positions found in the completed checks.") : "No chart data for this period.")}</p>}
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {channels.map(channel => {
        const label = <><span aria-hidden className="size-2 shrink-0 rounded-full" style={{backgroundColor:channel.color}}/>{channel.label}</>;
        return <li key={channel.key}>{allChannels
          ? <button type="button" aria-pressed={channel.visible} onClick={()=>toggleChannel(channel.key)}
              className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-[pressed=false]:line-through aria-[pressed=false]:opacity-60">{label}</button>
          : <span className="flex items-center gap-2">{label}</span>}</li>;
      })}
    </ul>
  </section>;
}
