import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Translation } from "../../common/translation/contracts.ts";
import { siteTranslationGroup } from "../cms/extension.ts";
import { missingTranslationSources } from "../../common/translation/service.ts";
import { parseCopy, type SurveyCopy } from "./document.ts";
import { surveyDefinitionSource } from "./rows.ts";

export const surveyCopyKey = (id: string) => "survey.copy." + id;

export function publicSurveyCopy(copy: SurveyCopy, remark: string) {
  return {
    title: copy.title || remark,
    questions: Object.fromEntries(Object.entries(copy.questions).map(([key, { images: _images, ...labels }]) => [key, labels] as const)),
  };
}

export async function syncSurveyCopy(database: Database, translation: Pick<Translation, "submit" | "clear">, id: string) {
  const copy = await readPublishedSurveyCopy(database, id);
  if (copy) {
    await translation.submit(siteTranslationGroup, surveyCopyKey(id), copy, undefined, { context: "Survey form title and questions" });
    return true;
  }
  await translation.clear({ key: surveyCopyKey(id) });
  return false;
}

async function readPublishedSurveyCopy(database: Database, id: string) {
  const db = orm(database);
  const row = await db
    .table(fromExpression(`(${surveyDefinitionSource}) form`))
    .selectRaw("remark, copy_json")
    .whereRaw("id=? and status='published'")
    .statement(id)
    .first<{ remark: string; copy_json: string }>();
  return row && publicSurveyCopy(parseCopy(row.copy_json), row.remark);
}

export async function missingPublishedSurveyCopies(database: Database) {
  const db = orm(database);
  const published = await db
    .table(fromExpression(`(${surveyDefinitionSource}) form`))
    .selectRaw("id")
    .whereRaw("status='published' and not exists (select 1 from survey_publication_pending pending where pending.survey_id = form.id)")
    .orderByRaw("id")
    .getResult<{ id: string }>();
  const ids = new Map(published.results.map(({ id }) => [surveyCopyKey(id), id]));
  const missing = await missingTranslationSources(database, [...ids.keys()]);
  return missing.map(key => ids.get(key)!);
}
