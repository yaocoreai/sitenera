import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import { surveyKindFact, surveyKindOrCollection } from "@service/features/survey/survey-kind.ts";
import {
  surveyDefinitionStatus,
  surveyIdentityBlocksDuplicate,
  surveyIdentityPolicies,
  type SurveyIdentityPolicy,
} from "@service/features/survey/survey-record.ts";
import { surveyQuestionTypesWhere } from "@service/features/survey/survey-question.ts";
import { SurveyDocumentError, splitDefinition, type SurveyQuestionType } from "./document.ts";
import { SurveyConflictError, SurveyNotFoundError, SurveyValidationError } from "./errors.ts";
import { definitionTable, surveyDefinitionSource, presentDefinition, type DefinitionRow, type SurveyKind } from "./rows.ts";

import { planSurveyPublication } from "./publication.ts";

export { forgetSurveyPublication } from "./publication.ts";

const identities = new Set<string>(surveyIdentityPolicies);
const keyPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export type SurveyDraftInput = {
  key?: string;
  remark: string;
  kind?: string;
  identityPolicy?: string;
  duplicatePolicy?: string;
  notifyEmail?: string | null;
  definition: unknown;
};

export function createSurveyDefinitionService(database: Database) {
  return {
    async list(_siteId: string | undefined, kind?: SurveyKind) {
      const source = kind ? `select * from (${surveyDefinitionSource}) form where kind=?` : `select * from (${surveyDefinitionSource}) form`;
      const db = orm(database);
      const rows = await db
        .table(fromExpression(`(${source}) form`))
        .selectRaw(
          "form.*, (\n          select count(*) from survey_sessions session\n          where session.survey_id = form.id and session.status = 'submitted'\n        ) as submissions",
        )
        .orderByRaw("form.updated_at desc, form.id")
        .statement(...(kind ? [kind] : []))
        .all<DefinitionRow & { submissions: number }>();
      return rows.results.map((row) => ({ ...presentDefinition(row), submissions: Number(row.submissions) }));
    },
    async get(_siteId: string | undefined, surveyId: string) {
      const row = await readDefinition(database, surveyId);
      return row ? presentDefinition(row) : undefined;
    },
    async resolve(_siteId: string | undefined, ids: readonly string[]) {
      const uniqueIds = [...new Set(ids)];
      if (uniqueIds.length < 1 || uniqueIds.length > 100) throw new SurveyValidationError("Invalid survey ids");
      const db = orm(database);
      const rows = await db
        .table(fromExpression(`(${surveyDefinitionSource}) form`))
        .selectRaw("id, key, remark, kind, status")
        .whereRaw(`id in (${uniqueIds.map(() => "?").join(",")})`)
        .statement(...uniqueIds)
        .all<{ id: string; key: string; remark: string; kind: SurveyKind; status: string }>();
      const byId = new Map(rows.results.map((row) => [row.id, row]));
      return uniqueIds.flatMap((id) => {
        const row = byId.get(id);
        if (!row) return [];
        return [{ id: row.id, key: row.key, remark: row.remark, kind: row.kind, status: row.status }];
      });
    },
    async create(_siteId: string | undefined, input: SurveyDraftInput) {
      const draft = readDraft(input, true);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      try {
        const db = orm(database);
        await db
          .table(fromExpression(definitionTable(draft.kind)))
          .insertValues(
            [
              "id",
              "key",
              "remark",
              "status",
              "identity_policy",
              "duplicate_policy",
              "notify_email",
              "structure_json",
              "copy_json",
              "created_at",
              "updated_at",
            ],
            `(?,?,?,'${surveyDefinitionStatus.draft}',?,?,?,?,?,?,?)`,
          )
          .statement(
            id,
            draft.key,
            draft.remark,
            draft.identityPolicy,
            draft.duplicatePolicy,
            draft.notifyEmail,
            JSON.stringify(draft.structure),
            JSON.stringify(draft.copy),
            now,
            now,
          )
          .run();
      } catch (error) {
        if (isDatabaseConstraintError(error, "unique")) throw new SurveyConflictError("Survey key already exists");
        if (isDatabaseConstraintError(error, "check")) throw new SurveyValidationError("Invalid survey policy");
        throw error;
      }
      return presentDefinition((await readDefinition(database, id))!);
    },
    async update(_siteId: string | undefined, surveyId: string, input: SurveyDraftInput) {
      const current = await requireDefinition(database, surveyId);
      const draft = readDraft(
        { ...input, key: current.key, kind: current.kind },
        false,
      );
      const now = new Date().toISOString();
      const db = orm(database);
      const mutation = db
        .table(fromExpression(definitionTable(current.kind)))
        .updateRaw(
          "remark=?, identity_policy=?, duplicate_policy=?, notify_email=?,\n          structure_json=?, copy_json=?, updated_at=?",
        )
        .whereRaw("id=?")
        .statement(
          draft.remark,
          draft.identityPolicy,
          draft.duplicatePolicy,
          draft.notifyEmail,
          JSON.stringify(draft.structure),
          JSON.stringify(draft.copy),
          now,
          surveyId,
        );
      const [saved] = await database.batch([mutation, planSurveyPublication(database, surveyId, now)]);
      if (!saved?.rowsWritten) throw new SurveyNotFoundError("Survey not found");
      return presentDefinition((await readDefinition(database, surveyId))!);
    },
    async publish(_siteId: string | undefined, surveyId: string) {
      const current = await requireDefinition(database, surveyId);
      if (current.status === surveyDefinitionStatus.published) {
        await planSurveyPublication(database, surveyId).run();
        return presentDefinition(current);
      }
      const now = new Date().toISOString();
      const db = orm(database);
      const mutation = db
        .table(fromExpression(definitionTable(current.kind)))
        .updateRaw(`status='${surveyDefinitionStatus.published}', updated_at=?`)
        .whereRaw(`id=? and status<>'${surveyDefinitionStatus.published}'`)
        .statement(now, surveyId);
      const [saved] = await database.batch([mutation, planSurveyPublication(database, surveyId, now)]);
      if (!saved?.rowsWritten) throw new SurveyNotFoundError("Survey not found");
      return presentDefinition((await readDefinition(database, surveyId))!);
    },
    async close(_siteId: string | undefined, surveyId: string) {
      const current = await requireDefinition(database, surveyId);
      if (current.status !== surveyDefinitionStatus.published) throw new SurveyConflictError("Survey is not published");
      const now = new Date().toISOString();
      const db = orm(database);
      const mutation = db
        .table(fromExpression(definitionTable(current.kind)))
        .updateRaw(`status='${surveyDefinitionStatus.closed}', updated_at=?`)
        .whereRaw(`id=? and status='${surveyDefinitionStatus.published}'`)
        .statement(now, surveyId);
      const [saved] = await database.batch([mutation, planSurveyPublication(database, surveyId, now)]);
      if (!saved?.rowsWritten) throw new SurveyConflictError("Survey is not published");
      return presentDefinition((await readDefinition(database, surveyId))!);
    },
    async delete(_siteId: string | undefined, surveyId: string) {
      const current = await requireDefinition(database, surveyId);
      const db = orm(database);
      const written = await database.batch([
        db
          .table("survey_answer_options")
          .where(
            db
              .table("survey_answers")
              .as("answer")
              .project(expr.col("answer.id"))
              .join(
                "survey_sessions",
                "session",
                expr.eq(expr.col("session.id"), expr.col("answer.session_id")),
              )
              .where(expr.eq(expr.col("session.survey_id"), surveyId))
              .contains(expr.col("answer_id")),
          )
          .delete()
          .statement(),
        db
          .table("survey_answer_files")
          .where(
            db
              .table("survey_answers")
              .as("answer")
              .project(expr.col("answer.id"))
              .join(
                "survey_sessions",
                "session",
                expr.eq(expr.col("session.id"), expr.col("answer.session_id")),
              )
              .where(expr.eq(expr.col("session.survey_id"), surveyId))
              .contains(expr.col("answer_id")),
          )
          .delete()
          .statement(),
        db
          .table("survey_answers")
          .where(
            db
              .table("survey_sessions")
              .project(expr.col("id"))
              .where(expr.eq(expr.col("survey_id"), surveyId))
              .contains(expr.col("session_id")),
          )
          .delete()
          .statement(),
        db
          .table("survey_deliveries")
          .where(
            db
              .table("survey_sessions")
              .project(expr.col("id"))
              .where(expr.eq(expr.col("survey_id"), surveyId))
              .contains(expr.col("session_id")),
          )
          .delete()
          .statement(),
        db.table("survey_sessions").where("survey_id", surveyId).delete().statement(),
        db
          .table(fromExpression(definitionTable(current.kind)))
          .deleteFrom()
          .whereRaw("id=?")
          .statement(surveyId),
        planSurveyPublication(database, surveyId),
      ]);
      if ((written.at(-2)?.rowsWritten ?? 0) < 1) throw new SurveyNotFoundError("Survey not found");
      return { id: surveyId, deleted: true };
    },
  };
}

async function readDefinition(database: Database, surveyId: string) {
  const db = orm(database);
  return db
    .table(fromExpression(`(${surveyDefinitionSource}) form`))
    .selectRaw("*")
    .whereRaw("id=?")
    .statement(surveyId)
    .first<DefinitionRow>();
}

async function requireDefinition(database: Database, surveyId: string) {
  const row = await readDefinition(database, surveyId);
  if (!row) throw new SurveyNotFoundError("Survey not found");
  return row;
}

function readDraft(
  input: SurveyDraftInput,
  creating: boolean,
) {
  const remark = input.remark.trim();
  const key = (input.key ?? "").trim();
  if (creating && (!keyPattern.test(key) || key.length > 64)) throw new SurveyValidationError("Invalid survey key");
  if (!remark || remark.length > 160) throw new SurveyValidationError("Invalid survey remark");
  const kind: SurveyKind = surveyKindOrCollection(input.kind);
  const identityPolicy = input.identityPolicy ?? "any";
  const duplicatePolicy = input.duplicatePolicy ?? surveyKindFact(kind).defaultDuplicate;
  const allowedDuplicates = new Set<string>(surveyKindFact(kind).duplicates);
  if (!identities.has(identityPolicy) || !allowedDuplicates.has(duplicatePolicy) || !policiesFit(identityPolicy, duplicatePolicy)) {
    throw new SurveyValidationError("Invalid survey policy");
  }
  const notifyEmail = normalizeEmail(input.notifyEmail);
  let documents;
  try {
    documents = splitDefinition(input.definition, remark);
  } catch (error) {
    if (error instanceof SurveyDocumentError) throw new SurveyValidationError(error.message);
    throw error;
  }
  const allowedTypes = new Set<SurveyQuestionType>(surveyQuestionTypesWhere((fact) => surveyKindFact(kind).accepts(fact.availability)));
  if (documents.structure.questions.some((question) => !allowedTypes.has(question.type))) {
    throw new SurveyValidationError("Invalid question type");
  }
  return { key, remark, kind, identityPolicy, duplicatePolicy, notifyEmail, ...documents, copy: { ...documents.copy, title: remark } };
}

function policiesFit(identity: string, duplicate: string) {
  if (!(surveyIdentityPolicies as readonly string[]).includes(identity)) return true;
  return !surveyIdentityBlocksDuplicate(identity as SurveyIdentityPolicy, duplicate);
}

function normalizeEmail(value: string | null | undefined) {
  if (value == null || value.trim() === "") return null;
  const email = value.trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new SurveyValidationError("Invalid notify email");
  return email;
}
