import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Config } from "../../common/config/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { CommentValidationError } from "./errors.ts";
import { commentMarks, type CommentMark } from "./settings.ts";
import { commentTargetReader } from "./targets.ts";

const commentReportMaxDays = 366;
const targetCap = 8;

export type CommentActivityMarks = Readonly<{ pending: number; useful: number; spam: number }>;
export type CommentActivityStates = Readonly<{ visible: number; hidden: number; deleted: number }>;
export type CommentActivityAuthors = Readonly<{ anonymous: number; guest: number; member: number; admin: number }>;
export type CommentActivityTarget = Readonly<{ key: string; targetType: string; targetId: string; label: string; href: string | null; count: number }>;
export type CommentActivityReport = Readonly<{
  from: string;
  to: string;
  timezone: string;
  totals: Readonly<{ comments: number; replies: number; threads: number }>;
  marks: CommentActivityMarks;
  states: CommentActivityStates;
  authors: CommentActivityAuthors;
  series: readonly { day: string; comments: number; replies: number }[];
  targets: readonly CommentActivityTarget[];
}>;

type ActivityRow = {
  created_at: string;
  mark: string;
  state: string;
  author_kind: string;
  parent_id: string | null;
  thread_id: string;
  target_type: string;
  target_id: string;
};

export async function readCommentActivity(
  database: Database,
  config: Config,
  input: Readonly<{ from: string; to: string; timeZone: string }>,
): Promise<CommentActivityReport> {
  if (!isDay(input.from) || !isDay(input.to) || input.from > input.to) {
    throw new CommentValidationError("Invalid date range");
  }
  if (localDaySpan(input.from, input.to) > commentReportMaxDays) {
    throw new CommentValidationError("Date range is too long");
  }
  if (!isTimeZone(input.timeZone)) throw new CommentValidationError("Invalid time zone");
  const start = localDayUtcRange(input.from, input.timeZone).start.toISOString();
  const end = localDayUtcRange(input.to, input.timeZone).end.toISOString();
  const db = orm(database);
  const listed = await db
    .table("comment_items")
    .as("item")
    .project(
      expr.col("item.created_at"),
      expr.col("item.mark"),
      expr.col("item.state"),
      expr.col("item.author_kind"),
      expr.col("item.parent_id"),
      expr.col("item.thread_id"),
      expr.col("thread.target_type"),
      expr.col("thread.target_id"),
    )
    .join("comment_threads", "thread", expr.eq(expr.col("thread.id"), expr.col("item.thread_id")))
    .where(
      expr.all(
        expr.gte(expr.col("item.created_at"), start),
        expr.lt(expr.col("item.created_at"), end),
      ),
    )
    .getResult<ActivityRow>();
  const rows = listed.results ?? [];
  const marks: Record<CommentMark, number> = { pending: 0, useful: 0, spam: 0 };
  const states: Record<keyof CommentActivityStates, number> = { visible: 0, hidden: 0, deleted: 0 };
  const authors: Record<keyof CommentActivityAuthors, number> = { anonymous: 0, guest: 0, member: 0, admin: 0 };
  const byDay = new Map<string, { comments: number; replies: number }>();
  const byTarget = new Map<string, { targetType: string; targetId: string; count: number }>();
  const threads = new Set<string>();
  let replies = 0;
  for (const row of rows) {
    const mark = commentMarks.find((item) => item === row.mark);
    if (mark) marks[mark] += 1;
    if (row.state === "visible" || row.state === "hidden" || row.state === "deleted") states[row.state] += 1;
    if (row.author_kind === "anonymous" || row.author_kind === "guest" || row.author_kind === "member" || row.author_kind === "admin") {
      authors[row.author_kind] += 1;
    }
    if (row.parent_id) replies += 1;
    threads.add(row.thread_id);
    const day = localDay(new Date(row.created_at), input.timeZone);
    const point = byDay.get(day) ?? { comments: 0, replies: 0 };
    point.comments += 1;
    if (row.parent_id) point.replies += 1;
    byDay.set(day, point);
    const key = `${row.target_type}\n${row.target_id}`;
    const target = byTarget.get(key) ?? { targetType: row.target_type, targetId: row.target_id, count: 0 };
    target.count += 1;
    byTarget.set(key, target);
  }
  const series = [];
  for (let day = input.from; day <= input.to; day = nextLocalDay(day)) {
    const point = byDay.get(day) ?? { comments: 0, replies: 0 };
    series.push({ day, comments: point.comments, replies: point.replies });
  }
  const ranked = [...byTarget.entries()].sort((left, right) => right[1].count - left[1].count || left[0].localeCompare(right[0])).slice(0, targetCap);
  const targets = [];
  for (const [key, target] of ranked) {
    const summary = await targetSummary(database, config, target.targetType, target.targetId);
    targets.push({ key, targetType: target.targetType, targetId: target.targetId, label: summary.label, href: summary.href, count: target.count });
  }
  return {
    from: input.from,
    to: input.to,
    timezone: input.timeZone,
    totals: { comments: rows.length, replies, threads: threads.size },
    marks,
    states,
    authors,
    series,
    targets,
  };
}

async function targetSummary(database: Database, config: Config, targetType: string, targetId: string) {
  try {
    const target = await commentTargetReader(targetType).readAdmin(database, config, targetId);
    const href = target.available ? target.href?.trim() || null : null;
    return { label: target.title.trim() || targetId, href };
  } catch {
    return { label: targetId, href: null };
  }
}

function isDay(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function localDaySpan(from: string, to: string) {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.round((end - start) / 86_400_000) + 1;
}

function localDay(date: Date, timeZone: string) {
  if (!Number.isFinite(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

function nextLocalDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

function localDayUtcRange(day: string, timeZone: string) {
  const start = utcInstantForLocalMidnight(day, timeZone);
  const end = utcInstantForLocalMidnight(nextLocalDay(day), timeZone);
  return { start, end };
}

function utcInstantForLocalMidnight(day: string, timeZone: string) {
  const [year, month, date] = day.split("-").map(Number);
  let utc = Date.UTC(year, month - 1, date);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = Date.UTC(year, month - 1, date) - zoneOffset(new Date(utc), timeZone);
    if (next === utc) break;
    utc = next;
  }
  return new Date(utc);
}

function zoneOffset(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const hour = read("hour") === 24 ? 0 : read("hour");
  return Date.UTC(read("year"), read("month") - 1, read("day"), hour, read("minute"), read("second")) - date.getTime();
}
