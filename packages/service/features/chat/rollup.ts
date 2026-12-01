import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { firstRetainedLocalDay, localDay, localDayUtcRange, previousLocalDay } from "../analytics/service.ts";
import { programTimeZone } from "../../common/time/zone.ts";
import { cmsConfigFrom, readSiteRecord } from "../cms/service.ts";
import {
  chatActivityCount,
  chatActivityDataset,
  chatActivityRankCap,
  chatActivityRetentionDays,
  chatActivityTotalsAreEmpty,
  emptyChatActivityTotals,
  queryChatActivity,
  type ChatActivityCount,
  type ChatActivityTotals,
} from "./activity.ts";

const rankFields = [
  ["path", "path", "open"],
  ["locale", "locale", "open"],
  ["card", "messageId", "card"],
  ["submission", "messageId", "submission"],
  ["keyword", "keyword", "search"],
] as const;

export type ChatActivityRanks = Readonly<{
  path: readonly ChatActivityCount[];
  locale: readonly ChatActivityCount[];
  card: readonly ChatActivityCount[];
  submission: readonly ChatActivityCount[];
  keyword: readonly ChatActivityCount[];
}>;

export type ChatActivityMeasurement = Readonly<{
  unavailable: boolean;
  sampled: boolean;
  totals: ChatActivityTotals;
  ranks: ChatActivityRanks;
}>;

export function chatActivityRollupClock(_scheduledAt: string, executedAt = new Date()) {
  return executedAt;
}

export async function closeChatActivityPeriods(database: Database, telemetry: TelemetryEngine, now = new Date()) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (!site) return;
  const timeZone = programTimeZone;
  const today = localDay(now, timeZone);
  const oldest = firstRetainedLocalDay(now, timeZone, chatActivityRetentionDays);
  const db = orm(database);
  await db
    .table("chat_rollups")
    .where(
      expr.all(
        expr.eq(expr.col("final"), expr.number(0)),
        expr.any(
          expr.ne(expr.col("timezone"), timeZone),
          expr.lt(expr.col("period_start"), oldest),
        ),
      ),
    )
    .update({ final: expr.number(1), updated_at: new Date().toISOString() })
    .run();
  await writeChatActivityDay(database, telemetry, timeZone, today, false);
  let day = previousLocalDay(today);
  while (day >= oldest) {
    const range = localDayUtcRange(day, timeZone);
    if (range.end.getTime() + 60 * 60 * 1000 <= now.getTime()) {
      await writeChatActivityDay(database, telemetry, timeZone, day, true);
    }
    day = previousLocalDay(day);
  }
  await telemetry.maintain([chatActivityDataset], now);
}

export async function measureChatDay(
  database: Database,
  telemetry: TelemetryEngine,
  timeZone: string,
  day: string,
): Promise<ChatActivityMeasurement> {
  const range = localDayUtcRange(day, timeZone);
  const db = orm(database);
  const [conversations, questions] = await Promise.all([
    tableCount(db
      .table("chat_conversations")
      .selectRaw("count(*) as count")
      .whereRaw("created_at >= ? and created_at < ?")
      .statement(range.start.toISOString(), range.end.toISOString())),
    tableCount(db
      .table("chat_messages")
      .selectRaw("count(*) as count")
      .whereRaw("role = 'user' and created_at >= ? and created_at < ?")
      .statement(range.start.toISOString(), range.end.toISOString())),
  ]);
  const stored = { ...emptyChatActivityTotals(), conversations, questions };
  const [opens, cards, submissions, failures, searches, emptySearches] = await Promise.all([
    countEvents(telemetry, range, "open"),
    countEvents(telemetry, range, "card"),
    countEvents(telemetry, range, "submission"),
    countEvents(telemetry, range, "failure"),
    countSearches(telemetry, range, false),
    countSearches(telemetry, range, true),
  ]);
  const counted = [opens, cards, submissions, failures, searches, emptySearches];
  if (counted.some((item) => item.unavailable)) {
    return { unavailable: true, sampled: false, totals: stored, ranks: emptyRanks() };
  }
  const totals: ChatActivityTotals = {
    ...stored,
    opens: opens.total,
    cards: cards.total,
    submissions: submissions.total,
    failures: failures.total,
    searches: searches.total,
    emptySearches: emptySearches.total,
  };
  let sampled = counted.some((item) => item.sampled);
  const ranks: { -readonly [K in keyof ChatActivityRanks]: ChatActivityCount[] } = {
    path: [],
    locale: [],
    card: [],
    submission: [],
    keyword: [],
  };
  for (const [kind, field, event] of rankFields) {
    if ((kind === "path" || kind === "locale") && totals.opens === 0) continue;
    if (kind === "card" && totals.cards === 0) continue;
    if (kind === "submission" && totals.submissions === 0) continue;
    if (kind === "keyword" && totals.searches === 0) continue;
    const ranked = await rankDimension(telemetry, range, event, field);
    if (!ranked) return { unavailable: true, sampled: false, totals: stored, ranks: emptyRanks() };
    ranks[kind] = ranked.rows;
    if (ranked.sampled) sampled = true;
  }
  return { unavailable: false, sampled, totals, ranks };
}

async function writeChatActivityDay(
  database: Database,
  telemetry: TelemetryEngine,
  timeZone: string,
  day: string,
  final: boolean,
  attempt = 0,
) {
  const db = orm(database);
  const current = await db
    .table("chat_rollups")
    .select("final")
    .where("grain", "day")
    .where("period_start", day)
    .where("timezone", timeZone)
    .where("dimension_type", "site")
    .where("dimension_key", "")
    .first<{ final: number }>();
  if (current?.final === 1) return;
  const measured = await measureChatDay(database, telemetry, timeZone, day);
  if (measured.unavailable) return;
  const ranks = measured.ranks;
  const hasRanks = ranks.path.length + ranks.locale.length + ranks.card.length + ranks.submission.length + ranks.keyword.length > 0;
  if (!current && chatActivityTotalsAreEmpty(measured.totals) && !hasRanks) return;
  const now = new Date().toISOString();
  const statements: DatabaseStatement[] = [
    db
      .table("chat_rollups")
      .where("grain", "day")
      .where("period_start", day)
      .where("timezone", timeZone)
      .delete()
      .statement(),
    insertRollup(database, timeZone, day, "site", "", measured.totals, measured.sampled ? 1 : 0, final ? 1 : 0, now),
  ];
  for (const [kind, rows, column] of dimensionColumns(ranks)) {
    for (const row of rows) statements.push(insertRollup(database, timeZone, day, kind, row.key, columnTotals(column, row.count), measured.sampled ? 1 : 0, final ? 1 : 0, now));
  }
  try {
    await database.batch(statements);
  } catch (error) {
    if (attempt < 1 && isDatabaseConstraintError(error, "unique")) {
      await writeChatActivityDay(database, telemetry, timeZone, day, final, attempt + 1);
      return;
    }
    throw error;
  }
}

function dimensionColumns(ranks: ChatActivityRanks): ReadonlyArray<readonly ["path" | "locale" | "card" | "submission" | "keyword", readonly ChatActivityCount[], "opens" | "cards" | "submissions" | "searches"]> {
  return [
    ["path", ranks.path, "opens"],
    ["locale", ranks.locale, "opens"],
    ["card", ranks.card, "cards"],
    ["submission", ranks.submission, "submissions"],
    ["keyword", ranks.keyword, "searches"],
  ];
}

function columnTotals(column: "opens" | "cards" | "submissions" | "searches", count: number): ChatActivityTotals {
  return { ...emptyChatActivityTotals(), [column]: count };
}

function insertRollup(
  database: Database,
  timeZone: string,
  day: string,
  dimension: string,
  key: string,
  totals: ChatActivityTotals,
  sampled: number,
  final: number,
  now: string,
) {
  const db = orm(database);
  return db
    .table("chat_rollups")
    .insertValues(
      [
        "id",
        "grain",
        "period_start",
        "timezone",
        "dimension_type",
        "dimension_key",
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
        "created_at",
        "updated_at",
      ],
      "(?, 'day', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      day,
      timeZone,
      dimension,
      key,
      totals.opens,
      totals.conversations,
      totals.questions,
      totals.cards,
      totals.submissions,
      totals.searches,
      totals.emptySearches,
      totals.failures,
      sampled,
      final,
      now,
      now,
    )
    .statement();
}

async function countEvents(
  telemetry: TelemetryEngine,
  range: Readonly<{ start: Date; end: Date }>,
  event: string,
) {
  const result = await queryChatActivity(telemetry, {
    start: range.start,
    end: range.end,
    select: [{ aggregate: "count", alias: "total" }],
    extra: [{ field: "event", op: "eq", value: event }],
  });
  return { total: chatActivityCount(result.rows[0]?.total), sampled: result.sampled, unavailable: Boolean(result.unavailable) };
}

async function countSearches(
  telemetry: TelemetryEngine,
  range: Readonly<{ start: Date; end: Date }>,
  empty: boolean,
) {
  const result = await queryChatActivity(telemetry, {
    start: range.start,
    end: range.end,
    select: [{ aggregate: "countDistinct", field: "searchId", alias: "total" }],
    extra: [
      { field: "event", op: "eq", value: "search" },
      ...(empty ? [{ field: "messageHits", op: "eq" as const, value: 0 }, { field: "knowledgeHits", op: "eq" as const, value: 0 }] : []),
    ],
  });
  return { total: chatActivityCount(result.rows[0]?.total), sampled: result.sampled, unavailable: Boolean(result.unavailable) };
}

async function rankDimension(
  telemetry: TelemetryEngine,
  range: Readonly<{ start: Date; end: Date }>,
  event: string,
  field: string,
) {
  const extra = [{ field: "event", op: "eq" as const, value: event }];
  const select = [{ aggregate: "count" as const, alias: "total" }];
  const grouped = await queryChatActivity(telemetry, {
    start: range.start,
    end: range.end,
    select,
    extra,
    groupBy: [field],
    orderBy: { alias: "total", direction: "desc" },
    limit: 1000,
  });
  if (grouped.unavailable) return undefined;
  const total = await queryChatActivity(telemetry, { start: range.start, end: range.end, select, extra });
  if (total.unavailable) return undefined;
  return { rows: capCounts(grouped.rows, field, total.rows[0]?.total), sampled: grouped.sampled || total.sampled };
}

function capCounts(rows: TelemetryQueryRows, field: string, total: unknown) {
  const counts = new Map<string, number>();
  let counted = 0;
  let folded = 0;
  for (const row of rows) {
    const count = chatActivityCount(row.total);
    counted += count;
    const key = String(row[field] ?? "");
    if (!key) {
      folded += count;
      continue;
    }
    counts.set(key, (counts.get(key) ?? 0) + count);
  }
  const named = [...counts].map(([key, count]) => ({ key, count }))
    .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
  const kept = named.slice(0, chatActivityRankCap);
  const overflow = named.slice(chatActivityRankCap).reduce((sum, row) => sum + row.count, 0);
  const other = Math.max(0, chatActivityCount(total) - counted) + overflow + folded;
  if (other > 0) kept.push({ key: "__other__", count: other });
  return kept;
}

type TelemetryQueryRows = ReadonlyArray<Readonly<Record<string, string | number | null>>>;

function emptyRanks(): ChatActivityRanks {
  return { path: [], locale: [], card: [], submission: [], keyword: [] };
}

async function tableCount(statement: DatabaseStatement) {
  const row = await statement.first<{ count: number }>();
  return chatActivityCount(row?.count);
}
