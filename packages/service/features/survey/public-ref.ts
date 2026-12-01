import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { surveyQuestionFact } from "@service/features/survey/survey-question.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { createConfigService } from "../../common/config/service.ts";
import { readCacheMany, readCachedRecords, type CmsRefContext, type CmsRefKey, type CmsRefResolver, type CmsResolvedRef } from "../cms/extension.ts";
import { surveyResource } from "./resource.ts";
import { sameTranslationShape } from "../../common/translation/shape.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { publicSurveyCopy, surveyCopyKey } from "./translation.ts";
import { surveyValueNames } from "./values.ts";
import { parseCopy, parseStructure, publicQuestions } from "./document.ts";
import { surveyDefinitionSource } from "./rows.ts";
import { defaultSurveySettings, readFileExtensions, surveySettingsKey } from "./settings.ts";

const emptyCache: Cache = {
  async get() {
    return null;
  },
  async getMany(keys) {
    return keys.map(() => null);
  },
  async put() {},
  async delete() {},
  async list() {
    return [];
  },
};

type PublishedSurveyRow = Readonly<{
  id: string;
  key: string;
  remark: string;
  kind: string;
  status: string;
  identityPolicy: string;
  duplicatePolicy: string;
  structureJson: string;
  copyJson: string;
  cacheGeneration?: string | null;
}>;

export function publishedSurveyCacheKey(id: string) {
  return `survey:site:${id}`;
}

export function publishedSurveyCacheGenerationKey(id: string) {
  return `survey:site-generation:${id}`;
}

export const surveyRef: CmsRefResolver = {
  ...surveyResource,
  types: surveyValueNames,
  async resolve(ctx: CmsRefContext, refs: readonly CmsRefKey[]): Promise<readonly CmsResolvedRef[]> {
    const ids = [...new Set(refs.map(ref => ref.id))];
    const generations = ctx.cache ? await readCacheMany(ctx.cache, ids.map(publishedSurveyCacheGenerationKey)) : [];
    const byId = new Map(ids.map((id, index) => [id, generations[index] ?? null]));
    const rows = await readCachedRecords(ctx, publishedSurveyCacheKey, ids,
      (value): value is PublishedSurveyRow => isPublishedSurveyRow(value) && (value.cacheGeneration ?? null) === byId.get(value.id),
      async missing => (await readPublishedSurveyRows(ctx.database, missing)).map(row => ({
        ...row, cacheGeneration: byId.get(row.id) ?? null,
      })),
    );
    const records = new Map((await presentPublishedSurveys(ctx.database, [...rows.values()])).map((item) => [item.id, item]));
    return refs.flatMap((ref) => {
      const item = records.get(ref.id);
      if (!item) return [];
      const { record, translations } = item;
      return [{ reference: ref.reference, id: ref.id, record, refs: [], translations }];
    });
  },
};

function isPublishedSurveyRow(value: unknown): value is PublishedSurveyRow {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as PublishedSurveyRow;
  return typeof row.id === "string" && typeof row.status === "string" && typeof row.structureJson === "string" && typeof row.copyJson === "string";
}

async function readPublishedSurveyRows(database: Database, ids: readonly string[]) {
  if (!ids.length) return [] as PublishedSurveyRow[];
  const db = orm(database);
  const rows = await db
    .table(fromExpression(`(${surveyDefinitionSource}) form`))
    .selectRaw('id, key, remark, kind, status, identity_policy as "identityPolicy", duplicate_policy as "duplicatePolicy", structure_json as "structureJson", copy_json as "copyJson"')
    .whereRaw(`status='published' and id in (${ids.map(() => "?").join(",")})`)
    .statement(...ids)
    .all<PublishedSurveyRow>();
  return rows.results;
}

async function presentPublishedSurveys(database: Database, rows: readonly PublishedSurveyRow[]) {
  let filePolicy: { maxFileSize: number; fileExtensions: readonly string[] } | undefined;
  const records = [];
  for (const row of rows) {
    if (row.status !== "published") continue;
    const structure = parseStructure(row.structureJson);
    const copy = parseCopy(row.copyJson);
    const policy = structure.questions.some((question) => surveyQuestionFact(question.type)?.file)
      ? filePolicy ??= await readSurveyFilePolicy(database) : undefined;
    const questionsFor = (labels: typeof copy) => publicQuestions(structure, labels).map((question) =>
      policy && surveyQuestionFact(question.type)?.file ? publishedFileQuestion(question, policy) : question);
    const source = publicSurveyCopy(copy, row.remark);
    const record = {
      id: row.id, key: row.key, title: source.title, kind: row.kind,
      identityPolicy: row.identityPolicy, duplicatePolicy: row.duplicatePolicy, questions: questionsFor(copy),
    };
    records.push({
      id: row.id, record,
      translations: [{
        key: surveyCopyKey(row.id), source,
        apply(value: JsonValue | undefined) {
          if (value && sameTranslationShape(source, value)) {
            const labels = value as typeof source;
            const questions = Object.fromEntries(Object.entries(labels.questions).map(([key, translated]) =>
              [key, { ...copy.questions[key], ...translated }]));
            record.title = labels.title;
            record.questions = questionsFor({ title: labels.title, questions });
          }
          return [];
        },
      }],
    });
  }
  return records;
}

async function readSurveyFilePolicy(database: Database) {
  const fallback = { maxFileSize: defaultSurveySettings.maxFileSize, fileExtensions: defaultSurveySettings.fileExtensions };
  try {
    const stored = await createConfigService({ database, cache: emptyCache }).get(surveySettingsKey());
    const row = stored?.value && typeof stored.value === "object" && !Array.isArray(stored.value)
      ? stored.value as { maxFileSize?: unknown; fileExtensions?: unknown }
      : undefined;
    const size = Number(row?.maxFileSize);
    return {
      maxFileSize: Number.isSafeInteger(size) && size >= 1 && size <= 25 * 1024 * 1024 ? size : fallback.maxFileSize,
      fileExtensions: readFileExtensions(row?.fileExtensions) ?? [],
    };
  } catch (error) {
    if (!String(error instanceof Error ? error.message : error).toLowerCase().includes("no such table")) throw error;
  }
  return fallback;
}

function publishedFileQuestion(
  question: ReturnType<typeof publicQuestions>[number],
  policy: { maxFileSize: number; fileExtensions: readonly string[] },
) {
  const listed = policy.fileExtensions.includes("*") ? [] : policy.fileExtensions;
  const fileExtensions = listed.length ? listed.join(",") : undefined;
  const accept = question.accept || fileExtensions;
  return {
    ...question,
    maxFileSize: Math.min(question.maxFileSize ?? policy.maxFileSize, policy.maxFileSize),
    ...(accept ? { accept } : {}),
    ...(fileExtensions ? { fileExtensions } : {}),
  };
}
