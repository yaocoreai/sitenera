import type { ReportDataset } from "./types.ts";

type TimeDimension = Extract<ReportDataset["dimension"], { kind: "time" }>;
type Row = ReportDataset["rows"][number];
const hour = 60 * 60 * 1000;

function nextBucket(timestamp: number, grain: TimeDimension["grain"]) {
  if (grain === "month") {
    const date = new Date(timestamp);
    return date.setUTCMonth(date.getUTCMonth() + 1);
  }
  return timestamp + hour * (grain === "hour" ? 1 : grain === "week" ? 7 * 24 : 24);
}

export function reportTimeRows(rows: readonly Row[], grain: TimeDimension["grain"]) {
  const sorted = rows.map((row) => ({ row, time: Date.parse(row.key) }))
    .filter(({ time }) => Number.isFinite(time))
    .sort((left, right) => left.time - right.time);
  const result: { time: number; row?: Row }[] = [];
  for (const point of sorted) {
    const previous = result.at(-1);
    if (previous) {
      const next = nextBucket(previous.time, grain);
      if (next < point.time) result.push({ time: next });
    }
    result.push(point);
  }
  return result;
}
