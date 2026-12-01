import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import type { TelemetryQuery } from "@platform/telemetry/query.ts";
import { cmsSiteOwnerId } from "../cms/service.ts";
import { siteTrafficDataset } from "./dataset.ts";
import { analyticsDayText, timestampLiteral } from "./time.ts";

export async function querySiteTraffic(
  telemetry: TelemetryEngine,
  input: Readonly<{
    siteId: string;
    start: Date;
    end: Date;
    select: TelemetryQuery["select"];
    extra?: TelemetryQuery["where"];
    excludeTimeRanges?: TelemetryQuery["excludeTimeRanges"];
    groupBy?: readonly string[];
    groupByDay?: TelemetryQuery["groupByDay"];
    groupByHour?: TelemetryQuery["groupByHour"];
    orderBy?: TelemetryQuery["orderBy"];
    limit?: number;
  }>,
) {
  const result = await telemetry.query(siteTrafficDataset, {
    select: input.select,
    where: [
      { field: "siteId", op: "eq", value: cmsSiteOwnerId },
      { field: "timestamp", op: "gte", value: timestampLiteral(input.start) },
      { field: "timestamp", op: "lt", value: timestampLiteral(input.end) },
      ...(input.extra ?? []),
    ],
    ...(input.groupBy ? { groupBy: input.groupBy } : {}),
    ...(input.excludeTimeRanges?.length ? { excludeTimeRanges: input.excludeTimeRanges } : {}),
    ...(input.groupByDay ? { groupByDay: input.groupByDay } : {}),
    ...(input.groupByHour ? { groupByHour: input.groupByHour } : {}),
    ...(input.orderBy ? { orderBy: input.orderBy } : {}),
    ...(input.limit ? { limit: input.limit } : {}),
  });
  return {
    ...result,
    rows: result.rows.map((row) => {
      const next = { ...row };
      for (const field of ["day", "sessionStartDay"] as const) {
        if (typeof next[field] === "number") next[field] = analyticsDayText(next[field]);
      }
      return next;
    }),
  };
}

export const pageviewMetrics = [
  { aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" },
  { aggregate: "countDistinct", field: "pageviewId", alias: "sessions", where: { field: "pageSequence", op: "eq", value: 1 } },
  { aggregate: "countDistinct", field: "visitorHash", alias: "users" },
  { aggregate: "countDistinct", field: "visitorHash", alias: "newVisitors", where: { field: "newVisitor", op: "eq", value: 1 } },
] as const satisfies TelemetryQuery["select"];
