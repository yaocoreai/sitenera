import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { analyticsMaxRangeDays, firstRetainedLocalDay, localDay, localDaySpan, localDayUtcRange, nextLocalDay } from "../analytics/service.ts";
import { programTimeZone } from "../../common/time/zone.ts";
import { cmsConfigFrom, readSiteRecord } from "../cms/service.ts";
import {
  chatActivityCount,
  chatActivityRetentionDays,
  queryChatActivity,
  emptyChatActivityTotals,
  type ChatActivityCount,
  type ChatActivityTotals,
} from "./activity.ts";
import { ChatError } from "./errors.ts";
import { chatMark, type ChatMark } from "./mark.ts";
import { isMessageId } from "./cards.ts";
import { keywordList } from "./knowledge.ts";
import { measureChatDay, type ChatActivityRanks } from "./rollup.ts";

const displayCap = 8;

export type ChatActivityRank = Readonly<{ key: string; label: string; count: number }>;

export type ChatActivityMarks = Readonly<{ pending: number; useful: number; spam: number }>;

export type ChatActivityReport = Readonly<{
  from: string;
  to: string;
  timezone: string;
  sampled: boolean;
  unavailable: boolean;
  scope: "rollup" | "live" | "mixed";
  totals: ChatActivityTotals;
  series: readonly (ChatActivityTotals & { readonly day: string })[];
  pages: readonly ChatActivityRank[];
  locales: readonly ChatActivityRank[];
  cards: readonly ChatActivityRank[];
  submissions: readonly ChatActivityRank[];
  keywords: readonly ChatActivityRank[];
  conversationMarks: ChatActivityMarks;
  submissionMarks: ChatActivityMarks;
}>;

type StoredSite = ChatActivityTotals & { sampled: number; final: number };

export async function readChatActivity(
  database: Database,
  telemetry: TelemetryEngine,
  input: Readonly<{ from: string; to: string }>,
  now = new Date(),
): Promise<ChatActivityReport> {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (!site) throw new ChatError(404, "chat_site", "Site was not found");
  const timezone = programTimeZone;
  if (input.from > input.to || localDaySpan(input.from, input.to) === 0) {
    throw new ChatError(400, "chat_activity", "Invalid date range");
  }
  if (localDaySpan(input.from, input.to) > analyticsMaxRangeDays) {
    throw new ChatError(400, "chat_activity", "Date range is too long");
  }
  const db = orm(database);
  const stored = await db
    .table("chat_rollups")
    .select(
      "period_start",
      "opens",
      "conversations",
      "questions",
      "cards",
      "submissions",
      "searches",
      "empty_searches",
      "failures",
      "sampled",
      "final",
    )
    .where("grain", "day")
    .where("dimension_type", "site")
    .where("dimension_key", "")
    .where("timezone", timezone)
    .where("period_start", ">=", input.from)
    .where("period_start", "<=", input.to)
    .getResult<StoredRow>();
  const dimensions = await db
    .table("chat_rollups")
    .select(
      "period_start",
      "dimension_type",
      "dimension_key",
      "opens",
      "cards",
      "submissions",
      "searches",
    )
    .where("grain", "day")
    .where("timezone", timezone)
    .where("dimension_type", "<>", "site")
    .where("period_start", ">=", input.from)
    .where("period_start", "<=", input.to)
    .getResult<DimensionRow>();
  const sites = new Map((stored.results ?? []).map((row) => [row.period_start, siteOf(row)]));
  const byDay = new Map<string, DimensionRow[]>();
  for (const row of dimensions.results ?? []) {
    const list = byDay.get(row.period_start) ?? [];
    list.push(row);
    byDay.set(row.period_start, list);
  }
  const spanStart = localDayUtcRange(input.from, timezone).start;
  const spanEnd = localDayUtcRange(input.to, timezone).end;
  const firstLive = firstRetainedLocalDay(now, timezone, chatActivityRetentionDays);
  const today = localDay(now, timezone);
  const liveFrom = input.from > firstLive ? input.from : firstLive;
  const liveTo = input.to < today ? input.to : today;
  const pendingDays: string[] = [];
  for (let day = liveFrom; day <= liveTo; day = nextLocalDay(day)) {
    if (sites.get(day)?.final !== 1) pendingDays.push(day);
  }
  const [activityDays, conversations, questions] = await Promise.all([
    pendingDays.length === 0 ? null : queryChatActivity(telemetry, {
      start: localDayUtcRange(pendingDays[0]!, timezone).start,
      end: localDayUtcRange(pendingDays.at(-1)!, timezone).end,
      select: [{ aggregate: "count", alias: "total" }],
      groupByDay: { alias: "calendarDay", timeZone: timezone },
    }),
    countRecordsByDay(database, "chat_conversations", spanStart, spanEnd),
    countRecordsByDay(database, "chat_messages", spanStart, spanEnd),
  ]);
  const measuredDays = new Set(activityDays?.rows.map((row) => row.calendarDay));
  const series: (ChatActivityTotals & { day: string })[] = [];
  const ranks: Record<keyof ChatActivityRanks, Map<string, number>> = {
    path: new Map(),
    locale: new Map(),
    card: new Map(),
    submission: new Map(),
    keyword: new Map(),
  };
  let sampled = false;
  let unavailable = false;
  let finalDays = 0;
  let liveDays = 0;
  for (let day = input.from, guard = 0; day <= input.to && guard < analyticsMaxRangeDays; guard += 1) {
    const snapshot = sites.get(day);
    if (snapshot?.final === 1) {
      finalDays += 1;
      series.push({ day, ...totalsOf(snapshot) });
      if (snapshot.sampled) sampled = true;
      addStoredRanks(ranks, byDay.get(day) ?? []);
    } else {
      liveDays += 1;
      const records = { conversations: conversations.get(day) ?? 0, questions: questions.get(day) ?? 0 };
      const eligible = day >= liveFrom && day <= liveTo;
      const measured = eligible && !activityDays?.unavailable && (activityDays?.sampled || measuredDays.has(day))
        ? await measureChatDay(database, telemetry, timezone, day)
        : undefined;
      if (!measured || measured.unavailable) {
        const historyUnavailable = day < firstLive || (eligible && Boolean(activityDays?.unavailable || measured?.unavailable));
        const fallback = (historyUnavailable ? snapshot : undefined) ?? { ...emptyChatActivityTotals(), sampled: 0, final: 0 };
        series.push({ day, ...totalsOf(fallback), ...records });
        unavailable ||= historyUnavailable;
        sampled ||= Boolean(fallback.sampled);
        if (historyUnavailable) addStoredRanks(ranks, byDay.get(day) ?? []);
      } else {
        series.push({ day, ...measured.totals, ...records });
        if (measured.sampled) sampled = true;
        addLiveRanks(ranks, measured.ranks);
      }
    }
    day = nextLocalDay(day);
  }
  const [conversationMarks, submissionMarks] = await Promise.all([
    countMarks(database, "chat_conversations", spanStart, spanEnd),
    countMarks(database, "chat_submissions", spanStart, spanEnd),
  ]);
  const pages = await namedRanks(database, "path", topCounts(ranks.path));
  const locales = await namedRanks(database, "locale", topCounts(ranks.locale));
  const cards = await namedRanks(database, "card", topCounts(ranks.card));
  const submissions = await namedRanks(database, "submission", topCounts(ranks.submission));
  const keywords = await namedRanks(database, "keyword", topCounts(ranks.keyword));
  return {
    from: input.from,
    to: input.to,
    timezone,
    sampled,
    unavailable,
    scope: finalDays > 0 && liveDays > 0 ? "mixed" : finalDays > 0 ? "rollup" : "live",
    totals: series.reduce((sum, row) => addTotals(sum, row), emptyChatActivityTotals()),
    series,
    pages,
    locales,
    cards,
    submissions,
    keywords,
    conversationMarks,
    submissionMarks,
  };
}

async function countRecordsByDay(database: Database, table: "chat_conversations" | "chat_messages", start: Date, end: Date) {
  const query = orm(database).table(table)
    .selectRaw("substr(created_at, 1, 10) as day, count(*) as count")
    .whereRaw("created_at >= ? and created_at < ?");
  const rows = await (table === "chat_messages" ? query.whereRaw("role = 'user'") : query)
    .groupByRaw("substr(created_at, 1, 10)")
    .statement(start.toISOString(), end.toISOString())
    .all<{ day: string; count: number }>();
  return new Map(rows.results.map(({ day, count }) => [day, chatActivityCount(count)]));
}

async function countMarks(database: Database, table: "chat_conversations" | "chat_submissions", start: Date, end: Date) {
  const db = orm(database);
  const listed = await db
    .table(fromExpression(table))
    .selectRaw("mark, count(*) as count")
    .whereRaw("created_at >= ? and created_at < ?")
    .groupByRaw("mark")
    .statement(start.toISOString(), end.toISOString())
    .all<{ mark: string; count: number }>();
  const marks: Record<ChatMark, number> = { pending: 0, useful: 0, spam: 0 };
  for (const row of listed.results ?? []) marks[chatMark(row.mark)] += chatActivityCount(row.count);
  return marks;
}

function siteOf(row: StoredRow): StoredSite {
  return { ...totalsOf(row), sampled: chatActivityCount(row.sampled) > 0 ? 1 : 0, final: chatActivityCount(row.final) > 0 ? 1 : 0 };
}

function totalsOf(row: Readonly<{
  opens: unknown;
  conversations: unknown;
  questions: unknown;
  cards: unknown;
  submissions: unknown;
  searches: unknown;
  failures: unknown;
  emptySearches?: unknown;
  empty_searches?: unknown;
}>): ChatActivityTotals {
  return {
    opens: chatActivityCount(row.opens),
    conversations: chatActivityCount(row.conversations),
    questions: chatActivityCount(row.questions),
    cards: chatActivityCount(row.cards),
    submissions: chatActivityCount(row.submissions),
    searches: chatActivityCount(row.searches),
    emptySearches: chatActivityCount(row.emptySearches ?? row.empty_searches),
    failures: chatActivityCount(row.failures),
  };
}

function addTotals(left: ChatActivityTotals, right: ChatActivityTotals): ChatActivityTotals {
  return {
    opens: left.opens + right.opens,
    conversations: left.conversations + right.conversations,
    questions: left.questions + right.questions,
    cards: left.cards + right.cards,
    submissions: left.submissions + right.submissions,
    searches: left.searches + right.searches,
    emptySearches: left.emptySearches + right.emptySearches,
    failures: left.failures + right.failures,
  };
}

function addStoredRanks(ranks: Record<keyof ChatActivityRanks, Map<string, number>>, rows: readonly DimensionRow[]) {
  for (const row of rows) {
    const kind = row.dimension_type;
    if (kind !== "path" && kind !== "locale" && kind !== "card" && kind !== "submission" && kind !== "keyword") continue;
    const count = kind === "card" ? row.cards : kind === "submission" ? row.submissions : kind === "keyword" ? row.searches : row.opens;
    addCount(ranks[kind], row.dimension_key, count);
  }
}

function addLiveRanks(ranks: Record<keyof ChatActivityRanks, Map<string, number>>, measured: ChatActivityRanks) {
  for (const kind of ["path", "locale", "card", "submission", "keyword"] as const) {
    for (const row of measured[kind]) addCount(ranks[kind], row.key, row.count);
  }
}

function addCount(map: Map<string, number>, key: string, count: unknown) {
  const value = chatActivityCount(count);
  if (!key || value <= 0) return;
  map.set(key, (map.get(key) ?? 0) + value);
}

function topCounts(map: Map<string, number>): ChatActivityCount[] {
  const other = map.get("__other__") ?? 0;
  map.delete("__other__");
  const named = [...map].map(([key, count]) => ({ key, count }))
    .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
  const kept = named.slice(0, displayCap);
  const overflow = named.slice(displayCap).reduce((sum, row) => sum + row.count, 0) + other;
  if (overflow > 0) kept.push({ key: "__other__", count: overflow });
  return kept;
}

async function namedRanks(database: Database, kind: string, rows: readonly ChatActivityCount[]): Promise<ChatActivityRank[]> {
  const names = kind === "card" || kind === "submission" ? await libraryNames(database, rows) : new Map<string, string>();
  return rows.map((row) => ({
    key: row.key,
    label: row.key === "__other__" ? "Other" : names.get(row.key) || row.key,
    count: row.count,
  }));
}

async function libraryNames(database: Database, rows: readonly ChatActivityCount[]) {
  const ids = rows.map((row) => row.key).filter((key) => key !== "__other__" && isMessageId(key));
  const names = new Map<string, string>();
  if (!ids.length) return names;
  const db = orm(database);
  const listed = await db
    .table("chat_library")
    .selectRaw("id, keywords")
    .whereRaw(`id in (${ids.map(() => "?").join(", ")})`)
    .statement(...ids)
    .all<{ id: string; keywords: string }>();
  for (const row of listed.results ?? []) {
    const name = keywordList(row.keywords)[0];
    if (name) names.set(row.id, name);
  }
  return names;
}

type StoredRow = ChatActivityTotals & {
  period_start: string;
  empty_searches: number;
  sampled: number;
  final: number;
  opens: number;
  conversations: number;
  questions: number;
  cards: number;
  submissions: number;
  searches: number;
  failures: number;
};

type DimensionRow = Readonly<{
  period_start: string;
  dimension_type: string;
  dimension_key: string;
  opens: number;
  cards: number;
  submissions: number;
  searches: number;
}>;
