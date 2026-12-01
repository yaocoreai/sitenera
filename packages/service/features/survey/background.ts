import type { Cache, Database } from "@platform/capability/contracts.ts";
import { defineBackgroundContribution, defineBackgroundHandlers, defineScheduleHandler, defineScheduleModules } from "../../common/queue/service.ts";
import { defineSchedule } from "../../common/schedule/service.ts";
import { registerTranslationRecordsChanged } from "../../common/translation/service.ts";
import type { Translation } from "../../common/translation/contracts.ts";
import { invalidateTranslatedPageDocuments } from "../cms/service.ts";
import { applySurveyPublication, pendingSurveyPublications, stageMissingSurveyPublications } from "./publication.ts";

const surveyTranslationSchedule = defineSchedule({
  key: "survey.translation.reconcile",
  revision: 1,
  cron: "*/5 * * * *",
  replaySafety: "idempotent",
});

export async function reconcileSurveyTranslations(database: Database, translation: Translation, cache: Cache) {
  const failures: string[] = [];
  try {
    await stageMissingSurveyPublications(database);
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }
  let registered = 0;
  for (const surveyId of await pendingSurveyPublications(database)) {
    try {
      if (await applySurveyPublication(database, () => translation, cache, surveyId)) registered++;
    } catch (error) {
      failures.push(`survey.copy.${surveyId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length) throw new Error("Could not synchronize survey publication: " + failures.join("; "));
  return registered;
}

export const handlers = defineBackgroundHandlers([
  defineScheduleHandler(surveyTranslationSchedule, {
    required: ["database", "translation", "cache"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const translation = capabilities.get("translation") as Translation;
      const cache = capabilities.get("cache") as Cache;
      return async () => { await reconcileSurveyTranslations(database, translation, cache); };
    },
  }),
]);

export const background = defineBackgroundContribution({
  schedules: defineScheduleModules({
    definitions: [surveyTranslationSchedule],
    async loadHandlers() { return { handlers }; },
  }),
});

registerTranslationRecordsChanged(async (database, cache, records) => {
  if (records.some(record => record.key.startsWith("survey.copy."))) await invalidateTranslatedPageDocuments(database, cache);
});
