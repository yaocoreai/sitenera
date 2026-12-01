import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { siteTrafficDataset } from "./dataset.ts";
import { pageviewMetrics, querySiteTraffic } from "./queries.ts";
import { listAnalyticsSites } from "./settings.ts";
import { firstRetainedLocalDay, localDay, localDayUtcRange, previousLocalDay } from "./time.ts";
import { analyticsChannelCap, analyticsEntryCap, analyticsLocaleCap, type AnalyticsTotal } from "./totals.ts";

const retentionDays = 90;
const dailyDimensions = [
  ["entry", "entryId", analyticsEntryCap, true],
  ["locale", "locale", analyticsLocaleCap, false],
  ["channel", "channel", analyticsChannelCap, false],
] as const;

export function analyticsRollupClock(_scheduledAt: string, executedAt = new Date()) {
  return executedAt;
}

export async function closeAnalyticsPeriods(database: Database, telemetry: TelemetryEngine, now = new Date()) {
  const db = orm(database);
  await db.table("analytics_rollups").whereIn("grain", ["total", "month"]).delete().run();
  const sites = await listAnalyticsSites(database);
  for (const site of sites) {
    const today = localDay(now, site.timezone);
    const oldest = firstRetainedLocalDay(now, site.timezone, retentionDays);
    await settleUnclosableRollups(database, site.siteId, site.timezone, oldest);
    await writeOpenDay(database, telemetry, site, today);
    const closed = await closedSiteDays(database, site.timezone, oldest, today);
    let day = previousLocalDay(today);
    while (day >= oldest) {
      const range = localDayUtcRange(day, site.timezone);
      if (range.end.getTime() + 60 * 60 * 1000 <= now.getTime() && !closed.has(day)) {
        await closeDay(database, telemetry, site, day);
      }
      day = previousLocalDay(day);
    }
  }
  await telemetry.maintain([siteTrafficDataset], now);
}

async function closedSiteDays(database: Database, timeZone: string, oldest: string, today: string) {
  const db = orm(database);
  const rows = await db
    .table("analytics_rollups")
    .select("period_start")
    .where("grain", "day")
    .where("dimension_type", "site")
    .where("timezone", timeZone)
    .where("period_start", ">=", oldest)
    .where("period_start", "<", today)
    .where("final", 1)
    .where("totals_applied", 1)
    .where(expr.lte(expr.col("sessions"), expr.col("pageviews")))
    .getResult<{ period_start: string }>();
  return new Set(rows.results.map((row) => row.period_start));
}

async function closeDay(
  database: Database,
  telemetry: TelemetryEngine,
  site: Readonly<{ siteId: string; timezone: string }>,
  day: string,
  attempt = 0,
) {
  const current = await readRollup(database, site.siteId, "day", day, site.timezone, "site", "");
  const finalized = current?.final === 1 && current.totals_applied === 1;
  if (finalized && current.sessions <= current.pageviews) return;
  const metrics = await periodMetrics(telemetry, site, day, day);
  if (metrics.unavailable || (finalized && metrics.pageviews === 0)) return;
  const ranked = [];
  let sampled = metrics.sampled === 1;
  for (const [type, field, cap, foldEmpty] of dailyDimensions) {
    const counts = await rankedCounts(telemetry, site, day, field, cap, foldEmpty);
    if (!counts) return;
    sampled = sampled || counts.sampled;
    ranked.push([type, counts.rows] as const);
  }
  const statements: DatabaseStatement[] = [
    rollupStatement(database, site, "day", day, "site", "", { ...metrics, sampled: sampled ? 1 : 0, final: 1, totalsApplied: 1 }, current),
  ];
  for (const [type, counts] of ranked) {
    const db = orm(database);
    statements.push(db
      .table("analytics_rollups")
      .where("grain", "day")
      .where("period_start", day)
      .where("timezone", site.timezone)
      .where("dimension_type", type)
      .delete()
      .statement());
    for (const row of counts) {
      statements.push(rollupStatement(database, site, "day", day, type, row.key, emptyMetrics(row.pageviews), undefined));
    }
  }
  try {
    await database.batch(statements);
  } catch (error) {
    if (attempt < 1 && isDatabaseConstraintError(error, "unique")) {
      await closeDay(database, telemetry, site, day, attempt + 1);
      return;
    }
    throw error;
  }
}

async function writeOpenDay(
  database: Database,
  telemetry: TelemetryEngine,
  site: Readonly<{ siteId: string; timezone: string }>,
  day: string,
) {
  const current = await readRollup(database, site.siteId, "day", day, site.timezone, "site", "");
  if (current?.final === 1 && current.totals_applied === 1) return;
  const metrics = await periodMetrics(telemetry, site, day, day);
  if (metrics.unavailable) return;
  await saveAnalyticsRollup(database, site, "day", day, "site", "", {
    ...metrics,
    final: 0,
    totalsApplied: current?.totals_applied ?? 0,
  });
}

async function periodMetrics(
  telemetry: TelemetryEngine,
  site: Readonly<{ siteId: string; timezone: string }>,
  from: string,
  to: string,
) {
  const start = localDayUtcRange(from, site.timezone).start;
  const end = localDayUtcRange(to, site.timezone).end;
  const [views, engagement, engaged] = await Promise.all([
    querySiteTraffic(telemetry, {
      siteId: site.siteId,
      start,
      end,
      select: pageviewMetrics,
      extra: [{ field: "event", op: "eq", value: "page_view" }],
    }),
    querySiteTraffic(telemetry, {
      siteId: site.siteId,
      start,
      end,
      select: [{ aggregate: "sum", field: "engagementMs", alias: "engagementMs" }],
    }),
    querySiteTraffic(telemetry, {
      siteId: site.siteId,
      start,
      end: new Date(end.getTime() + 90 * 24 * 60 * 60 * 1000),
      select: [{ aggregate: "countDistinct", field: "sessionId", alias: "engagedSessions" }],
      extra: [
        { field: "engaged", op: "eq", value: 1 },
        { field: "sessionStartedAt", op: "gte", value: start.getTime() },
        { field: "sessionStartedAt", op: "lt", value: end.getTime() },
      ],
    }),
  ]);
  for (const result of [views, engagement, engaged]) raisePlatformLimit(result);
  const view = views.rows[0] ?? {};
  return {
    pageviews: numberValue(view.pageviews),
    sessions: numberValue(view.sessions),
    users: numberValue(view.users),
    usersAvailable: views.unavailable ? 0 : 1,
    engagedSessions: numberValue(engaged.rows[0]?.engagedSessions),
    newVisitors: numberValue(view.newVisitors),
    engagementMs: numberValue(engagement.rows[0]?.engagementMs),
    sampled: views.sampled || engagement.sampled || engaged.sampled ? 1 : 0,
    unavailable: Boolean(views.unavailable || engagement.unavailable || engaged.unavailable),
  };
}

async function rankedCounts(
  telemetry: TelemetryEngine,
  site: Readonly<{ siteId: string; timezone: string }>,
  day: string,
  field: string,
  cap: number,
  foldEmpty: boolean,
): Promise<{ rows: AnalyticsTotal[]; sampled: boolean } | undefined> {
  const range = localDayUtcRange(day, site.timezone);
  const extra = [{ field: "event", op: "eq" as const, value: "page_view" }];
  const result = await querySiteTraffic(telemetry, {
    siteId: site.siteId,
    start: range.start,
    end: range.end,
    select: [{ aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" }],
    extra,
    groupBy: [field],
    orderBy: { alias: "pageviews", direction: "desc" },
    limit: 1000,
  });
  raisePlatformLimit(result);
  if (result.unavailable) return undefined;
  const counts = new Map<string, number>();
  let folded = 0;
  let counted = 0;
  for (const row of result.rows) {
    const raw = String(row[field] ?? "");
    const pageviews = numberValue(row.pageviews);
    counted += pageviews;
    if (foldEmpty && !raw) {
      folded += pageviews;
      continue;
    }
    const key = raw || "unknown";
    counts.set(key, (counts.get(key) ?? 0) + pageviews);
  }
  const named = [...counts].map(([key, pageviews]) => ({ key, pageviews }))
    .sort((left, right) => right.pageviews - left.pageviews || left.key.localeCompare(right.key));
  const kept = named.slice(0, cap);
  const overflow = named.slice(cap).reduce((sum, row) => sum + row.pageviews, 0);
  const total = await querySiteTraffic(telemetry, {
    siteId: site.siteId,
    start: range.start,
    end: range.end,
    select: [{ aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" }],
    extra,
  });
  raisePlatformLimit(total);
  if (total.unavailable) return undefined;
  const other = Math.max(0, numberValue(total.rows[0]?.pageviews) - counted) + overflow + folded;
  if (other > 0) kept.push({ key: "__other__", pageviews: other });
  return { rows: kept, sampled: result.sampled || total.sampled };
}

async function readRollup(database: Database, _siteId: string, grain: string, period: string, timezone: string, dimension: string, key: string) {
  const db = orm(database);
  const row = await db
    .table("analytics_rollups")
    .select("pageviews", "sessions", "final", "totals_applied")
    .where("grain", grain)
    .where("period_start", period)
    .where("timezone", timezone)
    .where("dimension_type", dimension)
    .where("dimension_key", key)
    .first<{
      pageviews: number | string;
      sessions: number | string;
      final: number | string;
      totals_applied: number | string;
    }>();
  if (!row) return null;
  return {
    pageviews: numberValue(row.pageviews),
    sessions: numberValue(row.sessions),
    final: numberValue(row.final),
    totals_applied: numberValue(row.totals_applied),
  };
}

export async function saveAnalyticsRollup(
  database: Database,
  site: Readonly<{ siteId: string; timezone: string }>,
  grain: string,
  period: string,
  dimension: string,
  key: string,
  metrics: ReturnType<typeof emptyMetrics> & { final?: number; totalsApplied?: number },
) {
  const update = rollupStatement(database, site, grain, period, dimension, key, metrics, { pageviews: 0 });
  const updated = await update.run();
  if (Number(updated.rowsWritten) > 0) return;
  try {
    await rollupStatement(database, site, grain, period, dimension, key, metrics, undefined).run();
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique")) throw error;
    await update.run();
  }
}

function rollupStatement(
  database: Database,
  site: Readonly<{ siteId: string; timezone: string }>,
  grain: string,
  period: string,
  dimension: string,
  key: string,
  metrics: ReturnType<typeof emptyMetrics> & { final?: number; totalsApplied?: number },
  current: { pageviews: number } | null | undefined,
) {
  const now = new Date().toISOString();
  const final = metrics.final ?? 0;
  const totalsApplied = metrics.totalsApplied ?? 0;
  if (current) {
    const db = orm(database);
    return db
      .table("analytics_rollups")
      .where("grain", grain)
      .where("period_start", period)
      .where("timezone", site.timezone)
      .where("dimension_type", dimension)
      .where("dimension_key", key)
      .update({
        pageviews: metrics.pageviews,
        sessions: metrics.sessions,
        engaged_sessions: metrics.engagedSessions,
        new_visitors: metrics.newVisitors,
        engagement_ms: metrics.engagementMs,
        unique_users: metrics.users,
        users_available: metrics.usersAvailable,
        sampled: metrics.sampled,
        final,
        totals_applied: totalsApplied,
        updated_at: now,
      })
      .statement();
  }
  const db = orm(database);
  return db
    .table("analytics_rollups")
    .insertValues(
      [
        "id",
        "grain",
        "period_start",
        "timezone",
        "dimension_type",
        "dimension_key",
        "pageviews",
        "sessions",
        "engaged_sessions",
        "new_visitors",
        "engagement_ms",
        "unique_users",
        "users_available",
        "sampled",
        "final",
        "totals_applied",
        "created_at",
        "updated_at",
      ],
      "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      grain,
      period,
      site.timezone,
      dimension,
      key,
      metrics.pageviews,
      metrics.sessions,
      metrics.engagedSessions,
      metrics.newVisitors,
      metrics.engagementMs,
      metrics.users,
      metrics.usersAvailable,
      metrics.sampled,
      final,
      totalsApplied,
      now,
      now,
    )
    .statement();
}

function emptyMetrics(pageviews: number) {
  return { pageviews, sessions: 0, users: 0, usersAvailable: 0, engagedSessions: 0, newVisitors: 0, engagementMs: 0, sampled: 0 };
}

async function settleUnclosableRollups(database: Database, _siteId: string, timeZone: string, oldestDay: string) {
  const db = orm(database);
  await db
    .table("analytics_rollups")
    .where(
      expr.all(
        expr.eq(expr.col("dimension_type"), "site"),
        expr.any(
          expr.eq(expr.col("final"), expr.number(0)),
          expr.eq(expr.col("totals_applied"), expr.number(0)),
        ),
        expr.any(
          expr.ne(expr.col("timezone"), timeZone),
          expr.all(expr.eq(expr.col("grain"), "day"), expr.lt(expr.col("period_start"), oldestDay)),
        ),
      ),
    )
    .update({
      final: expr.number(1),
      totals_applied: expr.number(1),
      updated_at: new Date().toISOString(),
    })
    .run();
}

function raisePlatformLimit(result: Readonly<{ platformLimit?: string }>) {
  if (result.platformLimit) throw new Error(result.platformLimit);
}

function numberValue(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "bigint") {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : 0;
  }
  if (typeof value === "string") {
    const number = Number(value.trim());
    return Number.isFinite(number) ? number : 0;
  }
  return 0;
}
