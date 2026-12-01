import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import { querySiteTraffic } from "./queries.ts";
import { localDay, localDaySpan, localDayUtcRange, nextLocalDay, previousLocalDay } from "./time.ts";

type Row = { key: string; pageviews: number };
type Part = { sampled: boolean; unavailable?: string; rows: Row[] };

export type AnalyticsFacts = {
  sources: Row[];
  referrers: Row[];
  campaigns: Row[];
  landingPages: Row[];
  pageEngagement: Row[];
  operatingSystems: Row[];
  regions: Row[];
  screens: Row[];
  hours: Row[];
  clicks: Row[];
  externals: Row[];
  copies: Row[];
  shares: Row[];
  downloads: Row[];
  videos: Row[];
  scrolls: Row[];
  searches: Row[];
  searchMisses: Row[];
  searchClicks: Row[];
  conversions: Row[];
  features: Row[];
  vitals: { key: string; pageviews: number; metric: number }[];
  errors: Row[];
  weekday: { pageviews: number; sessions: number };
  weekend: { pageviews: number; sessions: number };
  weeks: { key: string; pageviews: number; sessions: number }[];
  months: { key: string; pageviews: number; sessions: number }[];
  comparison: { from: string; to: string; pageviews: number; sessions: number; users: number | null; newVisitors: number } | null;
  quality: {
    returningVisitors: number | null;
    activeUsers7: number | null;
    activeUsers30: number | null;
    bounceRate: number | null;
    pagesPerSession: number | null;
    pagesPerUser: number | null;
  };
  retention: {
    available: boolean;
    note?: string;
    cohorts: { day: string; users: number; day1: number | null; day7: number | null; day30: number | null }[];
    frequency: Row[];
    gaps: Row[];
    streaks: Row[];
  };
};

export function emptyAnalyticsFacts(): AnalyticsFacts {
  return {
    sources: [],
    referrers: [],
    campaigns: [],
    landingPages: [],
    pageEngagement: [],
    operatingSystems: [],
    regions: [],
    screens: [],
    hours: [],
    clicks: [],
    externals: [],
    copies: [],
    shares: [],
    downloads: [],
    videos: [],
    scrolls: [],
    searches: [],
    searchMisses: [],
    searchClicks: [],
    conversions: [],
    features: [],
    vitals: [],
    errors: [],
    weekday: { pageviews: 0, sessions: 0 },
    weekend: { pageviews: 0, sessions: 0 },
    weeks: [],
    months: [],
    comparison: null,
    quality: { returningVisitors: null, activeUsers7: null, activeUsers30: null, bounceRate: null, pagesPerSession: null, pagesPerUser: null },
    retention: { available: false, cohorts: [], frequency: [], gaps: [], streaks: [] },
  };
}

export function calendarFromSeries(series: readonly { day: string; pageviews: number; sessions: number }[]) {
  const weekday = { pageviews: 0, sessions: 0 };
  const weekend = { pageviews: 0, sessions: 0 };
  const weeks = new Map<string, { key: string; pageviews: number; sessions: number }>();
  const months = new Map<string, { key: string; pageviews: number; sessions: number }>();
  for (const row of series) {
    const date = new Date(`${row.day}T00:00:00Z`);
    const day = date.getUTCDay();
    const bucket = day === 0 || day === 6 ? weekend : weekday;
    bucket.pageviews += row.pageviews;
    bucket.sessions += row.sessions;
    addBucket(weeks, weekKey(row.day), row);
    addBucket(months, row.day.slice(0, 7), row);
  }
  return {
    weekday,
    weekend,
    weeks: [...weeks.values()],
    months: [...months.values()],
  };
}

export async function loadAnalyticsFacts(
  telemetry: TelemetryEngine,
  input: Readonly<{ siteId: string; from: string; to: string; pageviews: number; sessions: number; users: number | null; newVisitors: number; sessionsSampled?: boolean }>,
  timeZone: string,
  retentionStart: string,
): Promise<{ sampled: boolean; unavailable?: string; facts: AnalyticsFacts }> {
  const range = rangeFor(input.from, input.to, timeZone);
  const pageview = [{ field: "event", op: "eq" as const, value: "page_view" }];
  const [sources, referrers, campaigns, landingPages, pageEngagement, operatingSystems, regions, screens, hours, actions, vitals, bounce, active7, active30] = await Promise.all([
    grouped(telemetry, input.siteId, range, "source", pageview),
    grouped(telemetry, input.siteId, range, "referrerHost", pageview, 21),
    grouped(telemetry, input.siteId, range, "campaign", pageview, 21),
    grouped(telemetry, input.siteId, range, "path", [...pageview, { field: "pageSequence", op: "eq", value: 1 }]),
    summed(telemetry, input.siteId, range, "path", "engagementMs"),
    grouped(telemetry, input.siteId, range, "os", pageview),
    grouped(telemetry, input.siteId, range, "region", pageview),
    grouped(telemetry, input.siteId, range, "screen", pageview),
    querySiteTraffic(telemetry, {
      siteId: input.siteId,
      start: range.start,
      end: range.end,
      select: [{ aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" }],
      extra: pageview,
      groupByHour: { alias: "calendarHour", timeZone },
    }),
    querySiteTraffic(telemetry, {
      siteId: input.siteId,
      start: range.start,
      end: range.end,
      select: [{ aggregate: "count", alias: "pageviews" }],
      extra: [{ field: "action", op: "ne", value: "" }, { field: "event", op: "ne", value: "vital" }],
      groupBy: ["event", "action"],
      orderBy: { alias: "pageviews", direction: "desc" },
      limit: 1000,
    }),
    querySiteTraffic(telemetry, {
      siteId: input.siteId,
      start: range.start,
      end: range.end,
      select: [{ aggregate: "count", alias: "pageviews" }, { aggregate: "sum", field: "metric", alias: "metric" }],
      extra: [{ field: "event", op: "eq", value: "vital" }],
      groupBy: ["action"],
      orderBy: { alias: "pageviews", direction: "desc" },
      limit: 20,
    }),
    bounceRate(telemetry, input.siteId, range, input.sessions, input.sessionsSampled === true),
    activeUsers(telemetry, input.siteId, shiftDay(input.to, -6), input.to, timeZone, retentionStart),
    activeUsers(telemetry, input.siteId, shiftDay(input.to, -29), input.to, timeZone, retentionStart),
  ]);
  const behavior = splitActions(actions);
  const actionNote = !actions.unavailable && actions.rows.length >= 1000
    ? "Action counts stop at 1000 event and action pairs."
    : undefined;
  const retention = await readRetention(telemetry, input, timeZone);
  const parts = [sources, referrers, campaigns, landingPages, pageEngagement, operatingSystems, regions, screens, hours, behavior];
  const unavailable = parts.map((part) => part.unavailable).find(Boolean)
    ?? actions.unavailable
    ?? vitals.unavailable
    ?? bounce.unavailable
    ?? active7.unavailable
    ?? active30.unavailable
    ?? actionNote;
  return {
    sampled: parts.some((part) => part.sampled) || actions.sampled || vitals.sampled || bounce.sampled || active7.sampled || active30.sampled || retention.sampled,
    ...(unavailable ? { unavailable } : {}),
    facts: {
      ...emptyAnalyticsFacts(),
      sources: sources.rows,
      referrers: referrers.rows.filter((row) => row.key).slice(0, 20),
      campaigns: campaigns.rows.filter((row) => row.key).slice(0, 20),
      landingPages: landingPages.rows,
      pageEngagement: pageEngagement.rows.filter((row) => row.key && row.pageviews > 0),
      operatingSystems: operatingSystems.rows,
      regions: regions.rows,
      screens: screens.rows,
      hours: hours.unavailable ? [] : filledHours(hours.rows.map((row) => ({ key: String(Number(row.calendarHour)), pageviews: numberValue(row.pageviews) }))),
      ...behavior.rows,
      vitals: vitals.rows.flatMap((row) => {
        const key = String(row.action ?? "");
        return key ? [{ key, pageviews: numberValue(row.pageviews), metric: numberValue(row.metric) }] : [];
      }),
      errors: behavior.rows.errors,
      quality: {
        returningVisitors: input.users == null ? null : Math.max(0, input.users - input.newVisitors),
        activeUsers7: active7.users,
        activeUsers30: active30.users,
        bounceRate: bounce.rate,
        pagesPerSession: input.sessions > 0 ? Math.round((input.pageviews / input.sessions) * 10) / 10 : null,
        pagesPerUser: input.users != null && input.users > 0 ? Math.round((input.pageviews / input.users) * 10) / 10 : null,
      },
      retention: {
        available: retention.available,
        ...(retention.note ? { note: retention.note } : {}),
        cohorts: retention.cohorts,
        frequency: retention.frequency,
        gaps: retention.gaps,
        streaks: retention.streaks,
      },
    },
  };
}

function splitActions(result: Awaited<ReturnType<typeof querySiteTraffic>>) {
  const rows = {
    clicks: [] as Row[],
    externals: [] as Row[],
    copies: [] as Row[],
    shares: [] as Row[],
    downloads: [] as Row[],
    videos: [] as Row[],
    scrolls: [] as Row[],
    searches: [] as Row[],
    searchMisses: [] as Row[],
    searchClicks: [] as Row[],
    conversions: [] as Row[],
    features: [] as Row[],
    errors: [] as Row[],
  };
  const lists: Record<string, Row[]> = {
    click: rows.clicks,
    external: rows.externals,
    copy: rows.copies,
    share: rows.shares,
    download: rows.downloads,
    video: rows.videos,
    scroll: rows.scrolls,
    search: rows.searches,
    "search-empty": rows.searchMisses,
    "search-click": rows.searchClicks,
    conversion: rows.conversions,
    feature: rows.features,
    error: rows.errors,
  };
  for (const row of result.rows) {
    const list = lists[String(row.event ?? "")];
    const key = String(row.action ?? "");
    if (!list || !key) continue;
    list.push({ key, pageviews: numberValue(row.pageviews) });
  }
  return { sampled: result.sampled, unavailable: result.unavailable, rows };
}

async function readRetention(
  telemetry: TelemetryEngine,
  input: Readonly<{ siteId: string; from: string; to: string; users: number | null }>,
  timeZone: string,
) {
  const empty = { available: false, sampled: false, note: undefined as string | undefined, cohorts: [] as AnalyticsFacts["retention"]["cohorts"], frequency: [] as Row[], gaps: [] as Row[], streaks: [] as Row[] };
  if (localDaySpan(input.from, input.to) > 31) {
    return { ...empty, note: "Retention is calculated for ranges up to 31 days." };
  }
  const today = localDay(new Date(), timeZone);
  const lastComplete = previousLocalDay(today);
  if (input.from > today) return empty;
  const last = minDay(shiftDay(input.to, 30), today);
  const range = rangeFor(input.from, last, timeZone);
  const result = await querySiteTraffic(telemetry, {
    siteId: input.siteId,
    start: range.start,
    end: range.end,
    select: [{ aggregate: "count", alias: "hits" }],
    extra: [{ field: "event", op: "eq", value: "page_view" }],
    groupBy: ["visitorHash"],
    groupByDay: { alias: "calendarDay", timeZone },
    limit: 1000,
  });
  if (result.unavailable) return { ...empty, note: result.unavailable };
  if (result.sampled || result.rows.length >= 1000) {
    return { ...empty, sampled: result.sampled, note: "Retention is omitted when the visitor list is sampled or reaches the 1000-row limit." };
  }
  const byDay = new Map<string, Set<string>>();
  for (const row of result.rows) {
    const day = String(row.calendarDay ?? "");
    const visitor = String(row.visitorHash ?? "");
    if (!day || !visitor) continue;
    const set = byDay.get(day) ?? new Set<string>();
    set.add(visitor);
    byDay.set(day, set);
  }
  const cohorts = [];
  for (let day = input.from; day <= minDay(input.to, today); day = nextLocalDay(day)) {
    const users = byDay.get(day) ?? new Set<string>();
    cohorts.push({
      day,
      users: users.size,
      day1: overlap(users, byDay, shiftDay(day, 1), lastComplete),
      day7: overlap(users, byDay, shiftDay(day, 7), lastComplete),
      day30: overlap(users, byDay, shiftDay(day, 30), lastComplete),
    });
  }
  const visits = new Map<string, string[]>();
  for (let day = input.from; day <= minDay(input.to, today); day = nextLocalDay(day)) {
    for (const visitor of byDay.get(day) ?? []) {
      const days = visits.get(visitor) ?? [];
      days.push(day);
      visits.set(visitor, days);
    }
  }
  const frequency = new Map<string, number>([["1", 0], ["2", 0], ["3-6", 0], ["7+", 0]]);
  const gaps = new Map<string, number>([["1", 0], ["2-7", 0], ["8-30", 0], ["31+", 0]]);
  const streaks = new Map<string, number>([["1", 0], ["2", 0], ["3-6", 0], ["7+", 0]]);
  for (const days of visits.values()) {
    const count = days.length;
    const bucket = count >= 7 ? "7+" : count >= 3 ? "3-6" : String(count);
    frequency.set(bucket, (frequency.get(bucket) ?? 0) + 1);
    let run = 1;
    let longest = 1;
    for (let index = 1; index < days.length; index += 1) {
      const gap = localDaySpan(days[index - 1] ?? days[0] ?? input.from, days[index] ?? input.from) - 1;
      const key = gap <= 1 ? "1" : gap <= 7 ? "2-7" : gap <= 30 ? "8-30" : "31+";
      gaps.set(key, (gaps.get(key) ?? 0) + 1);
      run = gap === 1 ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    const streak = longest >= 7 ? "7+" : longest >= 3 ? "3-6" : String(longest);
    streaks.set(streak, (streaks.get(streak) ?? 0) + 1);
  }
  return {
    available: true,
    sampled: false,
    note: undefined,
    cohorts,
    frequency: [...frequency].map(([key, pageviews]) => ({ key, pageviews })),
    gaps: [...gaps].map(([key, pageviews]) => ({ key, pageviews })),
    streaks: [...streaks].map(([key, pageviews]) => ({ key, pageviews })),
  };
}

function overlap(users: ReadonlySet<string>, byDay: ReadonlyMap<string, Set<string>>, day: string, lastComplete: string) {
  if (day > lastComplete) return null;
  const later = byDay.get(day);
  if (!later) return 0;
  let count = 0;
  for (const visitor of users) if (later.has(visitor)) count += 1;
  return count;
}

async function bounceRate(
  telemetry: TelemetryEngine,
  siteId: string,
  range: { start: Date; end: Date },
  sessions: number,
  sessionsSampled: boolean,
) {
  if (sessionsSampled || sessions <= 0 || sessions >= 1000) return { rate: null as number | null, sampled: false, unavailable: undefined as string | undefined };
  const started = [
    { field: "sessionStartedAt", op: "gte" as const, value: range.start.getTime() },
    { field: "sessionStartedAt", op: "lt" as const, value: range.end.getTime() },
  ];
  const end = new Date(range.end.getTime() + 90 * 24 * 60 * 60 * 1000);
  const [openings, secondPage, engaged] = await Promise.all([
    querySiteTraffic(telemetry, {
      siteId,
      start: range.start,
      end: range.end,
      select: [{ aggregate: "count", alias: "hits" }],
      extra: [{ field: "event", op: "eq", value: "page_view" }, { field: "pageSequence", op: "eq", value: 1 }],
      groupBy: ["sessionId"],
      limit: 1000,
    }),
    querySiteTraffic(telemetry, {
      siteId,
      start: range.start,
      end,
      select: [{ aggregate: "count", alias: "hits" }],
      extra: [{ field: "event", op: "eq", value: "page_view" }, { field: "pageSequence", op: "gte", value: 2 }, ...started],
      groupBy: ["sessionId"],
      limit: 1000,
    }),
    querySiteTraffic(telemetry, {
      siteId,
      start: range.start,
      end,
      select: [{ aggregate: "count", alias: "hits" }],
      extra: [{ field: "engaged", op: "eq", value: 1 }, ...started],
      groupBy: ["sessionId"],
      limit: 1000,
    }),
  ]);
  const parts = [openings, secondPage, engaged];
  const unavailable = openings.unavailable ?? secondPage.unavailable ?? engaged.unavailable;
  const sampled = parts.some((part) => part.sampled);
  const eligible = new Set(openings.rows.map((row) => String(row.sessionId ?? "")).filter(Boolean));
  if (unavailable || sampled || parts.some((part) => part.rows.length >= 1000) || eligible.size !== sessions) {
    return { rate: null, sampled, unavailable };
  }
  const stayed = new Set([...secondPage.rows, ...engaged.rows]
    .map((row) => String(row.sessionId ?? ""))
    .filter((id) => eligible.has(id)));
  return { rate: (eligible.size - stayed.size) / eligible.size, sampled: false, unavailable: undefined };
}

async function activeUsers(
  telemetry: TelemetryEngine,
  siteId: string,
  from: string,
  to: string,
  timeZone: string,
  retentionStart: string,
) {
  if (from < retentionStart || to < from) return { users: null as number | null, sampled: false, unavailable: undefined as string | undefined };
  const range = rangeFor(from, to, timeZone);
  const result = await querySiteTraffic(telemetry, {
    siteId,
    start: range.start,
    end: range.end,
    select: [{ aggregate: "countDistinct", field: "visitorHash", alias: "users" }],
    extra: [{ field: "event", op: "eq", value: "page_view" }],
  });
  return { users: result.unavailable ? null : numberValue(result.rows[0]?.users), sampled: result.sampled, unavailable: result.unavailable };
}

async function grouped(
  telemetry: TelemetryEngine,
  siteId: string,
  range: { start: Date; end: Date },
  field: string,
  extra: { field: string; op: "eq" | "gte" | "lt"; value: string | number }[],
  limit = 20,
): Promise<Part> {
  const result = await querySiteTraffic(telemetry, {
    siteId,
    start: range.start,
    end: range.end,
    select: [{ aggregate: "countDistinct", field: "pageviewId", alias: "pageviews" }],
    extra,
    groupBy: [field],
    orderBy: { alias: "pageviews", direction: "desc" },
    limit,
  });
  return {
    sampled: result.sampled,
    unavailable: result.unavailable,
    rows: result.rows.flatMap((row) => {
      const key = String(row[field] ?? "");
      return key ? [{ key, pageviews: numberValue(row.pageviews) }] : [];
    }),
  };
}

async function summed(
  telemetry: TelemetryEngine,
  siteId: string,
  range: { start: Date; end: Date },
  field: string,
  metric: string,
): Promise<Part> {
  const result = await querySiteTraffic(telemetry, {
    siteId,
    start: range.start,
    end: range.end,
    select: [{ aggregate: "sum", field: metric, alias: "pageviews" }],
    groupBy: [field],
    orderBy: { alias: "pageviews", direction: "desc" },
    limit: 20,
  });
  return {
    sampled: result.sampled,
    unavailable: result.unavailable,
    rows: result.rows.flatMap((row) => {
      const key = String(row[field] ?? "");
      return key ? [{ key, pageviews: numberValue(row.pageviews) }] : [];
    }),
  };
}

function filledHours(rows: readonly Row[]) {
  const byHour = new Map(rows.map((row) => [String(row.key), row.pageviews]));
  return Array.from({ length: 24 }, (_, hour) => ({ key: String(hour), pageviews: byHour.get(String(hour)) ?? 0 }));
}

function rangeFor(from: string, to: string, timeZone: string) {
  return { start: localDayUtcRange(from, timeZone).start, end: localDayUtcRange(to, timeZone).end };
}

function shiftDay(day: string, amount: number) {
  let cursor = day;
  const step = amount < 0 ? previousLocalDay : nextLocalDay;
  for (let index = 0; index < Math.abs(amount); index += 1) cursor = step(cursor);
  return cursor;
}

function minDay(left: string, right: string) {
  return left < right ? left : right;
}

function weekKey(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() - weekday + 1);
  return date.toISOString().slice(0, 10);
}

function addBucket(target: Map<string, { key: string; pageviews: number; sessions: number }>, key: string, row: { pageviews: number; sessions: number }) {
  const current = target.get(key) ?? { key, pageviews: 0, sessions: 0 };
  current.pageviews += row.pageviews;
  current.sessions += row.sessions;
  target.set(key, current);
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
