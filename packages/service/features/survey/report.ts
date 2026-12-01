import { orm } from "@platform/database/builder.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { analyticsMaxRangeDays, localDay, localDaySpan, localDayUtcRange, nextLocalDay } from "../analytics/service.ts";
import { programTimeZone } from "../../common/time/zone.ts";
import { cmsConfigFrom, readSiteRecord } from "../cms/service.ts";
import { SurveyNotFoundError, SurveyValidationError } from "./errors.ts";
import { surveyMark, type SurveyMark } from "./mark.ts";
import { surveyDefinitionSource } from "./rows.ts";

const rankLimit = 8;

export type SurveyActivityRank = Readonly<{ key: string; label: string; count: number }>;

export type SurveyActivityReport = Readonly<{
  from: string;
  to: string;
  timezone: string;
  totals: Readonly<{ submissions: number; definitions: number; collections: number; surveys: number }>;
  series: readonly Readonly<{ day: string; submissions: number; collections: number; surveys: number }>[];
  marks: Readonly<Record<SurveyMark, number>>;
  identities: Readonly<{ member: number; guest: number; anonymous: number }>;
  definitions: readonly SurveyActivityRank[];
  pages: readonly SurveyActivityRank[];
  locales: readonly SurveyActivityRank[];
}>;

export async function readSurveyActivity(database: Database, input: Readonly<{ from: string; to: string }>): Promise<SurveyActivityReport> {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (!site) throw new SurveyNotFoundError("Site was not found");
  const timeZone = programTimeZone;
  const span = localDaySpan(input.from, input.to);
  if (input.from > input.to || span === 0) throw new SurveyValidationError("Invalid date range");
  if (span > analyticsMaxRangeDays) throw new SurveyValidationError("Date range is too long");
  const start = localDayUtcRange(input.from, timeZone).start.toISOString();
  const end = localDayUtcRange(input.to, timeZone).end.toISOString();
  const window = "status = 'submitted' and submitted_at >= ? and submitted_at < ?";
  const db = orm(database);
  const [submissions, definitions, kinds, marks, identities, minutes, definitionRanks, pageRanks, localeRanks] = await Promise.all([
    count(db
      .table("survey_sessions")
      .selectRaw("count(*) as count")
      .whereRaw(window)
      .statement(start, end)),
    count(db
      .table("survey_sessions")
      .selectRaw("count(distinct survey_id) as count")
      .whereRaw(window)
      .statement(start, end)),
    grouped(db
      .table("survey_sessions")
      .selectRaw("survey_kind as key, count(*) as count")
      .whereRaw(window)
      .groupByRaw("survey_kind")
      .statement(start, end)),
    grouped(db
      .table("survey_sessions")
      .selectRaw("mark as key, count(*) as count")
      .whereRaw(window)
      .groupByRaw("mark")
      .statement(start, end)),
    grouped(db
      .table("survey_sessions")
      .selectRaw("respondent_kind as key, count(*) as count")
      .whereRaw(window)
      .groupByRaw("respondent_kind")
      .statement(start, end)),
    db
      .table("survey_sessions")
      .selectRaw("substr(submitted_at, 1, 16) as minute, survey_kind as kind, count(*) as count")
      .whereRaw(window)
      .groupByRaw("minute, survey_kind")
      .statement(start, end)
      .all<{ minute: string; kind: string; count: number }>(),
    ranked(db
      .table("survey_sessions")
      .as("session")
      .selectRaw("form.id as key, form.remark as label, count(*) as count")
      .joinRaw(`join (${surveyDefinitionSource}) form on form.id = session.survey_id`)
      .whereRaw(
        "session.status = 'submitted' and session.submitted_at >= ? and session.submitted_at < ?",
      )
      .groupByRaw("form.id, form.remark")
      .orderByRaw("count desc, form.remark asc")
      .limitRaw(rankLimit)
      .statement(start, end)),
    ranked(db
      .table("survey_sessions")
      .selectRaw("page_path as key, page_path as label, count(*) as count")
      .whereRaw(window)
      .groupByRaw("page_path")
      .orderByRaw("count desc, page_path asc")
      .limitRaw(rankLimit)
      .statement(start, end)),
    ranked(db
      .table("survey_sessions")
      .selectRaw("locale as key, locale as label, count(*) as count")
      .whereRaw(window)
      .groupByRaw("locale")
      .orderByRaw("count desc, locale asc")
      .limitRaw(rankLimit)
      .statement(start, end)),
  ]);
  const collections = kindCount(kinds, "collection");
  const surveys = kindCount(kinds, "survey");
  return {
    from: input.from,
    to: input.to,
    timezone: timeZone,
    totals: { submissions, definitions, collections, surveys },
    series: foldDays(minutes.results ?? [], timeZone, input.from, input.to),
    marks: {
      pending: markCount(marks, "pending"),
      useful: markCount(marks, "useful"),
      spam: markCount(marks, "spam"),
    },
    identities: {
      member: kindCount(identities, "member"),
      guest: kindCount(identities, "guest"),
      anonymous: kindCount(identities, "anonymous"),
    },
    definitions: withOther(definitionRanks, submissions),
    pages: withOther(pageRanks, submissions),
    locales: withOther(localeRanks, submissions),
  };
}

async function count(statement: DatabaseStatement) {
  const row = await statement.first<{ count: number }>();
  return Number(row?.count ?? 0);
}

async function grouped(statement: DatabaseStatement) {
  const listed = await statement.all<{ key: string; count: number }>();
  return listed.results ?? [];
}

async function ranked(statement: DatabaseStatement) {
  const listed = await statement.all<{ key: string; label: string; count: number }>();
  return (listed.results ?? []).map((row) => ({
    key: row.key,
    label: row.label,
    count: Number(row.count),
  }));
}

function withOther(rows: readonly SurveyActivityRank[], total: number) {
  const covered = rows.reduce((sum, row) => sum + row.count, 0);
  if (total - covered <= 0) return rows;
  return [...rows, { key: "__other__", label: "Other", count: total - covered }];
}

function kindCount(rows: readonly { key: string; count: number }[], key: string) {
  return rows.reduce((sum, row) => sum + (row.key === key ? Number(row.count) : 0), 0);
}

function markCount(rows: readonly { key: string; count: number }[], mark: SurveyMark) {
  return rows.reduce((sum, row) => sum + (surveyMark(row.key) === mark ? Number(row.count) : 0), 0);
}

function foldDays(
  rows: readonly Readonly<{ minute: string; kind: string; count: number }>[],
  timeZone: string,
  from: string,
  to: string,
) {
  const days = new Map<string, { collections: number; surveys: number }>();
  for (let day = from, guard = 0; day <= to && guard < analyticsMaxRangeDays; guard += 1) {
    days.set(day, { collections: 0, surveys: 0 });
    const next = nextLocalDay(day);
    if (next <= day) break;
    day = next;
  }
  for (const row of rows) {
    const instant = new Date(`${row.minute}:00.000Z`);
    if (Number.isNaN(instant.getTime())) continue;
    const bucket = days.get(localDay(instant, timeZone));
    if (!bucket) continue;
    if (row.kind === "survey") bucket.surveys += Number(row.count);
    else bucket.collections += Number(row.count);
  }
  return [...days.entries()].map(([day, counts]) => ({
    day,
    submissions: counts.collections + counts.surveys,
    collections: counts.collections,
    surveys: counts.surveys,
  }));
}
