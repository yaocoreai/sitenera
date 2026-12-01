import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { Translation } from "../../common/translation/contracts.ts";
import { invalidateTranslatedPageDocuments } from "../cms/service.ts";
import { publishedSurveyCacheGenerationKey, publishedSurveyCacheKey } from "./public-ref.ts";
import { missingPublishedSurveyCopies, syncSurveyCopy } from "./translation.ts";

const publicationLeaseMs = 5 * 60_000;

function surveyPublicationInsert(database: Database, surveyId: string, now: string) {
  return orm(database).table("survey_publication_pending")
    .insertValues(["survey_id", "revision", "updated_at"], "(?, ?, ?)", surveyId, crypto.randomUUID(), now);
}

export function planSurveyPublication(database: Database, surveyId: string, now = new Date().toISOString()) {
  return surveyPublicationInsert(database, surveyId, now)
    .onConflictRaw("(survey_id) do update set revision=excluded.revision, updated_at=excluded.updated_at")
    .statement();
}

export async function forgetSurveyPublication(database: Database, cache: Cache, _siteId: string | undefined, surveyId: string) {
  await cache.put(publishedSurveyCacheGenerationKey(surveyId), crypto.randomUUID());
  await cache.delete(publishedSurveyCacheKey(surveyId));
  await invalidateTranslatedPageDocuments(database, cache);
}

export async function applySurveyPublication(database: Database, getTranslation: () => Translation | Promise<Translation>, cache: Cache, surveyId: string) {
  const db = orm(database);
  const claimId = crypto.randomUUID();
  const now = new Date().toISOString();
  const pending = db.table("survey_publication_pending").where("survey_id", surveyId);
  const ownClaim = pending.where("claim_id", claimId);
  const [claim, snapshot] = await database.batch([
    pending.where(availableClaim(now)).update({
      claim_id: claimId, claimed_until: new Date(Date.parse(now) + publicationLeaseMs).toISOString(),
    }).statement(),
    ownClaim.select("revision").statement(),
  ]);
  if (!claim?.rowsWritten) return;
  const revision = (snapshot?.results?.[0] as { revision: string } | undefined)?.revision;
  if (!revision) throw new Error("Survey publication claim is missing");
  try {
    let published: boolean;
    try {
      published = await syncSurveyCopy(database, await getTranslation(), surveyId);
    } finally {
      await forgetSurveyPublication(database, cache, undefined, surveyId);
    }
    const acknowledged = await ownClaim.where("revision", revision).delete().run();
    if (!acknowledged.rowsWritten) {
      await release();
    }
    return published;
  } catch (error) {
    await release();
    throw error;
  }

  async function release() {
    const time = new Date().toISOString();
    await database.batch([
      ownClaim.update({ claim_id: null, claimed_until: null, updated_at: time }).statement(),
      surveyPublicationInsert(database, surveyId, time).onConflictRaw("(survey_id) do nothing").statement(),
    ]);
  }
}

export async function pendingSurveyPublications(database: Database) {
  const rows = await orm(database).table("survey_publication_pending").select("survey_id")
    .where(availableClaim(new Date().toISOString()))
    .orderBy("updated_at").orderBy("survey_id").limit(100).getResult<{ survey_id: string }>();
  return rows.results.map(row => row.survey_id);
}

export async function stageMissingSurveyPublications(database: Database) {
  const missing = await missingPublishedSurveyCopies(database);
  const now = new Date().toISOString();
  for (let offset = 0; offset < missing.length; offset += 50) {
    await database.batch(missing.slice(offset, offset + 50).map(id =>
      surveyPublicationInsert(database, id, now).onConflictRaw("(survey_id) do nothing").statement()));
  }
}

function availableClaim(now: string) {
  return expr.any(expr.isNull(expr.col("claimed_until")), expr.lte(expr.col("claimed_until"), now));
}
