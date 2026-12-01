import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { surveyQuestionFact } from "@service/features/survey/survey-question.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { AppContext } from "../../common/app/context.ts";
import { createStorageCatalog } from "../../common/storage/service.ts";
import { createStorageReadUrl, resolveReadExpiry, storageReadUrlPurpose } from "../../common/storage/service.ts";
import { SurveyNotFoundError } from "./errors.ts";
import { parseCopy, parseStructure, surveyDisplayTypes } from "./document.ts";
import { surveyListedRespondentKinds, type SurveyListedRespondentKind, type SurveyRemarkFilter } from "@service/features/survey/survey-record.ts";
import { surveyMark, type SurveyMark } from "./mark.ts";
import { surveyDefinitionSource } from "./rows.ts";

export async function listSubmissions(database: Database, _siteId: string | undefined, surveyId: string | undefined, offset: number, limit: number, keyword?: string, mark?: SurveyMark, accountId?: string, kind?: SurveyListedRespondentKind, remark?: SurveyRemarkFilter) {
  let fields: { key: string; label: string }[] | undefined;
  if (surveyId) {
    const db = orm(database);
    const form = await db
      .table(fromExpression(`(${surveyDefinitionSource}) form`))
      .selectRaw("id, structure_json, copy_json")
      .whereRaw("id=?")
      .statement(surveyId)
      .first<{ id: string; structure_json: string; copy_json: string }>();
    if (!form) throw new SurveyNotFoundError("Survey not found");
    fields = answerFields(form.structure_json, form.copy_json);
  }
  const filter = submissionKeyword(keyword, await optionCodesMatchingLabel(database, surveyId, keyword));
  const account = respondentAccount(accountId, kind);
  const surveyClause = surveyId ? " and survey_sessions.survey_id=?" : "";
  const surveyValues = surveyId ? [surveyId] : [];
  const predicate = `survey_sessions.status='submitted'${surveyClause}${account.clause}${filter.clause}${submissionRemark(remark)}`;
  const markClause = mark ? " and survey_sessions.mark=?" : "";
  const markValues = mark ? [mark] : [];
  const db = orm(database);
  const submissions = (columns: string, byMark = false) => db.table("survey_sessions")
    .selectRaw(columns)
    .joinRaw(`join (${surveyDefinitionSource}) form on form.id=survey_sessions.survey_id`)
    .whereRaw(predicate + (byMark ? markClause : ""));
  const [counted, listed, grouped] = await database.batch([
    submissions("count(*) as total", true).statement(...surveyValues, ...account.values, ...filter.values, ...markValues),
    submissions(`survey_sessions.id as id, survey_sessions.public_code as public_code, survey_sessions.respondent_kind as respondent_kind,
              survey_sessions.member_account_id as member_account_id, survey_sessions.guest_account_id as guest_account_id,
              survey_sessions.submitted_at as submitted_at, survey_sessions.mark as mark, survey_sessions.remark as remark,
              survey_sessions.page_path as page_path, survey_sessions.locale as locale, form.id as survey_id, form.remark as survey_title`, true).orderByRaw("survey_sessions.submitted_at desc, survey_sessions.id").limitRaw("?").offsetRaw("?").statement(...surveyValues, ...account.values, ...filter.values, ...markValues, limit, offset),
    submissions("survey_sessions.mark as mark, count(*) as total").groupByRaw("survey_sessions.mark").statement(...surveyValues, ...account.values, ...filter.values),
  ]);
  const total = Number((counted.results?.[0] as { total?: number } | undefined)?.total ?? 0);
  const items = (listed.results ?? []).map((row) => {
    const item = row as {
      id: string;
      public_code: string;
      respondent_kind: string;
      member_account_id: string | null;
      guest_account_id: string | null;
      submitted_at: string;
      mark: string;
      remark: string | null;
      page_path: string;
      locale: string;
      survey_id: string;
      survey_title: string;
    };
    return {
      id: item.id,
      reference: item.public_code,
      surveyId: item.survey_id,
      surveyTitle: item.survey_title,
      mark: surveyMark(item.mark),
      remark: item.remark?.trim() ?? "",
      pagePath: item.page_path,
      locale: item.locale,
      ownerType: item.respondent_kind === "member" ? "customer" : item.respondent_kind === "guest" ? "guest" : "anonymous",
      ownerKey: item.member_account_id || item.guest_account_id || item.public_code,
      createdAt: item.submitted_at,
    };
  });
  const marks: Record<SurveyMark, number> = { pending: 0, useful: 0, spam: 0 };
  for (const row of grouped.results ?? []) {
    const item = row as { mark?: string; total?: number };
    const count = Number(item.total ?? 0);
    if (Number.isFinite(count) && count > 0) marks[surveyMark(item.mark)] += count;
  }
  const answered = items.length ? await attachSubmissionAnswers(database, items) : undefined;
  return {
    items: items.map((item) => ({
      ...item,
      labels: answered?.labels.get(item.surveyId) ?? {},
      values: answered?.values.get(item.id) ?? {},
      files: answered?.files.get(item.id) ?? [],
    })),
    total,
    marks,
    ...(fields ? { fields } : {}),
  };
}

type SubmissionLabels = Record<string, { label?: string; options?: Record<string, string> }>;
type SubmissionFileRow = { id: string; fieldKey: string; contentType: string; logicalPath: string };
type StoredAnswer = {
  id: string;
  session_id: string;
  question_key: string;
  question_type: string;
  value_text: string | null;
  value_number: number | null;
  value_option: string | null;
};

function answerFields(structureJson: string, copyJson: string) {
  try {
    const structure = parseStructure(structureJson);
    const copy = parseCopy(copyJson);
    return structure.questions
      .filter((question) => !surveyDisplayTypes.has(question.type))
      .map((question) => ({ key: question.key, label: copy.questions[question.key]?.label || question.key }));
  } catch {
    return [];
  }
}

function questionLabels(copyJson: string): SubmissionLabels {
  try {
    return parseCopy(copyJson).questions;
  } catch {
    return {};
  }
}

function assignAnswer(values: Record<string, unknown>, answer: Omit<StoredAnswer, "session_id">, options: readonly string[]) {
  if (surveyQuestionFact(answer.question_type)?.multiWhenManyOptions && options.length) {
    values[answer.question_key] = [...options];
    return;
  }
  if (answer.value_text != null) values[answer.question_key] = answer.value_text;
  else if (answer.value_number != null) values[answer.question_key] = answer.value_number;
  else if (answer.value_option != null) values[answer.question_key] = answer.value_option;
}

async function attachSubmissionAnswers(database: Database, items: readonly { id: string; surveyId: string }[]) {
  const sessionIds = items.map((item) => item.id);
  const surveyIds = [...new Set(items.map((item) => item.surveyId))];
  const sessionMarks = sessionIds.map(() => "?").join(",");
  const surveyMarks = surveyIds.map(() => "?").join(",");
  const db = orm(database);
  const [copies, answers, options, stored] = await database.batch([
    db
      .table(fromExpression(`(${surveyDefinitionSource}) form`))
      .selectRaw("id, copy_json")
      .whereRaw(`id in (${surveyMarks})`)
      .statement(...surveyIds),
    db
      .table("survey_answers")
      .selectRaw(
        "id, session_id, question_key, question_type, value_text, value_number, value_option",
      )
      .whereRaw(`session_id in (${sessionMarks})`)
      .statement(...sessionIds),
    db
      .table("survey_answer_options")
      .as("answer_option")
      .selectRaw("answer_option.answer_id as answer_id, answer_option.option_key as option_key")
      .joinRaw("join survey_answers answer on answer.id = answer_option.answer_id")
      .whereRaw(`answer.session_id in (${sessionMarks})`)
      .orderByRaw("answer_option.sort_order, answer_option.id")
      .statement(...sessionIds),
    db
      .table("survey_answer_files")
      .as("file")
      .selectRaw(
        "file.id as id, answer.session_id as session_id, answer.question_key as field_key,\n              file.content_type as content_type, file.logical_path as logical_path",
      )
      .joinRaw("join survey_answers answer on answer.id = file.answer_id")
      .whereRaw(`answer.session_id in (${sessionMarks})`)
      .orderByRaw("file.created_at, file.id")
      .statement(...sessionIds),
  ]);
  const labels = new Map<string, SubmissionLabels>();
  for (const row of copies.results ?? []) {
    const item = row as { id: string; copy_json: string };
    labels.set(item.id, questionLabels(item.copy_json));
  }
  const optionsByAnswer = new Map<string, string[]>();
  for (const row of options.results ?? []) {
    const item = row as { answer_id: string; option_key: string };
    const selected = optionsByAnswer.get(item.answer_id) ?? [];
    selected.push(item.option_key);
    optionsByAnswer.set(item.answer_id, selected);
  }
  const values = new Map<string, Record<string, unknown>>();
  for (const row of answers.results ?? []) {
    const answer = row as StoredAnswer;
    const current = values.get(answer.session_id) ?? {};
    assignAnswer(current, answer, optionsByAnswer.get(answer.id) ?? []);
    values.set(answer.session_id, current);
  }
  const files = new Map<string, SubmissionFileRow[]>();
  for (const row of stored.results ?? []) {
    const item = row as { id: string; session_id: string; field_key: string; content_type: string; logical_path: string };
    const current = files.get(item.session_id) ?? [];
    current.push({ id: item.id, fieldKey: item.field_key, contentType: item.content_type, logicalPath: item.logical_path });
    files.set(item.session_id, current);
  }
  return { labels, values, files };
}

export async function markSubmission(database: Database, _siteId: string | undefined, id: string, mark: SurveyMark) {
  const db = orm(database);
  const saved = await db
    .table("survey_sessions")
    .where("id", id)
    .where("status", "submitted")
    .update({ mark, updated_at: new Date().toISOString() })
    .run();
  if (!saved.rowsWritten) throw new SurveyNotFoundError("Submission not found");
  return { id, mark };
}

export async function remarkSubmission(database: Database, _siteId: string | undefined, id: string, remark: string) {
  const text = remark.trim();
  const db = orm(database);
  const saved = await db
    .table("survey_sessions")
    .where("id", id)
    .where("status", "submitted")
    .update({ remark: text || null, updated_at: new Date().toISOString() })
    .run();
  if (!saved.rowsWritten) throw new SurveyNotFoundError("Submission not found");
  return { id, remark: text };
}

export async function deleteSubmission(app: AppContext, _siteId: string | undefined, id: string) {
  const database = await app.database();
  const db = orm(database);
  const files = await db
    .table("survey_answer_files")
    .as("file")
    .project({ expression: expr.col("file.object_key"), as: "object_key" })
    .join("survey_answers", "answer", expr.eq(expr.col("answer.id"), expr.col("file.answer_id")))
    .where(expr.eq(expr.col("answer.session_id"), id))
    .getResult<{ object_key: string }>();
  const written = await database.batch([
    db
      .table("survey_answer_options")
      .where(
        db
          .table("survey_answers")
          .project(expr.col("id"))
          .where(expr.eq(expr.col("session_id"), id))
          .contains(expr.col("answer_id")),
      )
      .delete()
      .statement(),
    db
      .table("survey_answer_files")
      .where(
        db
          .table("survey_answers")
          .project(expr.col("id"))
          .where(expr.eq(expr.col("session_id"), id))
          .contains(expr.col("answer_id")),
      )
      .delete()
      .statement(),
    db.table("survey_answers").where("session_id", id).delete().statement(),
    db.table("survey_deliveries").where("session_id", id).delete().statement(),
    db
      .table("survey_sessions")
      .where("id", id)
      .where("status", "submitted")
      .delete()
      .statement(),
  ]);
  if ((written.at(-1)?.rowsWritten ?? 0) < 1) throw new SurveyNotFoundError("Submission not found");
  await deleteStoredObjects(app, (files.results ?? []).map((row) => row.object_key).filter(Boolean));
  return { id, deleted: true };
}

export async function listSurveyObjectKeys(database: Database, surveyId: string) {
  const db = orm(database);
  const files = await db
    .table("survey_answer_files")
    .as("file")
    .project({ expression: expr.col("file.object_key"), as: "object_key" })
    .join("survey_answers", "answer", expr.eq(expr.col("answer.id"), expr.col("file.answer_id")))
    .join(
      "survey_sessions",
      "session",
      expr.eq(expr.col("session.id"), expr.col("answer.session_id")),
    )
    .where(expr.eq(expr.col("session.survey_id"), surveyId))
    .getResult<{ object_key: string }>();
  return (files.results ?? []).map((row) => row.object_key).filter(Boolean);
}

export async function deleteStoredObjects(app: AppContext, keys: readonly string[]) {
  if (!keys.length) return;
  const catalog = createStorageCatalog(await app.database(), await app.storage());
  for (const objectKey of keys) await catalog.deleteObject(undefined, objectKey);
}

function respondentAccount(accountId: string | undefined, kind: SurveyListedRespondentKind | undefined) {
  const id = accountId?.trim() ?? "";
  if (!id) return { clause: "", values: [] as string[] };
  if (kind === "member") return { clause: " and survey_sessions.member_account_id=?", values: [id] };
  if (kind === "guest") return { clause: " and survey_sessions.guest_account_id=?", values: [id] };
  return {
    clause: " and (survey_sessions.member_account_id=? or survey_sessions.guest_account_id=?)",
    values: [id, id],
  };
}

function submissionRemark(remark: SurveyRemarkFilter | undefined) {
  if (remark === "present") return " and trim(coalesce(survey_sessions.remark, '')) <> ''";
  if (remark === "absent") return " and trim(coalesce(survey_sessions.remark, '')) = ''";
  return "";
}

function submissionKeyword(keyword: string | undefined, labelCodes: readonly string[]) {
  const text = keyword?.trim() ?? "";
  if (!text) return { clause: "", values: [] as string[] };
  const pattern = `%${text.toLowerCase().replace(/[!%_]/g, (char) => `!${char}`)}%`;
  const labeled = labelCodes.length
    ? ` or exists (
          select 1 from json_each(?) matched
          where lower(coalesce(answer.value_option, '')) = json_extract(matched.value, '$.code')
             or exists (select 1 from survey_answer_options answer_option where answer_option.answer_id = answer.id and lower(answer_option.option_key) = json_extract(matched.value, '$.code'))
             or (',' || lower(coalesce(answer.value_text, '')) || ',') like json_extract(matched.value, '$.pattern') escape '!'
        )`
    : "";
  return {
    clause: ` and (
      lower(public_code) like ? escape '!'
      or lower(coalesce(survey_sessions.remark, '')) like ? escape '!'
      or lower(coalesce(member_account_id, '')) like ? escape '!'
      or lower(coalesce(guest_account_id, '')) like ? escape '!'
      or exists (
        select 1 from survey_answers answer
        where answer.session_id = survey_sessions.id
          and (
            lower(coalesce(answer.value_text, '')) like ? escape '!'
            or lower(coalesce(answer.value_option, '')) like ? escape '!'
            or exists (
              select 1 from survey_answer_options answer_option
              where answer_option.answer_id = answer.id
                and lower(answer_option.option_key) like ? escape '!'
            )
            ${labeled}
          )
      )
    )`,
    values: [pattern, pattern, pattern, pattern, pattern, pattern, pattern, ...(labelCodes.length ? [JSON.stringify(labelCodes.map((code) => ({ code, pattern: rankToken(code) })))] : [])],
  };
}

function rankToken(code: string) {
  return `%,${code.replace(/[!%_]/g, (char) => `!${char}`)},%`;
}

async function optionCodesMatchingLabel(database: Database, surveyId: string | undefined, keyword: string | undefined) {
  const text = keyword?.trim().toLowerCase() ?? "";
  if (!text) return [];
  const db = orm(database);
  const copies = surveyId
    ? await db
      .table(fromExpression(`(${surveyDefinitionSource}) form`))
      .selectRaw("copy_json")
      .whereRaw("id=?")
      .statement(surveyId)
      .all<{ copy_json: string }>()
    : await db
      .table(fromExpression(`(${surveyDefinitionSource}) form`))
      .selectRaw("copy_json")
      .getResult<{ copy_json: string }>();
  const codes = new Set<string>();
  for (const row of copies.results) {
    try {
      const copy = parseCopy(row.copy_json);
      for (const question of Object.values(copy.questions)) {
        for (const [code, label] of Object.entries(question.options ?? {})) {
          if (label.toLowerCase().includes(text)) codes.add(code.toLowerCase());
        }
      }
    } catch {
      /* Skip unreadable copy JSON for label search. */
    }
  }
  return [...codes].slice(0, 40);
}

export async function readSubmission(database: Database, _siteId: string | undefined, submissionId: string) {
  const db = orm(database);
  const session = await db
    .table("survey_sessions")
    .as("session")
    .selectRaw(
      "session.id, session.public_code, session.respondent_kind, session.member_account_id, session.guest_account_id,\n            session.submitted_at, session.mark, session.remark, session.page_path, session.locale, form.id as survey_id, form.remark as survey_title, form.copy_json",
    )
    .joinRaw(`join (${surveyDefinitionSource}) form on form.id=session.survey_id`)
    .whereRaw("session.id=? and session.status='submitted'")
    .statement(submissionId)
    .first<{
      id: string;
      public_code: string;
      respondent_kind: string;
      member_account_id: string | null;
      guest_account_id: string | null;
      submitted_at: string;
      mark: string;
      remark: string | null;
      page_path: string;
      locale: string;
      survey_id: string;
      survey_title: string;
      copy_json: string;
    }>();
  if (!session) throw new SurveyNotFoundError("Submission not found");
  const labels = parseCopy(session.copy_json).questions;
  const answers = await db
    .table("survey_answers")
    .select("id", "question_key", "question_type", "value_text", "value_number", "value_option")
    .where("session_id", session.id)
    .getResult<{
      id: string;
      question_key: string;
      question_type: string;
      value_text: string | null;
      value_number: number | null;
      value_option: string | null;
    }>();
  const values: Record<string, unknown> = {};
  for (const answer of answers.results) {
    const db = orm(database);
    const selected = surveyQuestionFact(answer.question_type)?.multiWhenManyOptions
      ? (await db
        .table("survey_answer_options")
        .select("option_key")
        .where("answer_id", answer.id)
        .orderBy("sort_order")
        .orderBy("id")
        .getResult<{ option_key: string }>()).results.map((row) => row.option_key)
      : [];
    assignAnswer(values, answer, selected);
  }
  const files = await db
    .table("survey_answer_files")
    .as("file")
    .project(
      expr.col("file.id"),
      { expression: expr.col("answer.question_key"), as: "field_key" },
      expr.col("file.content_type"),
      expr.col("file.logical_path"),
    )
    .join("survey_answers", "answer", expr.eq(expr.col("answer.id"), expr.col("file.answer_id")))
    .where(expr.eq(expr.col("answer.session_id"), session.id))
    .getResult<{ id: string; field_key: string; content_type: string; logical_path: string }>();
  return {
    id: session.id,
    reference: session.public_code,
    ownerType: session.respondent_kind === "member" ? "customer" : session.respondent_kind === "guest" ? "guest" : "anonymous",
    ownerKey: session.member_account_id || session.guest_account_id || session.public_code,
    mark: surveyMark(session.mark),
    remark: session.remark?.trim() ?? "",
    pagePath: session.page_path,
    locale: session.locale,
    surveyId: session.survey_id,
    surveyTitle: session.survey_title,
    createdAt: session.submitted_at,
    labels,
    values,
    files: files.results.map((file) => ({
      id: file.id,
      fieldKey: file.field_key,
      contentType: file.content_type,
      logicalPath: file.logical_path,
    })),
  };
}

export async function createSubmissionFileUrl(app: AppContext, _siteId: string | undefined, fileId: string) {
  const database = await app.database();
  const db = orm(database);
  const file = await db
    .table("survey_answer_files")
    .as("file")
    .selectRaw("file.logical_path")
    .joinRaw("join survey_answers answer on answer.id=file.answer_id")
    .joinRaw("join survey_sessions session on session.id=answer.session_id")
    .joinRaw(`join (${surveyDefinitionSource}) form on form.id=session.survey_id`)
    .whereRaw("file.id=?")
    .statement(fileId)
    .first<{ logical_path: string }>();
  if (!file) throw new SurveyNotFoundError("File not found");
  const storage = await app.storage();
  const entry = await createStorageCatalog(database, storage).getByDeliveryPath(file.logical_path, "default", "private");
  if (!entry) throw new SurveyNotFoundError("File not found");
  const expiresAt = resolveReadExpiry(undefined, 300);
  const url = await createStorageReadUrl({
    storageKey: "default",
    deliveryPath: file.logical_path,
    visibility: "private",
    purpose: "preview",
    disposition: "inline",
    expiresAt,
    sign: async (canonical) => (await app.crypto()).digest(canonical, storageReadUrlPurpose),
  });
  return { url };
}

export async function listRespondents(database: Database, _siteId: string | undefined) {
  const db = orm(database);
  const rows = await db
    .table("survey_sessions")
    .as("session")
    .selectRaw(
      "session.respondent_kind as respondent_kind, session.member_account_id as member_account_id,\n            session.guest_account_id as guest_account_id, form.id as survey_id, form.key as form_key, form.remark as remark,\n            count(*) as submissions",
    )
    .joinRaw(`join (${surveyDefinitionSource}) form on form.id=session.survey_id`)
    .whereRaw(
      `session.status='submitted' and session.respondent_kind in (${surveyListedRespondentKinds.map((kind) => `'${kind}'`).join(",")})`,
    )
    .groupByRaw(
      "session.respondent_kind, session.member_account_id, session.guest_account_id, form.id, form.key, form.remark",
    )
    .getResult<{
      respondent_kind: string;
      member_account_id: string | null;
      guest_account_id: string | null;
      survey_id: string;
      form_key: string;
      remark: string;
      submissions: number;
    }>();
  const grouped = new Map<string, { kind: string; accountId: string; submissions: number; surveys: { id: string; key: string; remark: string; submissions: number }[] }>();
  for (const row of rows.results) {
    const accountId = row.member_account_id || row.guest_account_id || "";
    const key = `${row.respondent_kind}:${accountId}`;
    const current = grouped.get(key) ?? { kind: row.respondent_kind, accountId, submissions: 0, surveys: [] };
    const submissions = Number(row.submissions);
    current.submissions += submissions;
    current.surveys.push({ id: row.survey_id, key: row.form_key, remark: row.remark, submissions });
    grouped.set(key, current);
  }
  return [...grouped.values()].sort((left, right) => right.submissions - left.submissions || left.accountId.localeCompare(right.accountId));
}
