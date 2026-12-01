import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { AI } from "../ai/contracts.ts";
import { AIAgentDisabledError, AINotConfiguredError, AIProviderDisabledError } from "../ai/service.ts";
import type { Cache, Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import type { Translation } from "./contracts.ts";
import { adminSceneGroup, adminUiGroup, isAdminTranslationGroup, legacyAdminUiGroup, sceneTexts } from "./admin-scenes.ts";
import { requestSceneTranslation, requestTranslation } from "./generate.ts";
import { translationSyncGroupJob, type TranslationSyncGroupPayload, type TranslationTranslateKeyPayload } from "./jobs.ts";
import { commitTranslatedWork, drainTranslationEffects, listTranslationSources, readTranslationSource, translationRecordMatchesSource } from "./service.ts";
import { translationSettings } from "./settings.ts";
import { claimTranslationWork, failTranslationWork, fillTranslationSlots, finishTranslationWork, rebaseSourceLocale, renewTranslationWork, requestTranslationWork } from "./work.ts";

export type TranslationJobDependencies = Readonly<{
  database: Database;
  cache: Cache;
  translation: Translation;
  queue: Queue;
  ai?: Pick<AI, "run">;
}>;

export async function runTranslateKey(dependencies: TranslationJobDependencies, job: TranslationTranslateKeyPayload, signal?: AbortSignal) {
  let payload = job;
  if (!await claimTranslationWork(dependencies.database, payload)) return;
  let awaitingAI = false;
  try {
    const source = await readTranslationSource(dependencies.database, payload.key);
    if (source?.groupKey === adminUiGroup && payload.groupKey === legacyAdminUiGroup) {
      payload = { ...payload, groupKey: adminUiGroup };
    }
    if (!source || source.groupKey !== payload.groupKey || source.version !== payload.version || source.sourceLocale === payload.locale) {
      await finishTranslationWork(dependencies.database, payload).run();
      return;
    }
    const previous = await dependencies.translation.get(source.key, payload.locale);
    if (previous?.origin === "translated" && translationRecordMatchesSource(previous, source)) {
      await finishTranslationWork(dependencies.database, payload).run();
      return;
    }
    if (!dependencies.ai) throw new AINotConfiguredError();
    const beforePart = async () => {
      signal?.throwIfAborted();
      if (!await renewTranslationWork(dependencies.database, payload)) throw new Error("Translation attempt is no longer active");
    };
    const previousValue = previous?.sourceVersion === source.version && !translationRecordMatchesSource(previous, source) ? undefined : previous?.value;
    const input = { sourceLocale: source.sourceLocale, targetLocale: payload.locale, context: source.context ?? source.key };
    const scene = source.groupKey === adminSceneGroup ? sceneTexts(source.source) : undefined;
    let expectedRevision = previous?.revision ?? null;
    const translated = scene
      ? await requestSceneTranslation(dependencies.ai, { ...input, value: scene, previous: previousValue }, {
        signal,
        beforePart,
        async checkpoint(texts) {
          const saved = await commitTranslatedWork(dependencies, payload, texts, { complete: false, expectedRevision });
          if (!saved) throw new Error("Translation scene changed during an active job");
          expectedRevision = saved.revision;
        },
      })
      : await requestTranslation(dependencies.ai, {
        ...input,
        value: source.source,
        ...(previous && previous.origin !== "copied" ? { previous: previousValue } : {}),
      }, { signal, beforePart });
    signal?.throwIfAborted();
    const saved = await commitTranslatedWork(dependencies, payload, translated, scene ? { complete: true, expectedRevision } : undefined);
    if (!saved) {
      await failTranslationWork(dependencies.database, payload, new Error("Translation commit did not write"));
      return;
    }
    await drainTranslationEffects(dependencies.database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
  } catch (error) {
    if (signal?.aborted) {
      const now = new Date().toISOString();
      const db = orm(dependencies.database);
      await db
        .table("translation_work")
        .where("key", payload.key)
        .where("locale", payload.locale)
        .where("attempt_id", payload.attemptId)
        .where("state", "running")
        .update({
          state: "queued",
          next_attempt_at: now,
          lease_until: null,
          last_error: null,
          updated_at: now,
        })
        .run();
      return;
    }
    awaitingAI = error instanceof AIProviderDisabledError || error instanceof AIAgentDisabledError || error instanceof AINotConfiguredError;
    await failTranslationWork(dependencies.database, payload, error, undefined, awaitingAI);
  } finally {
    if (!signal?.aborted && !awaitingAI) await fillTranslationSlots({ database: dependencies.database, queue: dependencies.queue });
  }
}

export async function runSyncGroup(dependencies: Pick<TranslationJobDependencies, "database" | "queue"> & Partial<Pick<TranslationJobDependencies, "cache">>, payload: TranslationSyncGroupPayload) {
  if (isAdminTranslationGroup(payload.groupKey)) return;
  const db = orm(dependencies.database);
  const group = await db
    .table("translation_groups")
    .select("source_locale")
    .whereBinary("group_key", payload.groupKey)
    .whereNotNull("source_locale")
    .first<{ source_locale: string }>();
  if (!group?.source_locale) return;
  const locales = await db
    .table("translation_group_locales")
    .project(expr.col("locale"))
    .where(
      expr.all(
        expr.eq(expr.col("group_key"), expr.binaryText(payload.groupKey)),
        expr.isNull(expr.col("removed_at")),
        expr.ne(expr.col("locale"), expr.binaryText(group.source_locale)),
      ),
    )
    .orderByExpression(expr.binaryText(expr.col("locale")))
    .getResult<{ locale: string }>();
  const sources = await listTranslationSources(dependencies.database, {
    groupKey: payload.groupKey,
    ...(payload.cursor ? { afterKey: payload.cursor } : {}),
    limit: 10,
  });
  const now = new Date().toISOString();
  for (const source of sources) {
    const current = await rebaseSourceLocale(dependencies.database, source, group.source_locale, now, dependencies.cache);
    for (const row of locales.results) {
      if (row.locale) await requestTranslationWork(dependencies, current, row.locale, now);
    }
  }
  const last = sources.at(-1);
  if (sources.length === 10 && last) {
    await dependencies.queue.enqueue({ job: translationSyncGroupJob, payload: { groupKey: payload.groupKey, cursor: last.key } });
  }
}
