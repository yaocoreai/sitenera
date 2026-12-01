import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import type { TelemetryQuery } from "@platform/telemetry/query.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { readCmsEntryCaptions } from "../cms/service.ts";
import { calendarFromSeries, emptyAnalyticsFacts, loadAnalyticsFacts } from "./facts.ts";
import { archivedCountries, type CountryHistory } from "./history-countries.ts";
import { pageviewMetrics, querySiteTraffic } from "./queries.ts";
import { readAnalyticsSettings } from "./settings.ts";
import { analyticsMaxRangeDays, firstRetainedLocalDay, localDay, localDaySpan, localDayUtcRange, nextLocalDay, previousCalendarYear, previousLocalDay, timestampLiteral } from "./time.ts";
import { analyticsChannelCap, analyticsEntryCap, analyticsLocaleCap } from "./totals.ts";
import { preferPeriodRows, preferZoneRows } from "./zone.ts";

const retentionDays = 90;
const missingArchiveNote = "No saved daily totals are available for this period.";
const archivedTimezoneNote = "Some saved daily totals use a different timezone.";

export async function readAnalyticsOverview(
  database: Database,
  telemetry: TelemetryEngine,
  input: Readonly<{ siteId?: string; from: string; to: string }>,
  countryHistory?: CountryHistory,
) {
  const settings = await readAnalyticsSettings(database, input.siteId);
  const resolved = { ...input, siteId: settings.siteId };
  const retentionStart = firstRetainedLocalDay(new Date(), settings.timezone, retentionDays);
  const scope = input.to < retentionStart ? "rollup" : input.from >= retentionStart ? "telemetry" : "mixed";
  const report = scope === "telemetry"
    ? await telemetryOverview(database, telemetry, resolved, settings.timezone, retentionStart)
    : scope === "rollup"
      ? await rollupOverview(database, resolved, settings.timezone)
      : await mixedOverview(database, telemetry, resolved, settings.timezone, retentionStart);
  const range = rangeFor(input.from, input.to, settings.timezone);
  const archived = countryHistory && range.start.getTime() < countryHistory.liveFrom
    ? archivedCountries(countryHistory, range.start.getTime(), range.end.getTime())
    : [];
  const liveStart = countryHistory ? Math.max(range.start.getTime(), countryHistory.liveFrom) : range.start.getTime();
  const recomputeCountries = countryHistory && (scope !== "telemetry" || liveStart > range.start.getTime() || archived.length > 0);
  const live = recomputeCountries && liveStart < range.end.getTime()
    ? await breakdown(telemetry, resolved.siteId, new Date(liveStart), range.end, "country", 1000)
    : undefined;
  const countries = recomputeCountries ? mergeCounts(archived, live?.rows ?? [], 20) : report.countries;
  return withComparisons(database, telemetry, resolved.siteId, {
    ...report,
    countries,
    ...(archived.length ? { countriesIncludeArchive: true } : {}),
    sampled: report.sampled || live?.sampled === true,
    ...(!report.note && live?.unavailable ? { note: live.unavailable } : {}),
    pages: await labelEntries(database, report.pages),
  }, settings.timezone, retentionStart);
}

async function telemetryOverview(
  database: Database,
  telemetry: TelemetryEngine,
  input: Readonly<{ siteId: string; from: string; to: string }>,
  timeZone: string,
  retentionStart: string,
  dimensions = true,
) {
  const range = rangeFor(input.from, input.to, timeZone);
  const [totals, series] = await Promise.all([
    siteTotals(telemetry, input.siteId, input.from, input.to, timeZone),
    dailySeries(telemetry, input.siteId, input.from, input.to, timeZone),
  ]);
  const trafficSampled = totals.pageviewsSampled || series.sampled;
  const filled = fillDays(input.from, input.to, series.rows);
  const stored = totals.pageviewsUnavailable || series.unavailable
    ? []
    : await readSiteRows(database, input.siteId, input.from, input.to, timeZone);
  const emptyDays = new Set(filled.filter((row) => !row.pageviews && !row.sessions).map((row) => row.day));
  const closedDays = stored.filter((row) => emptyDays.has(row.period_start) && row.timezone === timeZone
    && row.final === 1 && row.pageviews > 0
    && (!trafficSampled || (row.sampled === 0 && row.sessions <= row.pageviews)));
  const excluded: { start: string; end: string }[] = [];
  for (const row of closedDays) {
    const range = localDayUtcRange(row.period_start, timeZone);
    const start = timestampLiteral(range.start);
    const end = timestampLiteral(range.end);
    const previous = excluded.at(-1);
    if (previous?.end === start) previous.end = end;
    else excluded.push({ start, end });
  }
  const empty = { sampled: false, unavailable: undefined as string | undefined, rows: [] as { key: string; pageviews: number }[] };
  const [pages, channels, countries, devices, browsers, domains, locales] = await Promise.all([
    entryPages(telemetry, input.siteId, range.start, range.end, excluded),
    breakdown(telemetry, input.siteId, range.start, range.end, "channel", dimensions ? 20 : analyticsChannelCap + 1, [], excluded),
    dimensions ? breakdown(telemetry, input.siteId, range.start, range.end, "country") : empty,
    dimensions ? breakdown(telemetry, input.siteId, range.start, range.end, "device") : empty,
    dimensions ? breakdown(telemetry, input.siteId, range.start, range.end, "browser") : empty,
    dimensions ? breakdown(telemetry, input.siteId, range.start, range.end, "domainHost") : empty,
    breakdown(telemetry, input.siteId, range.start, range.end, "locale", dimensions ? 20 : analyticsLocaleCap + 1, [], excluded),
  ]);
  const users = totals.pageviewsUnavailable ? null : totals.metrics.users;
  const useDailyCounts = !series.unavailable && (Boolean(totals.pageviewsUnavailable) || totals.pageviewsSampled || series.sampled);
  const metrics = useDailyCounts ? {
    ...totals.metrics,
    pageviews: filled.reduce((sum, day) => sum + day.pageviews, 0),
    sessions: filled.reduce((sum, day) => sum + day.sessions, 0),
    newVisitors: series.newVisitors,
  } : totals.metrics;
  const facts = dimensions
    ? await loadAnalyticsFacts(telemetry, {
      siteId: input.siteId,
      from: input.from,
      to: input.to,
      pageviews: metrics.pageviews,
      sessions: metrics.sessions,
      sessionsSampled: totals.pageviewsSampled || series.sampled,
      users,
      newVisitors: metrics.newVisitors,
    }, timeZone, retentionStart)
    : { sampled: false, unavailable: undefined as string | undefined, facts: emptyAnalyticsFacts() };
  const unavailable = [totals, series, pages, channels, countries, devices, browsers, domains, locales]
    .map((part) => part.unavailable)
    .find((note) => note) ?? facts.unavailable;
  const calendar = calendarFromSeries(filled);
  const report = {
    from: input.from,
    to: input.to,
    scope: "telemetry" as const,
    trafficSampled,
    trafficAvailable: !totals.pageviewsUnavailable || useDailyCounts,
    dailyTrafficAvailable: !series.unavailable,
    sampled: [totals, series, pages, channels, countries, devices, browsers, domains, locales].some((part) => part.sampled) || facts.sampled,
    usersAvailable: users != null,
    cumulative: false,
    ...(unavailable ? { note: unavailable } : {}),
    totals: { ...metrics, users },
    series: filled,
    ...calendar,
    pages: pages.rows,
    channels: channels.rows,
    countries: countries.rows,
    devices: devices.rows,
    browsers: browsers.rows,
    domains: domains.rows,
    locales: locales.rows,
    ...facts.facts,
    weekday: calendar.weekday,
    weekend: calendar.weekend,
    weeks: calendar.weeks,
    months: calendar.months,
  };
  if (totals.pageviewsUnavailable || series.unavailable) return report;
  const supplemented = await withClosedDays(database, telemetry, input.siteId, report, timeZone, closedDays);
  if (report.trafficSampled && !supplemented.cumulative) {
    return {
      ...report,
      note: [report.note, "Saved daily totals are not used for gaps in sampled traffic."].filter(Boolean).join(" "),
    };
  }
  return supplemented;
}

async function rollupOverview(database: Database, input: Readonly<{ siteId: string; from: string; to: string }>, timeZone: string) {
  const days = await readSiteRows(database, input.siteId, input.from, input.to, timeZone);
  const unique = input.from === input.to ? days[0] : undefined;
  const series = fillDays(input.from, input.to, days.map((row) => ({ day: row.period_start, pageviews: row.pageviews, sessions: row.sessions, users: row.users_available === 1 ? row.unique_users : null })));
  const totals = sumRows(days);
  const archivedTimezoneMismatch = days.some((row) => row.timezone !== timeZone);
  return {
    from: input.from,
    to: input.to,
    scope: "rollup" as const,
    trafficSampled: days.some((row) => row.sampled === 1),
    trafficAvailable: days.length > 0,
    dailyTrafficAvailable: days.length > 0,
    archivedTimezoneMismatch,
    sampled: days.some((row) => row.sampled === 1),
    usersAvailable: Boolean(unique && unique.users_available === 1),
    cumulative: true,
    note: [
      "Pages, languages, and channels are daily totals for this range. Other dimensions stay in the 90-day detail, including Screen width, time on each page, behavior, search, retention, and hourly counts.",
      archivedTimezoneMismatch ? archivedTimezoneNote : undefined,
      days.length ? undefined : missingArchiveNote,
    ].filter(Boolean).join(" "),
    totals: {
      ...totals,
      users: unique && unique.users_available === 1 ? unique.unique_users : null,
      engagedSessions: days.length ? totals.engagedSessions : null,
      engagementMs: days.length ? totals.engagementMs : null,
    },
    series,
    ...emptyAnalyticsFacts(),
    ...calendarFromSeries(series),
    ...await cumulativeDimensions(database, input.siteId, input.from, input.to, timeZone),
    quality: {
      returningVisitors: unique && unique.users_available === 1 ? Math.max(0, unique.unique_users - unique.new_visitors) : null,
      activeUsers7: null,
      activeUsers30: null,
      bounceRate: null,
      pagesPerSession: ratio(totals.pageviews, totals.sessions),
      pagesPerUser: unique && unique.users_available === 1 ? ratio(totals.pageviews, unique.unique_users) : null,
    },
  };
}

async function mixedOverview(
  database: Database,
  telemetry: TelemetryEngine,
  input: Readonly<{ siteId: string; from: string; to: string }>,
  timeZone: string,
  retentionStart: string,
) {
  const archivedTo = previousDay(retentionStart);
  const oldDays = await readSiteRows(database, input.siteId, input.from, archivedTo, timeZone);
  const live = await telemetryOverview(database, telemetry, { siteId: input.siteId, from: retentionStart, to: input.to }, timeZone, retentionStart, false);
  const old = sumRows(oldDays);
  const series = fillDays(input.from, input.to, [
    ...oldDays.map((row) => ({ day: row.period_start, pageviews: row.pageviews, sessions: row.sessions, users: null as number | null })),
    ...live.series.map((row) => ({ ...row, users: null })),
  ]);
  const archived = await cumulativeDimensions(database, input.siteId, input.from, archivedTo, timeZone);
  const archivedTimezoneMismatch = oldDays.some((row) => row.timezone !== timeZone);
  return {
    ...live,
    ...emptyAnalyticsFacts(),
    from: input.from,
    scope: "mixed" as const,
    archivedTimezoneMismatch,
    trafficSampled: live.trafficSampled || oldDays.some((row) => row.sampled === 1),
    sampled: live.sampled || oldDays.some((row) => row.sampled === 1),
    usersAvailable: false,
    cumulative: true,
    note: ["The range crosses the 90-day telemetry window. Unique users are unavailable. Pages, languages, and channels combine daily totals with the live window. Screen width, time on each page, behavior, search, retention, and hourly counts are omitted.", live.note, archivedTimezoneMismatch ? archivedTimezoneNote : undefined].filter(Boolean).join(" "),
    totals: {
      pageviews: old.pageviews + live.totals.pageviews,
      sessions: old.sessions + live.totals.sessions,
      users: null,
      engagedSessions: live.totals.engagedSessions == null ? null : old.engagedSessions + live.totals.engagedSessions,
      newVisitors: old.newVisitors + live.totals.newVisitors,
      engagementMs: live.totals.engagementMs == null ? null : old.engagementMs + live.totals.engagementMs,
    },
    series,
    ...calendarFromSeries(series),
    ...archived,
    pages: mergeEntryPages(archived.pages, live.pages),
    locales: mergeCounts(archived.locales, live.locales, analyticsLocaleCap, true),
    channels: mergeCounts(archived.channels, live.channels, analyticsChannelCap, true),
  };
}

function mergeEntryPages(
  archived: readonly { key: string; pageviews: number }[],
  live: readonly { key: string; pageviews: number }[],
) {
  const entryKey = (key: string) => key === "__other__" || /^[0-9a-f-]{36}$/i.test(key);
  return [
    ...mergeCounts(archived.filter((row) => entryKey(row.key)), live.filter((row) => entryKey(row.key)), Number.POSITIVE_INFINITY, true),
    ...mergeCounts([], live.filter((row) => row.key && !entryKey(row.key)), 20),
  ];
}

function mergeCounts(
  archived: readonly { key: string; pageviews: number }[],
  live: readonly { key: string; pageviews: number }[],
  limit: number,
  keepOther = false,
) {
  const totals = new Map<string, number>();
  for (const row of [...archived, ...live]) {
    if (!row.key) continue;
    totals.set(row.key, (totals.get(row.key) ?? 0) + row.pageviews);
  }
  const ranked = [...totals]
    .map(([key, pageviews]) => ({ key, pageviews }))
    .sort((left, right) => right.pageviews - left.pageviews || left.key.localeCompare(right.key));
  if (!keepOther) return ranked.slice(0, limit);
  const other = totals.get("__other__") ?? 0;
  const named = ranked.filter((row) => row.key !== "__other__");
  const kept = named.slice(0, limit);
  const overflow = named.slice(limit).reduce((sum, row) => sum + row.pageviews, 0) + other;
  if (overflow > 0) kept.push({ key: "__other__", pageviews: overflow });
  return kept;
}

function trafficCounts(telemetry: TelemetryEngine, siteId: string, range: { start: Date; end: Date }) {
  return querySiteTraffic(telemetry, {
    siteId,
    start: range.start,
    end: range.end,
    select: pageviewMetrics,
    extra: [{ field: "event", op: "eq", value: "page_view" }],
  });
}

async function siteTotals(telemetry: TelemetryEngine, siteId: string, from: string, to: string, timeZone: string) {
  const range = rangeFor(from, to, timeZone);
  const result = await trafficCounts(telemetry, siteId, range);
  const engagement = await querySiteTraffic(telemetry, {
    siteId,
    start: range.start,
    end: range.end,
    select: [{ aggregate: "sum", field: "engagementMs", alias: "engagementMs" }],
  });
  const engaged = await querySiteTraffic(telemetry, {
    siteId,
    start: range.start,
    end: new Date(range.end.getTime() + 90 * 24 * 60 * 60 * 1000),
    select: [{ aggregate: "countDistinct", field: "sessionId", alias: "engagedSessions" }],
    extra: [
      { field: "engaged", op: "eq", value: 1 },
      { field: "sessionStartedAt", op: "gte", value: range.start.getTime() },
      { field: "sessionStartedAt", op: "lt", value: range.end.getTime() },
    ],
  });
  const row = result.rows[0] ?? {};
  return {
    pageviewsSampled: result.sampled,
    pageviewsUnavailable: result.unavailable,
    sampled: result.sampled || engagement.sampled || engaged.sampled,
    unavailable: result.unavailable ?? engagement.unavailable ?? engaged.unavailable,
    metrics: {
      pageviews: numberValue(row.pageviews),
      sessions: numberValue(row.sessions),
      users: numberValue(row.users),
      engagedSessions: engaged.unavailable ? null : numberValue(engaged.rows[0]?.engagedSessions),
      newVisitors: numberValue(row.newVisitors),
      engagementMs: engagement.unavailable ? null : numberValue(engagement.rows[0]?.engagementMs),
    },
  };
}

async function dailySeries(
  telemetry: TelemetryEngine,
  siteId: string,
  from: string,
  to: string,
  timeZone: string,
) {
  const today = localDay(new Date(), timeZone);
  const last = to < today ? to : today;
  if (from > last) return { sampled: false, rows: [], newVisitors: 0, unavailable: undefined };
  const range = rangeFor(from, last, timeZone);
  const groupByDay = { alias: "calendarDay", timeZone };
  const pageviews = await querySiteTraffic(telemetry, {
    siteId, start: range.start, end: range.end, groupByDay,
    select: pageviewMetrics,
    extra: [{ field: "event", op: "eq", value: "page_view" }],
  });
  const byDay = new Map(pageviews.rows.map((row) => [String(row.calendarDay), row]));
  const rows: { day: string; pageviews: number; sessions: number; users: number | null }[] = [];
  for (let day = from; day <= last; day = nextLocalDay(day)) {
    const row = byDay.get(day);
    rows.push({
      day,
      pageviews: numberValue(row?.pageviews),
      sessions: numberValue(row?.sessions),
      users: pageviews.unavailable ? null : numberValue(row?.users),
    });
  }
  return {
    sampled: pageviews.sampled,
    rows,
    newVisitors: rows.reduce((sum, row) => sum + numberValue(byDay.get(row.day)?.newVisitors), 0),
    unavailable: pageviews.unavailable,
  };
}

async function entryPages(telemetry: TelemetryEngine, siteId: string, start: Date, end: Date, excluded: TelemetryQuery["excludeTimeRanges"]) {
  const [entries, paths] = await Promise.all([
    breakdown(telemetry, siteId, start, end, "entryId", analyticsEntryCap + 1, [], excluded),
    breakdown(telemetry, siteId, start, end, "path", 20, [{ field: "entryId", op: "eq", value: "" }], excluded),
  ]);
  return {
    sampled: entries.sampled || paths.sampled,
    unavailable: entries.unavailable ?? paths.unavailable,
    rows: [
      ...entries.rows.filter((row) => row.key).slice(0, analyticsEntryCap),
      ...paths.rows.filter((row) => row.key),
    ],
  };
}

async function breakdown(
  telemetry: TelemetryEngine,
  siteId: string,
  start: Date,
  end: Date,
  field: string,
  limit = 20,
  more: { field: string; op: "eq"; value: string }[] = [],
  excludeTimeRanges?: TelemetryQuery["excludeTimeRanges"],
) {
  const result = await querySiteTraffic(telemetry, {
    siteId,
    start,
    end,
    select: [{ aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" }],
    extra: [{ field: "event", op: "eq", value: "page_view" }, ...more],
    excludeTimeRanges,
    groupBy: [field],
    orderBy: { alias: "pageviews", direction: "desc" },
    limit,
  });
  return {
    sampled: result.sampled,
    unavailable: result.unavailable,
    rows: result.rows.map((row) => ({ key: String(row[field] ?? ""), pageviews: numberValue(row.pageviews) })),
  };
}

async function cumulativeDimensions(database: Database, _siteId: string, from: string, to: string, timeZone: string) {
  const db = orm(database);
  const rows = await db
    .table("analytics_rollups")
    .project(
      expr.col("timezone"),
      expr.col("dimension_type"),
      expr.col("dimension_key"),
      { expression: expr.aggregate("sum", expr.col("pageviews")), as: "pageviews" },
      { expression: expr.aggregate("max", expr.col("updated_at")), as: "updated_at" },
    )
    .where(
      expr.all(
        expr.eq(expr.col("grain"), "day"),
        expr.in(expr.col("dimension_type"), ["entry", "locale", "channel"]),
        expr.gte(expr.col("period_start"), from),
        expr.lte(expr.col("period_start"), to),
      ),
    )
    .groupBy(expr.col("timezone"), expr.col("dimension_type"), expr.col("dimension_key"))
    .getResult<{
      timezone: string;
      dimension_type: string;
      dimension_key: string;
      pageviews: number | string;
      updated_at: string;
    }>();
  const normalized = rows.results.map((row) => ({ ...row, pageviews: numberValue(row.pageviews) }));
  const picked = ["entry", "locale", "channel"].flatMap((type) => preferZoneRows(normalized.filter((row) => row.dimension_type === type), timeZone));
  const take = (type: string, limit: number) => {
    const ranked = picked.filter((row) => row.dimension_type === type)
      .sort((left, right) => right.pageviews - left.pageviews || left.dimension_key.localeCompare(right.dimension_key));
    const named = ranked.filter((row) => row.dimension_key !== "__other__");
    const kept = named.slice(0, limit).map((row) => ({ key: row.dimension_key, pageviews: row.pageviews }));
    const overflow = named.slice(limit).reduce((sum, row) => sum + numberValue(row.pageviews), 0)
      + ranked.filter((row) => row.dimension_key === "__other__").reduce((sum, row) => sum + numberValue(row.pageviews), 0);
    if (overflow > 0) kept.push({ key: "__other__", pageviews: overflow });
    return kept;
  };
  return {
    pages: take("entry", Number.POSITIVE_INFINITY),
    channels: take("channel", analyticsChannelCap),
    countries: [],
    devices: [],
    browsers: [],
    domains: [],
    locales: take("locale", analyticsLocaleCap),
    sources: [],
    referrers: [],
    campaigns: [],
    landingPages: [],
    operatingSystems: [],
    regions: [],
  };
}

async function labelEntries<T extends { key: string; pageviews: number }>(database: Database, pages: readonly T[]): Promise<readonly (T & { label?: string })[]> {
  const ids = pages.flatMap((row) => /^[0-9a-f-]{36}$/i.test(row.key) ? [row.key] : []);
  if (!ids.length) return pages;
  const named = await readCmsEntryCaptions(database, ids);
  return pages.map((row) => {
    const caption = named.get(row.key);
    if (!caption?.label && !caption?.path) return row;
    return {
      ...row,
      ...(caption.label ? { label: caption.label } : {}),
      ...(caption.path ? { path: caption.path } : {}),
    };
  });
}

async function readSiteRows(database: Database, _siteId: string, from: string, to: string, timeZone: string) {
  const db = orm(database);
  const rows = await db
    .table("analytics_rollups")
    .select(
      "timezone",
      "period_start",
      "pageviews",
      "sessions",
      "engaged_sessions",
      "new_visitors",
      "engagement_ms",
      "unique_users",
      "users_available",
      "sampled",
      "final",
      "updated_at",
    )
    .where("grain", "day")
    .where("dimension_type", "site")
    .where("period_start", ">=", from)
    .where("period_start", "<=", to)
    .orderBy("period_start")
    .getResult<{
      timezone: string;
      period_start: string;
      pageviews: number | string;
      sessions: number | string;
      engaged_sessions: number | string;
      new_visitors: number | string;
      engagement_ms: number | string;
      unique_users: number | string;
      users_available: number | string;
      sampled: number | string;
      final: number | string;
      updated_at: string;
    }>();
  return preferPeriodRows(rows.results.map((row) => ({
    ...row,
    pageviews: numberValue(row.pageviews),
    sessions: numberValue(row.sessions),
    engaged_sessions: numberValue(row.engaged_sessions),
    new_visitors: numberValue(row.new_visitors),
    engagement_ms: numberValue(row.engagement_ms),
    unique_users: numberValue(row.unique_users),
    users_available: numberValue(row.users_available),
    sampled: numberValue(row.sampled),
    final: numberValue(row.final),
  })), timeZone);
}

function sumRows(rows: readonly { pageviews: number; sessions: number; engaged_sessions: number; new_visitors: number; engagement_ms: number }[]) {
  return rows.reduce((sum, row) => ({
    pageviews: sum.pageviews + row.pageviews,
    sessions: sum.sessions + row.sessions,
    engagedSessions: sum.engagedSessions + row.engaged_sessions,
    newVisitors: sum.newVisitors + row.new_visitors,
    engagementMs: sum.engagementMs + row.engagement_ms,
  }), { pageviews: 0, sessions: 0, engagedSessions: 0, newVisitors: 0, engagementMs: 0 });
}

async function withClosedDays<T extends {
  from: string;
  to: string;
  series: { day: string; pageviews: number; sessions: number; users: number | null }[];
  totals: { pageviews: number; sessions: number; users: number | null; engagedSessions: number | null; newVisitors: number; engagementMs: number | null };
  pages: { key: string; pageviews: number }[];
  locales: { key: string; pageviews: number }[];
  channels: { key: string; pageviews: number }[];
  usersAvailable: boolean;
  sampled: boolean;
  trafficSampled: boolean;
  cumulative: boolean;
  note?: string;
  quality: { returningVisitors: number | null };
}>(database: Database, telemetry: TelemetryEngine, siteId: string, report: T, timeZone: string, chosen: Awaited<ReturnType<typeof readSiteRows>>): Promise<T> {
  if (!chosen.length) return report;
  const byDay = new Map(chosen.map((row) => [row.period_start, row]));
  const series = report.series.map((row) => {
    const closed = byDay.get(row.day);
    if (!closed) return row;
    return {
      day: row.day,
      pageviews: closed.pageviews,
      sessions: closed.sessions,
      users: closed.users_available === 1 ? closed.unique_users : null,
    };
  });
  const added = sumRows(chosen);
  const onlyClosed = report.totals.pageviews === 0 && report.from === report.to;
  const archivedDays = new Set(byDay.keys());
  const [dimensions, engagement] = await Promise.all([
    closedDayDimensions(database, report.from, report.to, archivedDays, timeZone),
    !onlyClosed && added.engagementMs > 0 && (report.totals.engagementMs ?? 0) > 0
      ? querySiteTraffic(telemetry, {
        siteId,
        ...rangeFor(report.from, report.to, timeZone),
        groupByDay: { alias: "calendarDay", timeZone },
        select: [{ aggregate: "sum", field: "engagementMs", alias: "engagementMs" }],
      })
      : undefined,
  ]);
  const engagementMs = engagement && !engagement.unavailable && engagement.rows.length > 0
    && engagement.rows.every((row) => typeof row.calendarDay === "string")
    ? added.engagementMs + engagement.rows.reduce((sum, row) =>
      sum + (archivedDays.has(String(row.calendarDay)) ? 0 : numberValue(row.engagementMs)), 0)
    : combineSupplementedEngagement(report.totals.engagementMs, added.engagementMs, onlyClosed);
  const users = onlyClosed && chosen[0]?.users_available === 1 ? chosen[0].unique_users : null;
  const newVisitors = onlyClosed ? added.newVisitors : report.totals.newVisitors + added.newVisitors;
  const calendar = calendarFromSeries(series);
  return {
    ...report,
    sampled: report.sampled || engagement?.sampled === true || chosen.some((row) => row.sampled === 1),
    trafficSampled: report.trafficSampled || chosen.some((row) => row.sampled === 1),
    usersAvailable: users != null,
    cumulative: true,
    note: [report.note, "Days with no live page views use saved daily totals. Those days have pages, languages, and channels only."].filter(Boolean).join(" "),
    series,
    ...calendar,
    totals: {
      pageviews: report.totals.pageviews + added.pageviews,
      sessions: report.totals.sessions + added.sessions,
      users,
      engagedSessions: combineSupplementedEngagement(report.totals.engagedSessions, added.engagedSessions, onlyClosed),
      newVisitors,
      engagementMs,
    },
    pages: mergeEntryPages(dimensions.pages, report.pages),
    locales: mergeCounts(dimensions.locales, report.locales, analyticsLocaleCap, true),
    channels: mergeCounts(dimensions.channels, report.channels, analyticsChannelCap, true),
    quality: {
      ...report.quality,
      bounceRate: null,
      returningVisitors: users == null ? null : Math.max(0, users - newVisitors),
    },
  };
}

function combineSupplementedEngagement(live: number | null, archived: number, onlyClosed: boolean) {
  if (onlyClosed) return archived;
  if (live == null || (live > 0 && archived > 0)) return null;
  return live + archived;
}

async function closedDayDimensions(database: Database, from: string, to: string, days: ReadonlySet<string>, timeZone: string) {
  const db = orm(database);
  const rows = await db
    .table("analytics_rollups")
    .select(
      "timezone",
      "period_start",
      "dimension_type",
      "dimension_key",
      "pageviews",
      "updated_at",
    )
    .where("grain", "day")
    .whereIn("dimension_type", ["entry", "locale", "channel"])
    .where("period_start", ">=", from)
    .where("period_start", "<=", to)
    .getResult<{
      timezone: string;
      period_start: string;
      dimension_type: string;
      dimension_key: string;
      pageviews: number | string;
      updated_at: string;
    }>();
  const sums = {
    entry: new Map<string, number>(),
    locale: new Map<string, number>(),
    channel: new Map<string, number>(),
  };
  const byDay = new Map<string, typeof rows.results>();
  for (const row of rows.results) {
    if (!days.has(row.period_start)) continue;
    const list = byDay.get(row.period_start) ?? [];
    list.push(row);
    byDay.set(row.period_start, list);
  }
  for (const list of byDay.values()) {
    const picked = preferZoneRows(list.map((row) => ({ ...row, pageviews: numberValue(row.pageviews) })), timeZone);
    for (const row of picked) {
      const bucket = row.dimension_type === "entry" ? sums.entry : row.dimension_type === "locale" ? sums.locale : sums.channel;
      bucket.set(row.dimension_key, (bucket.get(row.dimension_key) ?? 0) + row.pageviews);
    }
  }
  const listed = (counts: Map<string, number>) => [...counts].map(([key, pageviews]) => ({ key, pageviews }));
  return {
    pages: mergeEntryPages([], listed(sums.entry)),
    locales: mergeCounts([], listed(sums.locale), analyticsLocaleCap, true),
    channels: mergeCounts([], listed(sums.channel), analyticsChannelCap, true),
  };
}

function fillDays(
  from: string,
  to: string,
  rows: readonly { day: string; pageviews: number; sessions: number; users: number | null }[],
) {
  const byDay = new Map<string, { day: string; pageviews: number; sessions: number; users: number | null }>();
  for (const row of rows) {
    const current = byDay.get(row.day);
    byDay.set(row.day, current ? {
      day: row.day,
      pageviews: current.pageviews + row.pageviews,
      sessions: current.sessions + row.sessions,
      users: current.users ?? row.users,
    } : row);
  }
  const filled: { day: string; pageviews: number; sessions: number; users: number | null }[] = [];
  let day = from;
  for (let guard = 0; day <= to && guard < analyticsMaxRangeDays; guard += 1) {
    filled.push(byDay.get(day) ?? { day, pageviews: 0, sessions: 0, users: null });
    day = nextLocalDay(day);
  }
  return filled;
}

function rangeFor(from: string, to: string, timeZone: string) {
  return { start: localDayUtcRange(from, timeZone).start, end: localDayUtcRange(to, timeZone).end };
}

function previousDay(day: string) {
  return previousLocalDay(day);
}

async function withComparisons<T extends {
  from: string;
  to: string;
  trafficSampled: boolean;
  trafficAvailable: boolean;
  archivedTimezoneMismatch?: boolean;
  cumulative: boolean;
  note?: string;
  totals: { pageviews: number; sessions: number; users: number | null };
  quality: { pagesPerSession: number | null; pagesPerUser: number | null };
}>(
  database: Database,
  telemetry: TelemetryEngine,
  siteId: string,
  report: T,
  timeZone: string,
  retentionStart: string,
) {
  const [comparison, yearAgo] = await Promise.all([
    periodSnapshot(database, telemetry, siteId, shiftedWindow(report.from, report.to), timeZone, retentionStart),
    periodSnapshot(database, telemetry, siteId, { from: previousCalendarYear(report.from), to: previousCalendarYear(report.to) }, timeZone, retentionStart),
  ]);
  const { archivedTimezoneMismatch, ...publicReport } = report;
  const { trafficSampled } = publicReport;
  const sampledComparison = trafficSampled || comparison.sampled || yearAgo.sampled;
  const note = [
    report.note ?? comparison.unavailable ?? yearAgo.unavailable,
    sampledComparison ? "Comparisons are unavailable for sampled traffic." : undefined,
    report.cumulative ? "Saved daily totals may use earlier counting rules." : undefined,
  ].filter(Boolean).join(" ");
  return {
    ...publicReport,
    ...(note ? { note } : {}),
    comparison: !report.trafficAvailable || archivedTimezoneMismatch || trafficSampled || comparison.sampled ? null : comparison.snapshot,
    yearAgo: !report.trafficAvailable || archivedTimezoneMismatch || trafficSampled || yearAgo.sampled ? null : yearAgo.snapshot,
    quality: {
      ...report.quality,
      pagesPerSession: report.cumulative && trafficSampled ? null : ratio(report.totals.pageviews, report.totals.sessions),
      pagesPerUser: trafficSampled ? null : ratio(report.totals.pageviews, report.totals.users ?? 0),
    },
  };
}

async function periodSnapshot(
  database: Database,
  telemetry: TelemetryEngine,
  siteId: string,
  input: { from: string; to: string },
  timeZone: string,
  retentionStart: string,
) {
  if (input.from > input.to) return { snapshot: null, sampled: false, unavailable: undefined as string | undefined };
  const scope = input.to < retentionStart ? "rollup" : input.from >= retentionStart ? "telemetry" : "mixed";
  if (scope === "telemetry") {
    const totals = await trafficCounts(telemetry, siteId, rangeFor(input.from, input.to, timeZone));
    if (totals.unavailable || totals.sampled) return { snapshot: null, sampled: totals.sampled, unavailable: totals.unavailable };
    const [series, storedDays] = await Promise.all([
      dailySeries(telemetry, siteId, input.from, input.to, timeZone),
      readSiteRows(database, siteId, input.from, input.to, timeZone),
    ]);
    if (series.unavailable) return { snapshot: null, sampled: totals.sampled || series.sampled, unavailable: series.unavailable };
    if (series.sampled) return { snapshot: null, sampled: true, unavailable: undefined };
    const row = totals.rows[0];
    const extra = closedSupplement(series.rows, storedDays.filter((row) => row.timezone === timeZone));
    const users = extra.count > 0
      ? (input.from === input.to && extra.replaced?.users_available === 1 ? extra.replaced.unique_users : null)
      : numberValue(row?.users);
    return {
      snapshot: {
        from: input.from,
        to: input.to,
        ...counted(
          numberValue(row?.pageviews) + extra.pageviews,
          numberValue(row?.sessions) + extra.sessions,
          users,
          numberValue(row?.newVisitors) + extra.newVisitors,
        ),
      },
      sampled: totals.sampled || series.sampled || extra.sampled,
      unavailable: undefined,
    };
  }
  const rollupEnd = scope === "rollup" ? input.to : previousDay(retentionStart);
  const days = await readSiteRows(database, siteId, input.from, rollupEnd, timeZone);
  if (!days.length) return { snapshot: null, sampled: false, unavailable: undefined };
  if (days.some((row) => row.timezone !== timeZone)) {
    return { snapshot: null, sampled: false, unavailable: archivedTimezoneNote };
  }
  const stored = sumRows(days);
  const single = input.from === input.to ? days[0] : undefined;
  if (scope === "rollup") {
    return {
      snapshot: {
        from: input.from,
        to: input.to,
        ...counted(stored.pageviews, stored.sessions, single?.users_available === 1 ? single.unique_users : null, stored.newVisitors),
      },
      sampled: days.some((row) => row.sampled === 1),
      unavailable: undefined,
    };
  }
  const live = await trafficCounts(telemetry, siteId, rangeFor(retentionStart, input.to, timeZone));
  if (live.unavailable || live.sampled) return { snapshot: null, sampled: live.sampled, unavailable: live.unavailable };
  const liveSeries = await dailySeries(telemetry, siteId, retentionStart, input.to, timeZone);
  if (liveSeries.unavailable) return { snapshot: null, sampled: live.sampled || liveSeries.sampled, unavailable: liveSeries.unavailable };
  if (liveSeries.sampled) return { snapshot: null, sampled: true, unavailable: undefined };
  const row = live.rows[0];
  const closed = await readSiteRows(database, siteId, retentionStart, input.to, timeZone);
  const extra = closedSupplement(liveSeries.rows, closed.filter((row) => row.timezone === timeZone));
  const livePageviews = numberValue(row?.pageviews) + extra.pageviews;
  const liveSessions = numberValue(row?.sessions) + extra.sessions;
  const liveNewVisitors = numberValue(row?.newVisitors) + extra.newVisitors;
  const sampled = live.sampled || liveSeries.sampled || extra.sampled || days.some((row) => row.sampled === 1);
  return {
    snapshot: {
      from: input.from,
      to: input.to,
      ...counted(stored.pageviews + livePageviews, stored.sessions + liveSessions, null, stored.newVisitors + liveNewVisitors),
    },
    sampled,
    unavailable: undefined,
  };
}

function shiftedWindow(from: string, to: string) {
  const span = localDaySpan(from, to);
  let start = previousLocalDay(from);
  for (let index = 1; index < span; index += 1) start = previousLocalDay(start);
  return { from: start, to: previousLocalDay(from) };
}

function closedSupplement(
  series: readonly { day: string; pageviews: number; sessions: number }[],
  closed: readonly { period_start: string; pageviews: number; sessions: number; new_visitors: number; unique_users: number; users_available: number; sampled: number }[],
) {
  const byDay = new Map(closed.map((row) => [row.period_start, row]));
  const extra = { pageviews: 0, sessions: 0, newVisitors: 0, sampled: false, count: 0, replaced: undefined as (typeof closed)[number] | undefined };
  for (const row of series) {
    if (row.pageviews > 0 || row.sessions > 0) continue;
    const stored = byDay.get(row.day);
    if (!stored || stored.pageviews <= 0) continue;
    extra.pageviews += stored.pageviews;
    extra.sessions += stored.sessions;
    extra.newVisitors += stored.new_visitors;
    extra.sampled = extra.sampled || stored.sampled === 1;
    extra.replaced = stored;
    extra.count += 1;
  }
  return extra;
}

function counted(pageviews: number, sessions: number, users: number | null, newVisitors: number) {
  return { pageviews, sessions, users, newVisitors };
}

function ratio(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 10) / 10 : null;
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
