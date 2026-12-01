import { notifyTranslationRecordsChanged } from "./follow-up.ts";
import { translationLocaleGenerationKey } from "@platform/http/cache-control.ts";
import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { expr, Expression, increment } from "@platform/database/expression.ts";
import { log } from "@platform/log/index.ts";
import { readQueryMemo } from "@platform/service/query-memo.ts";
import { readWorkersRequestWaitUntil } from "@platform/service/host.ts";
import { adminSceneGroup, adminTranslationGroupsSql, sceneTexts } from "./admin-scenes.ts";
import { translationTranslateKeyJob } from "./jobs.ts";
import { readActiveJobRevisionTime } from "../queue/service.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { enqueueCacheKey, singleflight } from "../cache/service.ts";
import type { Cache } from "@platform/cache/contracts.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import {
  translationLocaleStatuses,
  type Translation,
  type TranslationClear,
  type TranslationCopy,
  type TranslationGroupLocaleChange,
  type TranslationGroupProgress,
  type TranslationJobEnqueuer,
  type TranslationListQuery,
  type TranslationLocaleStatus,
  type TranslationOrigin,
  type TranslationPage,
  type TranslationProgress,
  type TranslationProgressCounts,
  type TranslationRecord,
  type TranslationRenderOptions,
  type TranslationRenderRow,
  type TranslationSetGroupLocales,
  type TranslationSourceDetail,
  type TranslationSourcePage,
  type TranslationSourceProgress,
  type TranslationSourceQuery,
  type TranslationSourceRecord,
  type TranslationWrite,
} from "./contracts.ts";
import {
  type TranslationEffectRow,
  completeTranslationEffect,
  dispatchTranslationEffects,
  translationEffectAfterDeleteStatement,
  translationEffectFromCurrentStatement,
  translationEffectFromRecordStatement,
} from "./effect.ts";
import { alignTranslation, sameTranslationShape, translationLiteralError, TranslationShapeError } from "./shape.ts";
import { translationSettings } from "./settings.ts";
import { captureTranslationRelease, isTranslationRelease, readTranslationReleaseSequence } from "./releases.ts";
import { sourceIntentAllowsTranslationPredicate, sourceIntentAllowsTranslationSql, translationSourceChecksum } from "./source-intents.ts";
import { forgetSourceHead, readSourceHead, rememberSourceHead, translationSourceCacheKey } from "./source-cache.ts";
import { behindSourceSql, enqueueGroupSync, finishCommittedTranslationWork, matchingTranslationSourceSql, reconcileTranslationWork, requestTranslationWork, writeTranslationWorkBatch, type TranslationWorkPayload, type TranslationWorkProgress } from "./work.ts";

export {
  prepareTranslationSourceIntent,
  prepareTranslationSourceRetirement,
  prepareTranslationSourceRetirements,
  readTranslationSourceIntents,
  readTranslationCopySource,
  translationSourceHeadFromDetail,
  reconcileTranslationSourceIntents,
  translationSourceIntentExists,
  type TranslationSourceOwner,
} from "./source-intents.ts";
export { translationAgent, translationInstructions } from "./agent.ts";
export { createTranslationReleaseGeneration, isTranslationRelease } from "./releases.ts";

export function captureCmsTranslationRelease(database: Database, locale: string, generation: string) {
  return captureTranslationRelease(database, normalizeTranslationLocale(locale), generation);
}

export async function readCmsTranslationReleaseSequence(database: Database, locale: string, generation: string) {
  if (!isTranslationRelease(generation)) return;
  return (await readTranslationReleaseSequence(database, normalizeTranslationLocale(locale), generation))?.sequence;
}

export async function enableCmsTranslationPublication(database: Database, cache: Cache, locale: string) {
  const language = normalizeTranslationLocale(locale);
  const generation = await cache.get(translationLocaleGenerationKey(language));
  if (database.dialect !== "sqlite" || !generation || !await readCmsTranslationReleaseSequence(database, language, generation)) {
    throw new Error("A captured public translation baseline is required");
  }
  await database.prepare("insert into translation_publication_locales(locale) values (?) on conflict(locale) do nothing").bind(language).run();
}

export async function readCmsTranslationPublicationLocales(database: Database, locales: readonly string[]) {
  if (database.dialect !== "sqlite" || !locales.length) return new Set<string>();
  const { results } = await database.prepare("select locale from translation_publication_locales where locale in (select value from json_each(?))")
    .bind(JSON.stringify(locales)).all<{ locale: string }>();
  return new Set(results.map(row => row.locale));
}

export async function hasPendingCmsTranslationPublicationEffects(database: Database, locale: string) {
  return Boolean(await database.prepare("select 1 from translation_effects where locale=? and key>='cms.' collate binary and key<'cms/' collate binary limit 1")
    .bind(locale).first());
}
export { registerTranslationFollowUp, registerTranslationRecordsChanged, registerTranslationRemoval } from "./follow-up.ts";
export { completeTranslationEffect };
export { sameTranslationShape } from "./shape.ts";
export { translationWorkStateExpression } from "./state.ts";

const maxPageSize = 100;
const maxKeyLength = 628;
const maxKeyPrefixes = 32;
const translationCacheByteLimit = 1_080_000;

export class TranslationValidationError extends Error {}
export class TranslationConflictError extends Error {}

export type TranslationDependencies = Readonly<{
  cache: Cache;
  database: Database;
  queue?: TranslationJobEnqueuer;
}>;

type TranslationCacheEntry = Readonly<{
  revision: number;
  record: TranslationRecord | null;
  bypass?: boolean;
}>;

type TranslationIdentity = Readonly<{
  key: string;
  locale: string;
}>;

type TranslationRow = TranslationIdentity &
  Readonly<{
    value_json: string;
    revision: number;
    source_checksum: string | null;
    source_version: number | null;
    origin: string | null;
    created_at: string;
    updated_at: string;
  }>;

type TranslationHead = Readonly<{
  revision: number;
  created_at: string;
}>;

export function createTranslationService(dependencies: TranslationDependencies): Translation {
  const database = dependencies.database;
  const reads = new Map<string, Promise<TranslationRecord | undefined>>();
  return {
    async get(key, locale) {
      return loadTranslation(dependencies, reads, identity(key, locale));
    },
    async getMany(keys, locale) {
      return loadTranslations(dependencies, keys, locale);
    },
    async readCachedCurrent(keys, locale) {
      return readCachedCurrentTranslations(dependencies, keys, locale);
    },
    async hasRecordsWithPrefix(prefix, locale) {
      const range = keyRange(normalizeKeyPrefix(prefix));
      const db = orm(database);
      const row = await db
        .table("translation_records")
        .selectRaw("1 as present")
        .whereRaw("locale=? and key>=? and key<?")
        .limitRaw("1")
        .statement(normalizeTranslationLocale(locale), ...range)
        .first();
      return Boolean(row);
    },
    async getManyWithSource(keys, locale, options) {
      return readTranslationsWithSource(dependencies, keys, locale, options?.requireRecord === true, options?.repairCache !== false);
    },
    getManyForRender(keys, locale, options) {
      return readTranslationsForRender(database, keys, locale, options);
    },
    list(input) {
      return listTranslations(dependencies, reads, input);
    },
    async put(input) {
      return writeTranslation(dependencies, input);
    },
    async submit(groupKey, key, value, copies, options) {
      await submitTranslation(dependencies, groupKey, key, value, copies, false, undefined, options?.context, options?.targetLocale);
    },
    submitGuarded(groupKey, key, value, guard, copies, options) {
      return submitTranslation(dependencies, groupKey, key, value, copies, false, guard, options?.context, undefined, options?.enqueue);
    },
    async submitIfMissing(groupKey, key, value, guard, options) {
      return Boolean(await submitTranslation(dependencies, groupKey, key, value, [], true, guard, options?.context));
    },
    async setGroupLocales(input) {
      return replaceGroupLocales(dependencies, input);
    },
    async retry(input) {
      const result = await reconcileTranslationWork(dependencies, {
        ...("key" in input ? { key: normalizeKey(input.key), locale: input.locale && normalizeTranslationLocale(input.locale) } : {}),
        manual: true,
      });
      await publishReconcile(dependencies, result.purged);
      return { dispatched: result.dispatched, failed: result.failed, skipped: result.skipped };
    },
    progress() {
      return readTranslationProgress(dependencies);
    },
    listSources(input) {
      return listTranslationSourceProgress(dependencies, input);
    },
    readSource(key) {
      return readTranslationSourceProgress(dependencies, key);
    },
    async clear(input, options) {
      await clearTranslation(dependencies, input, options?.guard);
    },
    async delete(key, locale, expectedRevision) {
      const id = identity(key, locale);
      const revision = assertExpectedRevision(expectedRevision);
      const now = new Date().toISOString();
      const db = orm(database);
      const results = await database.batch([
        db
          .table("translation_records")
          .whereBinary("key", id.key)
          .whereBinary("locale", id.locale)
          .where("revision", revision)
          .delete()
          .statement(),
        translationEffectAfterDeleteStatement(database, id.key, id.locale, revision, now),
      ]);
      const deleted = Boolean(results[0]?.rowsWritten);
      if (deleted) {
        await publishTranslationRemovals(dependencies, [{ ...id, revision }]);
        await drainTranslationEffects(database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
      }
      return deleted;
    },
    async deletePrefix(prefixInput) {
      return removeTranslationPrefix(dependencies, prefixInput);
    },
  };
}

export function normalizeTranslationLocale(value: string): string {
  if (typeof value !== "string") throw new TranslationValidationError("Invalid translation locale");
  const result = value.trim().toLowerCase();
  if (!result || result.length > 32) throw new TranslationValidationError("Invalid translation locale");
  try {
    new Intl.Locale(result);
  } catch {
    throw new TranslationValidationError("Invalid translation locale");
  }
  return result;
}

async function listTranslations(
  dependencies: TranslationDependencies,
  reads: Map<string, Promise<TranslationRecord | undefined>>,
  input: TranslationListQuery,
): Promise<TranslationPage> {
  const page = positiveInteger(input.page, "page");
  const pageSize = positiveInteger(input.pageSize, "pageSize");
  if (pageSize > maxPageSize) {
    throw new TranslationValidationError(`pageSize must be between 1 and ${maxPageSize}`);
  }
  const database = dependencies.database;
  const filter = translationFilter(input);
  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) throw new TranslationValidationError("page is too large");
  const where = filter.sql ? ` where ${filter.sql}` : "";
  const db = orm(database);
  const listed = await db
    .table(fromExpression("(select count(*) as total from translation_filtered) as counted"))
    .selectRaw(
      "counted.total as total, translation_page.key as key, translation_page.locale as locale, translation_page.value_json as value_json, translation_page.revision as revision, translation_page.source_checksum as source_checksum, translation_page.source_version as source_version, translation_page.origin as origin, translation_page.created_at as created_at, translation_page.updated_at as updated_at",
    )
    .joinRaw(
      "left join ( select records.key as key, records.locale as locale, records.value_json as value_json, records.revision as revision, records.source_checksum as source_checksum, records.source_version as source_version, records.origin as origin, records.created_at as created_at, records.updated_at as updated_at from translation_filtered join translation_records as records on records.key = translation_filtered.key collate binary and records.locale = translation_filtered.locale collate binary order by translation_filtered.key collate binary, translation_filtered.locale collate binary limit ? offset ? ) as translation_page on 1 = 1",
    )
    .orderByRaw("translation_page.key collate binary, translation_page.locale collate binary")
    .withRaw(`translation_filtered as ( select key, locale from translation_records${where} )`)
    .statement(...filter.values, pageSize, offset)
    .all<TranslationRow & Readonly<{ total?: unknown }>>();
  if (!Array.isArray(listed.results)) throw new Error("Page query did not return items");
  const total = readTotal(listed.results[0]?.total);
  return {
    items: await Promise.all(
      listed.results
        .filter((row) => row.key != null && row.locale != null)
        .map((row) => readListedTranslation(dependencies, reads, row)),
    ),
    total,
    page,
    pageSize,
    pageCount: total === 0 ? 0 : Math.ceil(total / pageSize),
  };
}

function translationFilter(input: TranslationListQuery) {
  const predicates: string[] = [];
  const values: unknown[] = [];
  if (input.key !== undefined) {
    predicates.push("key = ? collate binary");
    values.push(normalizeKey(input.key));
  }
  if (input.keyPrefix !== undefined) {
    predicates.push("(key >= ? collate binary and key < ? collate binary)");
    values.push(...keyRange(normalizeKeyPrefix(input.keyPrefix)));
  }
  if (input.keyPrefixes !== undefined) {
    const prefixes = input.keyPrefixes;
    if (!Array.isArray(prefixes) || prefixes.length < 1 || prefixes.length > maxKeyPrefixes) {
      throw new TranslationValidationError(`keyPrefixes must contain between 1 and ${maxKeyPrefixes} values`);
    }
    const normalized = [...new Set(prefixes.map(normalizeKeyPrefix))];
    predicates.push(`(${normalized.map(() => "(key >= ? collate binary and key < ? collate binary)").join(" or ")})`);
    values.push(...normalized.flatMap(keyRange));
  }
  if (input.keySuffix !== undefined) {
    const suffix = normalizeKeySuffix(input.keySuffix);
    predicates.push("substr(key, -?) = ? collate binary");
    values.push(suffix.length, suffix);
  }
  if (input.locale !== undefined) {
    predicates.push("locale = ? collate binary");
    values.push(normalizeTranslationLocale(input.locale));
  }
  return { sql: predicates.join(" and "), values };
}

const hotTranslationLimit = 4096;
type HotTranslation = { record: TranslationRecord; expiresAt: number };
type HotTranslationCache = { entries: Map<string, HotTranslation>; generation: number };
const hotTranslations = new WeakMap<Cache, HotTranslationCache>();

function hotTranslationCache(cache: Cache): HotTranslationCache {
  let local = hotTranslations.get(cache);
  if (!local) {
    local = { entries: new Map(), generation: 0 };
    hotTranslations.set(cache, local);
  }
  return local;
}

function hotTranslationId(key: string, locale: string) {
  return `${locale}\0${key}`;
}

function readHotTranslation(local: HotTranslationCache, key: string, locale: string) {
  const id = hotTranslationId(key, locale);
  const entry = local.entries.get(id);
  if (!entry) return undefined;
  local.entries.delete(id);
  if (entry.expiresAt <= Date.now()) return undefined;
  local.entries.set(id, entry);
  return entry.record;
}

function storeHotTranslation(local: HotTranslationCache, record: TranslationRecord) {
  const id = hotTranslationId(record.key, record.locale);
  const current = local.entries.get(id);
  if (current && current.expiresAt > Date.now() && current.record.revision > record.revision) return;
  local.entries.delete(id);
  local.entries.set(id, { record, expiresAt: Date.now() + translationSettings().recordCacheTtl * 1000 });
  if (local.entries.size > hotTranslationLimit) {
    const oldest = local.entries.keys().next().value;
    if (oldest !== undefined) local.entries.delete(oldest);
  }
}

function forgetHotTranslation(cache: Cache, key: string, locale: string) {
  const local = hotTranslationCache(cache);
  local.generation++;
  local.entries.delete(hotTranslationId(key, locale));
}

async function loadTranslations(
  dependencies: TranslationDependencies,
  keys: readonly string[],
  locale: string,
) {
  const ids = keys.map((key) => identity(key, locale));
  const resolved = new Map<string, TranslationRecord | undefined>();
  const uniqueIds = [...new Map(ids.map((id) => [id.key, id])).values()];
  const misses: TranslationIdentity[] = [];
  const local = hotTranslationCache(dependencies.cache);
  const generation = local.generation;
  for (const id of uniqueIds) {
    const hot = readHotTranslation(local, id.key, id.locale);
    if (hot) {
      resolved.set(id.key, hot);
      continue;
    }
    misses.push(id);
  }
  if (misses.length && misses[0]) {
    const rows = await readTranslationRows(dependencies.database, misses[0].locale, misses.map((id) => id.key));
    const byKey = new Map(rows.map((row) => [row.key, row]));
    for (const id of misses) {
      const row = byKey.get(id.key);
      if (!row) {
        resolved.set(id.key, undefined);
        continue;
      }
      const record = toRecord(row);
      resolved.set(id.key, record);
      if (local.generation === generation) storeHotTranslation(local, record);
    }
  }
  return ids.map((id) => resolved.get(id.key));
}

async function readTranslationRows(database: Database, locale: string, keys: readonly string[]) {
  const rows: TranslationRow[] = [];
  const chunkSize = 80;
  for (let offset = 0; offset < keys.length; offset += chunkSize) {
    const chunk = keys.slice(offset, offset + chunkSize);
    const predicates = chunk.map(() => "key = ? collate binary").join(" or ");
    const db = orm(database);
    const found = await db
      .table("translation_records")
      .selectRaw(
        "key, locale, value_json, revision, source_checksum, source_version, origin, created_at, updated_at",
      )
      .whereRaw(`locale = ? collate binary and (${predicates})`)
      .statement(locale, ...chunk)
      .all<TranslationRow>();
    rows.push(...found.results);
  }
  return rows;
}

export async function readCurrentTranslationRecords(database: Database, keys: readonly string[], locale: string) {
  const rows = await readTranslationRows(database, locale, keys);
  return new Map(rows.map((row) => [row.key, toRecord(row)]));
}

async function loadTranslation(
  dependencies: TranslationDependencies,
  reads: Map<string, Promise<TranslationRecord | undefined>>,
  id: TranslationIdentity,
) {
  const cacheKey = await translationCacheKey(id.key, id.locale);
  return singleflight(reads, cacheKey, () => readTranslation(dependencies, id, cacheKey));
}

async function readTranslation(
  dependencies: TranslationDependencies,
  id: TranslationIdentity,
  cacheKey: string,
) {
  const raw = await dependencies.cache.get(cacheKey);
  const cached = readTranslationCache(raw);
  if (!cached?.bypass && cached && cacheEntryMatches(cached, id)) return cached.record ?? undefined;
  const row = await readTranslationRow(dependencies.database, id);
  if (!row) return undefined;
  const record = toRecord(row);
  await rememberTranslation(dependencies.cache, cacheKey, record);
  return record;
}

const templateSourceKeys = new Set<string>();

export function registerTranslationTemplate(key: string) {
  templateSourceKeys.add(key);
}

async function writeTranslation(dependencies: TranslationDependencies, input: TranslationWrite) {
  const database = dependencies.database;
  const id = identity(input.key, input.locale);
  if (input.expectedRevision != null) assertExpectedRevision(input.expectedRevision);
  if (templateSourceKeys.has(id.key)) {
    const source = await readTranslationSource(database, id.key);
    if (!source || (input.sourceVersion != null && source.version !== input.sourceVersion)) throw new TranslationConflictError("Translation source changed");
    validateTemplateCopy(source.source, input.value);
  }
  const raw = encodeValue(input.value);
  const provenance = id.key.startsWith(adminSceneGroup + ".") && input.origin === "translated"
    ? await adminSceneProvenance(database, id.key, input)
    : await translationProvenance(database, id.key, input);
  const db = orm(database);
  const current = await db
    .table("translation_records")
    .select("revision", "created_at")
    .whereBinary("key", id.key)
    .whereBinary("locale", id.locale)
    .first<TranslationHead>();
  const now = new Date().toISOString();
  if (current && input.expectedRevision === undefined) {
    const db = orm(database);
    const updated = await database.batch([
      db
        .table("translation_records")
        .whereBinary("key", id.key)
        .whereBinary("locale", id.locale)
        .update({
          value_json: raw,
          source_checksum: provenance.sourceChecksum,
          source_version: provenance.sourceVersion,
          origin: provenance.origin,
          revision: increment("revision", 1),
          updated_at: now,
        })
        .statement(),
      translationEffectFromCurrentStatement(database, id.key, id.locale, now),
    ]);
    if (Number(updated[0]?.rowsWritten)) {
      const row = await readTranslationRow(database, id);
      if (!row) throw new Error("Translation write did not return a record");
      const record = toRecord(row);
      await publishManualTranslation(dependencies, record);
      return record;
    }
  }
  if (input.expectedRevision === null && current) throw new TranslationConflictError("Translation already exists");
  if (input.expectedRevision != null) assertRevision(current, input.expectedRevision);
  const revision = current ? Number(current.revision) + 1 : 1;
  if (!Number.isSafeInteger(revision) || revision >= Number.MAX_SAFE_INTEGER) {
    throw new TranslationValidationError("Invalid translation revision");
  }
  const createdAt = current?.created_at ?? now;
  let results;
  try {
    const db = orm(database);
    results = await database.batch([
      ...(current
        ? [
            db
              .table("translation_records")
              .whereBinary("key", id.key)
              .whereBinary("locale", id.locale)
              .where("revision", Number(current.revision))
              .delete()
              .statement(),
          ]
        : []),
      insertTranslation(database, id, raw, provenance, revision, createdAt, now, current ? "changes" : "none"),
      translationEffectFromCurrentStatement(database, id.key, id.locale, now),
      db
        .table("translation_records")
        .select("key", "locale", "revision")
        .whereBinary("key", id.key)
        .whereBinary("locale", id.locale)
        .statement(),
    ]);
  } catch (error) {
    if (isDatabaseConstraintError(error, "unique", "translation_records")) {
      throw new TranslationConflictError(
        current
          ? "Translation revision is stale"
          : "Translation already exists; expectedRevision is required",
      );
    }
    throw error;
  }
  const inserted = current ? results[1] : results[0];
  if (current && !Number(inserted?.rowsWritten)) {
    throw new TranslationConflictError("Translation revision is stale");
  }
  const row = (results.at(-1)?.results as ReadonlyArray<{ key?: string }> | undefined)?.[0];
  if (!row?.key) throw new Error("Translation write did not return a record");
  const record: TranslationRecord = {
    key: id.key,
    locale: id.locale,
    value: JSON.parse(raw) as JsonValue,
    revision,
    sourceChecksum: provenance.sourceChecksum,
    sourceVersion: provenance.sourceVersion,
    origin: provenance.origin,
    createdAt,
    updatedAt: now,
  };
  await publishManualTranslation(dependencies, record);
  return record;
}

async function publishManualTranslation(dependencies: TranslationDependencies, record: TranslationRecord) {
  await publishTranslationRecord(dependencies, record);
  if (record.origin === "copied" && record.key.startsWith(adminSceneGroup + ".")) {
    const source = await readTranslationSource(dependencies.database, record.key);
    if (source?.groupKey === adminSceneGroup && source.version === record.sourceVersion) {
      await requestTranslationWork(dependencies, source, record.locale);
    }
  }
  const drain = () => drainTranslationEffects(dependencies.database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
  const waitUntil = readWorkersRequestWaitUntil();
  if (waitUntil && dependencies.queue && record.key.startsWith("cms.") &&
    (await readCmsTranslationPublicationLocales(dependencies.database, [record.locale])).has(record.locale)) {
    waitUntil(drain().catch(error => {
      log.warn({ module: "translation", feature: "effects", message: "Translation effects remain pending", error });
    }));
    return;
  }
  await drain();
}

async function publishTranslationRecord(dependencies: TranslationDependencies, record: TranslationRecord) {
  const { cache, database } = dependencies;
  try {
    await repairTranslationRecordCache(database, cache, record);
  } catch (error) {
    if (!dependencies.queue) throw error;
    log.warn({ module: "translation", feature: "cache", message: "Translation record cache publication pending", error });
  }
}

function encodeCachedRecord(record: TranslationRecord) {
  const encoded = encodeTranslationCache(record.revision, record);
  return new TextEncoder().encode(encoded).byteLength > translationCacheByteLimit
    ? JSON.stringify({ revision: record.revision, record: null, bypass: true } satisfies TranslationCacheEntry)
    : encoded;
}

export function drainTranslationEffects(database: Database, queue: TranslationJobEnqueuer | undefined, limit: number, cache: Cache) {
  return dispatchTranslationEffects(database, queue, limit, cache, row => repairTranslationRecordCache(database, cache, row));
}

async function repairTranslationRecordCache(database: Database, cache: Cache, row: TranslationEffectRow, snapshot?: TranslationRecord) {
  if (!snapshot) forgetHotTranslation(cache, row.key, row.locale);
  const cacheKey = await translationCacheKey(row.key, row.locale);
  const corrected = await enqueueCacheKey(cache, cacheKey, async () => {
    const readBody = async () => {
      const latest = await readTranslationRow(database, row);
      return latest ? encodeCachedRecord(toRecord(latest)) : encodeTranslationCache(row.revision + 1, null);
    };
    let body = snapshot ? encodeCachedRecord(snapshot) : await readBody();
    let superseded = false;
    for (;;) {
      const existing = await cache.get(cacheKey);
      if (existing === body) return superseded;
      if (snapshot && !superseded && cacheContainsTranslationRevision(existing, snapshot)) return false;
      await cache.put(cacheKey, body, { expirationTtl: translationSettings().recordCacheTtl });
      const current = await readBody();
      if (current === body) return superseded;
      body = current;
      superseded = true;
    }
  });
  if (corrected) {
    if (snapshot) forgetHotTranslation(cache, row.key, row.locale);
    await notifyTranslationRecordsChanged(database, cache, [row]);
  }
}

async function publishTranslationRemovals(dependencies: TranslationDependencies, rows: readonly TranslationEffectRow[]) {
  await Promise.all(rows.map(row => tombstoneRemoved(dependencies.cache, row)));
  const byLocale = new Map<string, string[]>();
  for (const row of rows) {
    const keys = byLocale.get(row.locale);
    if (keys) keys.push(row.key);
    else byLocale.set(row.locale, [row.key]);
  }
  for (const [locale, keys] of byLocale) {
    for (const row of await readTranslationRows(dependencies.database, locale, keys)) {
      const cacheKey = await translationCacheKey(row.key, locale);
      forgetHotTranslation(dependencies.cache, row.key, locale);
      await enqueueCacheKey(dependencies.cache, cacheKey, async () => {
        const cached = readTranslationCache(await dependencies.cache.get(cacheKey));
        if (cached?.record === null && !cached.bypass) await dependencies.cache.delete(cacheKey);
      });
    }
  }
}

async function tombstoneRemoved(
  cache: Cache,
  row: Readonly<{ key: string; locale: string; revision: number }>,
) {
  forgetHotTranslation(cache, row.key, row.locale);
  const revision = Number(row.revision);
  const cacheKey = await translationCacheKey(row.key, row.locale);
  await enqueueCacheKey(cache, cacheKey, async () => {
    if (!Number.isSafeInteger(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER) {
      await cache.delete(cacheKey);
      return;
    }
    await cache.put(cacheKey, encodeTranslationCache(revision + 1, null), { expirationTtl: translationSettings().recordCacheTtl });
  });
}

async function rememberTranslation(
  cache: Cache,
  key: string,
  record: TranslationRecord,
) {
  await enqueueCacheKey(cache, key, async () => {
    const raw = await cache.get(key);
    if (cacheContainsTranslationRevision(raw, record)) return;
    const body = encodeCachedRecord(record);
    if (body !== raw) {
      await cache.put(key, body, { expirationTtl: translationSettings().recordCacheTtl });
    }
  });
}

function cacheContainsTranslationRevision(raw: string | null, record: TranslationRecord) {
  const current = readTranslationCache(raw);
  return current && cacheEntryMatches(current, record) &&
    (current.revision > record.revision || (current.revision === record.revision && !current.bypass));
}

function cacheEntryMatches(entry: TranslationCacheEntry, id: TranslationIdentity) {
  if (entry.record === null) return true;
  return entry.record.key === id.key && entry.record.locale === id.locale;
}

function encodeTranslationCache(revision: number, record: TranslationRecord | null) {
  return JSON.stringify({ revision, record } satisfies TranslationCacheEntry);
}

function readTranslationCache(value: string | null): TranslationCacheEntry | undefined {
  const parsed = readCachedJson<TranslationCacheEntry>(value);
  if (!parsed || !Number.isSafeInteger(parsed.revision) || parsed.revision < 1) return undefined;
  if (parsed.record === null) return parsed;
  if (!isCachedRecord(parsed.record, parsed.revision)) return undefined;
  return { ...parsed, record: normalizeCachedRecord(parsed.record) };
}

function normalizeCachedRecord(record: TranslationRecord): TranslationRecord {
  return {
    ...record,
    sourceChecksum: typeof record.sourceChecksum === "string" ? record.sourceChecksum : null,
    sourceVersion: normalizeCachedSourceVersion(record.sourceVersion),
    origin: storedOrigin(record.origin),
  };
}

function isCachedRecord(value: unknown, revision: number): value is TranslationRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as TranslationRecord;
  return (
    record.revision === revision &&
    typeof record.key === "string" &&
    typeof record.locale === "string" &&
    typeof record.createdAt === "string" &&
    typeof record.updatedAt === "string" &&
    "value" in record &&
    (record.sourceChecksum === undefined || record.sourceChecksum === null || typeof record.sourceChecksum === "string") &&
    (record.sourceVersion === undefined || record.sourceVersion === null || Number.isSafeInteger(record.sourceVersion)) &&
    (record.origin === undefined || record.origin === null || record.origin === "translated" || record.origin === "copied")
  );
}

function readCachedJson<T>(value: string | null): T | undefined {
  if (value === null) return undefined;
  try {
    const parsed = JSON.parse(value) as T;
    return parsed ?? undefined;
  } catch {
    return undefined;
  }
}

async function translationCacheKey(key: string, locale: string) {
  const readable = `translation:record:${locale}:${key}`;
  if (utf8Bytes(readable) <= 512) return readable;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${locale}\0${key}`));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `translation:digest:${locale}:${hex}`;
}

async function readTranslationRow(database: Database, id: TranslationIdentity) {
  const db = orm(database);
  return db
    .table("translation_records")
    .select(
      "key",
      "locale",
      "value_json",
      "revision",
      "source_checksum",
      "source_version",
      "origin",
      "created_at",
      "updated_at",
    )
    .whereBinary("key", id.key)
    .whereBinary("locale", id.locale)
    .first<TranslationRow>();
}

async function readListedTranslation(
  dependencies: TranslationDependencies,
  reads: Map<string, Promise<TranslationRecord | undefined>>,
  row: TranslationRow,
): Promise<TranslationRecord> {
  const cacheKey = await translationCacheKey(row.key, row.locale);
  const record = await singleflight(reads, cacheKey, () =>
    readListedTranslationRecord(dependencies, row, cacheKey),
  );
  return record ?? readListedTranslationRecord(dependencies, row, cacheKey);
}

async function readListedTranslationRecord(
  dependencies: TranslationDependencies,
  row: TranslationRow,
  cacheKey: string,
) {
  const raw = await dependencies.cache.get(cacheKey);
  const cached = readTranslationCache(raw);
  const revision = Number(row.revision);
  if (
    !cached?.bypass &&
    cached?.record &&
    cacheEntryMatches(cached, row) &&
    Number.isSafeInteger(revision) &&
    cached.revision >= revision
  ) {
    return cached.record;
  }
  const record = toRecord(row);
  await rememberTranslation(dependencies.cache, cacheKey, record);
  return record;
}

function insertTranslation(
  database: Database,
  id: TranslationIdentity,
  raw: string,
  provenance: TranslationProvenance,
  revision: number,
  createdAt: string,
  updatedAt: string,
  guard: "changes" | "none",
) {
  const columns = ["key", "locale", "value_json", "revision", "source_checksum", "source_version", "origin", "created_at", "updated_at"];
  if (guard === "changes") {
    const db = orm(database);
    return db
      .table("translation_records")
      .insertUsing(
        columns,
        "select ?, ?, ?, ?, ?, ?, ?, ?, ? from (select 1) as translation_guard where changes() > 0",
      )
      .statement(
        id.key,
        id.locale,
        raw,
        revision,
        provenance.sourceChecksum,
        provenance.sourceVersion,
        provenance.origin,
        createdAt,
        updatedAt,
      );
  }
  const db = orm(database);
  return db
    .table("translation_records")
    .insertValues(columns, "(?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .statement(
      id.key,
      id.locale,
      raw,
      revision,
      provenance.sourceChecksum,
      provenance.sourceVersion,
      provenance.origin,
      createdAt,
      updatedAt,
    );
}

type TranslationProvenance = Readonly<{
  sourceChecksum: string | null;
  sourceVersion: number | null;
  origin: TranslationOrigin | null;
}>;

async function translationProvenance(
  database: Database,
  key: string,
  input: TranslationWrite,
): Promise<TranslationProvenance> {
  const origin = normalizeOrigin(input.origin);
  const sourceChecksum = input.sourceChecksum === undefined ? undefined : normalizeSourceChecksum(input.sourceChecksum);
  const sourceVersion = input.sourceVersion === undefined ? undefined : normalizeSourceVersion(input.sourceVersion);
  if (origin !== "translated" || (sourceChecksum !== undefined && sourceVersion !== undefined)) {
    return {
      sourceChecksum: sourceChecksum ?? null,
      sourceVersion: sourceVersion ?? null,
      origin,
    };
  }
  const db = orm(database);
  const source = await db
    .table("translation_sources")
    .select("checksum", "version")
    .whereBinary("key", key)
    .first<{ checksum: string; version: number }>();
  return {
    sourceChecksum: sourceChecksum ?? source?.checksum ?? null,
    sourceVersion: sourceVersion === undefined ? readSourceVersion(source?.version) : sourceVersion,
    origin,
  };
}

async function adminSceneProvenance(database: Database, key: string, input: TranslationWrite): Promise<TranslationProvenance> {
  const source = await readTranslationSource(database, key);
  const messages = source?.groupKey === adminSceneGroup ? sceneTexts(source.source) : undefined;
  if (!source || !messages) return translationProvenance(database, key, input);
  if ((input.sourceVersion != null && input.sourceVersion !== source.version) ||
      (input.sourceChecksum != null && input.sourceChecksum !== source.checksum)) {
    throw new TranslationConflictError("Translation source changed");
  }
  const translated = sceneTexts(input.value);
  if (!translated) throw new TranslationShapeError();
  for (const [id, text] of Object.entries(translated)) {
    if (!Object.hasOwn(messages, id)) throw new TranslationShapeError();
    alignTranslation(messages[id]!, text);
  }
  return {
    sourceVersion: source.version,
    sourceChecksum: source.checksum,
    origin: Object.keys(translated).length === Object.keys(messages).length ? "translated" : "copied",
  };
}

function normalizeOrigin(value: TranslationOrigin | undefined): TranslationOrigin | null {
  if (value === undefined) return null;
  if (value === "translated") return value;
  throw new TranslationValidationError("Invalid translation origin");
}

function storedOrigin(value: unknown): TranslationOrigin | null {
  if (value === "translated") return "translated";
  if (value === "copied") return "copied";
  return null;
}

function normalizeSourceChecksum(value: string | null) {
  if (value === null) return null;
  if (!/^[0-9a-f]{64}$/.test(value)) throw new TranslationValidationError("Invalid translation checksum");
  return value;
}

function normalizeSourceVersion(value: number | null) {
  if (value === null) return null;
  return assertSourceVersion(value);
}

function assertSourceVersion(value: unknown) {
  const version = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(version) || version < 1 || version >= Number.MAX_SAFE_INTEGER) {
    throw new TranslationValidationError("Invalid translation source version");
  }
  return version;
}

function readSourceVersion(value: unknown) {
  if (value == null || value === "") return null;
  const version = Number(value);
  return Number.isSafeInteger(version) && version >= 1 && version < Number.MAX_SAFE_INTEGER ? version : null;
}

function normalizeCachedSourceVersion(value: unknown) {
  if (value == null) return null;
  return readSourceVersion(value);
}

function assertExpectedRevision(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value >= Number.MAX_SAFE_INTEGER) {
    throw new TranslationValidationError("Invalid translation revision");
  }
  return value;
}

function assertRevision(current: TranslationHead | null, expectedRevision: number) {
  if (!current || Number(current.revision) !== expectedRevision) {
    throw new TranslationConflictError("Translation revision is stale");
  }
}

function toRecord(row: TranslationRow): TranslationRecord {
  const revision = Number(row.revision);
  if (!Number.isSafeInteger(revision) || revision < 1 || typeof row.value_json !== "string") {
    throw new Error("Translation record is invalid");
  }
  let value: JsonValue;
  try {
    value = JSON.parse(row.value_json) as JsonValue;
  } catch {
    throw new Error("Translation record is invalid");
  }
  return {
    key: row.key,
    locale: row.locale,
    value,
    revision,
    sourceChecksum: typeof row.source_checksum === "string" ? row.source_checksum : null,
    sourceVersion: readSourceVersion(row.source_version),
    origin: storedOrigin(row.origin),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function identity(key: string, locale: string): TranslationIdentity {
  return {
    key: normalizeKey(key),
    locale: normalizeTranslationLocale(locale),
  };
}

function normalizeKey(value: string) {
  if (typeof value !== "string") throw new TranslationValidationError("Invalid translation key");
  const result = value.trim();
  if (!result || result.length > maxKeyLength || /[\0\r\n]/.test(result)) {
    throw new TranslationValidationError("Invalid translation key");
  }
  return result;
}

function normalizeKeyPrefix(value: string) {
  if (typeof value !== "string") throw new TranslationValidationError("Invalid translation key prefix");
  const result = value.trim();
  if (!/^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*\.?$/.test(result) || result.length > maxKeyLength) {
    throw new TranslationValidationError("Invalid translation key prefix");
  }
  return result;
}

function normalizeKeySuffix(value: string) {
  if (typeof value !== "string") throw new TranslationValidationError("Invalid translation key suffix");
  const result = value.trim();
  if (!/^\.[a-z0-9][a-z0-9-]*$/.test(result) || result.length > 65) {
    throw new TranslationValidationError("Invalid translation key suffix");
  }
  return result;
}

function keyRange(prefix: string) {
  const points = [...prefix];
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const code = points[index]!.codePointAt(0)!;
    if (code < 0x10ffff) {
      points[index] = String.fromCodePoint(code + 1);
      return [prefix, points.slice(0, index + 1).join("")] as const;
    }
  }
  throw new TranslationValidationError("Invalid translation key prefix");
}

function utf8Bytes(value: string) {
  return new TextEncoder().encode(value).byteLength;
}

function encodeValue(value: JsonValue) {
  let raw: string;
  try {
    raw = JSON.stringify(value);
  } catch {
    throw new TranslationValidationError("Invalid translation value");
  }
  if (typeof raw !== "string") throw new TranslationValidationError("Invalid translation value");
  return raw;
}

function positiveInteger(value: number, name: string) {
  if (!Number.isInteger(value) || value < 1) {
    throw new TranslationValidationError(`${name} must be a positive integer`);
  }
  return value;
}

const maxTargetLocales = 32;

type TranslationSourceRow = Readonly<{
  key: string;
  group_key: string;
  source_locale: string;
  source_json: string;
  checksum: string;
  version: number;
  updated_at: string;
  context?: string | null;
}>;

async function readCachedCurrentTranslations(
  dependencies: TranslationDependencies,
  keys: readonly string[],
  locale: string,
) {
  const ids = keys.map((key) => identity(key, locale));
  const unique = [...new Map(ids.map((id) => [id.key, id])).values()];
  if (unique.length === 0) return [];
  const recordKeys = await Promise.all(unique.map(id => translationCacheKey(id.key, id.locale)));
  const prefetchHeads = !dependencies.cache.readsKeysIndividually;
  const headKeys = prefetchHeads ? await Promise.all(unique.map(id => translationSourceCacheKey(id.key))) : [];
  const values = await dependencies.cache.getMany([...recordKeys, ...headKeys]);
  const candidates: { record: TranslationRecord; index: number }[] = [];
  unique.forEach((id, index) => {
    const cached = readTranslationCache(values[index] ?? null);
    if (cached?.record && !cached.bypass && cacheEntryMatches(cached, id)) candidates.push({ record: cached.record, index });
  });
  if (!candidates.length) return ids.map(() => undefined);
  const heads = prefetchHeads
    ? candidates.map(({ index }) => values[unique.length + index])
    : await dependencies.cache.getMany(await Promise.all(candidates.map(({ record }) => translationSourceCacheKey(record.key))));
  const aligned = new Map<string, TranslationRecord>();
  candidates.forEach(({ record }, index) => {
    const head = readSourceHead(heads[index] ?? null);
    if (head && record.sourceVersion === head.version && record.sourceChecksum === head.checksum) {
      aligned.set(record.key, record);
    }
  });
  return ids.map((id) => aligned.get(id.key));
}

const translationSourceHeadColumns = "s.key,s.group_key,s.source_locale,s.checksum,s.version,s.updated_at as source_updated_at,s.context";
const translationSourceColumns = `${translationSourceHeadColumns},s.source_json`;
const recordColumns = ["value_json", "revision", "source_checksum", "source_version", "origin", "created_at", "updated_at"];
const liveTranslationColumns = `r.locale,${recordColumns.map(column => `r.${column}`).join(",")}`;
const translationSourceRecordColumns = `${translationSourceColumns},${liveTranslationColumns}`;
const releasedTranslationColumns = `case when published.value_json is not null then published.locale else r.locale end as locale,
  ${recordColumns.map(column => `coalesce(published.${column},r.${column}) as ${column}`).join(",")}`;

async function readTranslationsForRender(database: Database, keys: readonly string[], locale: string, options?: TranslationRenderOptions) {
  const normalized = keys.map(normalizeKey);
  const unique = [...new Set(normalized)];
  const omitValues = new Set(options?.omitSourceValuesFor?.map(normalizeKey));
  const sourceChecksums = new Map(Array.from(options?.sourceChecksums ?? [], ([key, checksum]) => [normalizeKey(key), checksum] as const));
  const language = normalizeTranslationLocale(locale);
  const generation = readQueryMemo()?.translationGenerations?.get(language);
  const released = isTranslationRelease(generation);
  const found = new Map<string, TranslationRenderRow>();
  type Row = Omit<TranslationSourceRow, "key"> & Partial<Omit<TranslationRow, "key">> & {
    key: string | null;
    source_updated_at: string;
    requested_key: string;
    render_intent_state: NonNullable<TranslationRenderRow["intent"]>["state"] | null;
    render_intent_checksum: string | null;
  };
  for (let offset = 0; offset < unique.length; offset += 99) {
    const chunk = unique.slice(offset, offset + 99);
    const omitted = chunk.filter(key => omitValues.has(key));
    const checksums = chunk.flatMap(key => {
      const checksum = sourceChecksums.get(key);
      return checksum ? [key + ":" + checksum] : [];
    });
    const omitConditions = [];
    const projectionArguments = [];
    if (omitted.length) {
      omitConditions.push("requested.requested_key collate binary in (select value from json_each(?))");
      projectionArguments.push(JSON.stringify(omitted));
    }
    if (checksums.length) {
      omitConditions.push("(s.key || ':' || s.checksum) collate binary in (select value from json_each(?))");
      projectionArguments.push(JSON.stringify(checksums));
    }
    const sourceColumns = omitConditions.length
      ? `${translationSourceHeadColumns},case when ${omitConditions.join(" or ")} then 'null' else s.source_json end as source_json`
      : translationSourceColumns;
    const columns = released
      ? `${releasedTranslationColumns},case when published.sequence is not null and published.value_json is null then 'empty' else intent.state end as render_intent_state`
      : `${liveTranslationColumns},intent.state as render_intent_state`;
    const source = orm(database).table(fromExpression("(select value as requested_key from json_each(?)) requested"))
      .selectRaw(`requested.requested_key,${sourceColumns},${columns},intent.source_checksum as render_intent_checksum`)
      .joinRaw("left join translation_sources s on s.key=requested.requested_key collate binary");
    const records = released
      ? source.joinRaw("left join translation_releases selected on selected.locale=? and selected.generation=?")
          .joinRaw(`left join translation_release_records published on published.locale=selected.locale and published.key=s.key
            and published.sequence=(select max(history.sequence) from translation_release_records history
              where history.locale=selected.locale and history.key=s.key and history.sequence<=selected.sequence)`)
          .joinRaw("left join translation_records r on r.key=s.key and r.locale=? collate binary and (s.key<'cms.' collate binary or s.key>='cms/' collate binary)")
      : source.joinRaw("left join translation_records r on r.key=s.key and r.locale=? collate binary");
    const { results } = await records.joinRaw("left join translation_source_intents intent on intent.key=requested.requested_key collate binary")
      .statement(...projectionArguments, JSON.stringify(chunk), ...(released ? [language, generation, language] : [language]))
      .all<Row>();
    for (const row of results) {
      const intent = row.render_intent_state
        ? { state: row.render_intent_state, sourceChecksum: row.render_intent_checksum } : undefined;
      const translation = row.key !== null && row.locale != null
        ? {
            source: toSourceRecord({ ...row, key: row.key, updated_at: row.source_updated_at }),
            record: toRecord(row as TranslationRow),
          }
        : undefined;
      if (intent || translation) found.set(row.requested_key, { intent, translation });
    }
  }
  return normalized.map(key => found.get(key));
}

async function readTranslationsWithSource(dependencies: TranslationDependencies, keys: readonly string[], locale: string, requireRecord: boolean, repairCache: boolean) {
  const database = dependencies.database;
  const normalized = keys.map(normalizeKey);
  const unique = [...new Set(normalized)];
  const language = normalizeTranslationLocale(locale);
  const found = new Map<string, { source: TranslationSourceRecord; record?: TranslationRecord }>();
  for (let offset = 0; offset < unique.length; offset += 99) {
    const chunk = unique.slice(offset, offset + 99);
    const db = orm(database);
    const rows = await db
      .table(
        fromExpression(
          `translation_sources s ${requireRecord ? "join" : "left join"} translation_records r on r.key=s.key and r.locale=? collate binary`,
        ),
      )
      .selectRaw(translationSourceRecordColumns)
      .whereRaw(`s.key in (${chunk.map(() => "?").join(",")})`)
      .statement(language, ...chunk)
      .all<TranslationSourceRow & Partial<TranslationRow> & { source_updated_at: string }>();
    for (const row of rows.results) {
      const source = toSourceRecord({ ...row, updated_at: row.source_updated_at });
      const record = row.locale == null ? undefined : toRecord(row as TranslationRow);
      found.set(source.key, { source, ...(record ? { record } : {}) });
    }
  }
  if (repairCache) await Promise.allSettled([...found.values()].map(async (item) => {
    await rememberSourceHead(dependencies.cache, item.source.key, { version: item.source.version, checksum: item.source.checksum });
    const { record, source } = item;
    if (!record || record.sourceVersion !== source.version || record.sourceChecksum !== source.checksum) return;
    await repairTranslationRecordCache(database, dependencies.cache, record, record);
  }));
  return normalized.map((key) => found.get(key));
}

export { translationRecordMatchesSource } from "./source-cache.ts";

export async function readTranslationSource(
  database: Database,
  key: string,
): Promise<TranslationSourceRecord | undefined> {
  const db = orm(database);
  const row = await db
    .table("translation_sources")
    .select("key", "group_key", "source_locale", "source_json", "checksum", "version", "updated_at", "context")
    .whereBinary("key", normalizeKey(key))
    .first<TranslationSourceRow>();
  return row ? toSourceRecord(row) : undefined;
}

export async function listTranslationSources(
  database: Database,
  input: Readonly<{ groupKey: string; afterKey?: string; limit: number }>,
): Promise<readonly TranslationSourceRecord[]> {
  const limit = positiveInteger(input.limit, "limit");
  if (limit > 10) throw new TranslationValidationError("limit must be between 1 and 10");
  const afterKey = input.afterKey ? normalizeKey(input.afterKey) : "";
  const db = orm(database);
  const listed = await db
    .table("translation_sources")
    .project(
      expr.col("key"),
      expr.col("group_key"),
      expr.col("source_locale"),
      expr.col("source_json"),
      expr.col("checksum"),
      expr.col("version"),
      expr.col("updated_at"),
      expr.col("context"),
    )
    .where(
      expr.all(
        expr.eq(expr.col("group_key"), expr.binaryText(normalizeGroupKey(input.groupKey))),
        expr.gt(expr.col("key"), expr.binaryText(afterKey)),
      ),
    )
    .orderByExpression(expr.binaryText(expr.col("key")))
    .limit(limit)
    .getResult<TranslationSourceRow>();
  if (!Array.isArray(listed.results)) throw new Error("Translation source page did not return items");
  return listed.results.filter((row) => row.key != null).map(toSourceRecord);
}

async function submitTranslation(
  dependencies: TranslationDependencies,
  groupKeyInput: string,
  keyInput: string,
  value: JsonValue,
  copies: readonly TranslationCopy[] = [],
  onlyIfMissing = false,
  guard?: DatabaseStatement,
  context?: string,
  targetLocale?: string,
  enqueue = true,
) {
  const locale = targetLocale === undefined ? undefined : normalizeTranslationLocale(targetLocale);
  const database = dependencies.database;
  const key = normalizeKey(keyInput);
  const groupKey = normalizeGroupKey(groupKeyInput);
  const db = orm(database);
  const group = await db
    .table("translation_groups")
    .select("source_locale")
    .whereBinary("group_key", groupKey)
    .whereNotNull("source_locale")
    .first<{ source_locale: string }>();
  if (!group?.source_locale) throw new TranslationValidationError("Translation group is not declared");
  const sourceLocale = group.source_locale;
  const prepared = normalizeCopies(copies, sourceLocale).map(copy => {
    if (templateSourceKeys.has(key)) validateTemplateCopy(value, copy.value);
    return { locale: copy.locale, raw: encodeValue(copy.value) };
  });
  const raw = encodeValue(value);
  const checksum = await translationSourceChecksum(raw);
  const saved = await saveTranslationSource(database, key, groupKey, sourceLocale, raw, checksum, prepared, onlyIfMissing, guard, context);
  if (!saved) return;
  const { version, written } = saved;
  if (written.length) {
    for (const { locale } of written) {
      const row = await readTranslationRow(database, { key, locale });
      if (row) await publishTranslationRecord(dependencies, toRecord(row));
    }
    await drainTranslationEffects(database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
  }
  const source = await readTranslationSource(database, key);
  if (!source || source.groupKey !== groupKey || source.version !== version || source.checksum !== checksum) return { checksum };
  await rememberSourceHead(dependencies.cache, key, { version, checksum });
  if (!enqueue) return { checksum };
  if (locale !== undefined) {
    await requestTranslationWork(dependencies, source, locale);
    return { checksum };
  }
  const targets = await db
    .table("translation_group_locales")
    .select("locale")
    .whereBinary("group_key", groupKey)
    .whereNull("removed_at")
    .whereBinary("locale", "!=", sourceLocale)
    .getResult<{ locale: string }>();
  for (const row of targets.results) {
    if (row.locale) await requestTranslationWork(dependencies, source, row.locale);
  }
  return { checksum };
}

function normalizeCopies(copies: readonly TranslationCopy[], sourceLocale: string) {
  if (!Array.isArray(copies)) throw new TranslationValidationError("Invalid translation copies");
  const seen = new Set<string>();
  const normalized: TranslationCopy[] = [];
  for (const copy of copies) {
    if (!copy || typeof copy !== "object") throw new TranslationValidationError("Invalid translation copy");
    const locale = normalizeTranslationLocale(copy.locale);
    if (locale === sourceLocale || seen.has(locale)) continue;
    seen.add(locale);
    normalized.push({ locale, value: copy.value });
  }
  return normalized;
}

function validateTemplateCopy(source: JsonValue, value: JsonValue) {
  if (!sameTranslationShape(source, value)) throw new TranslationShapeError();
  alignTranslation(source, value);
}

type PreparedTranslationCopy = Readonly<{ locale: string; raw: string }>;

function alignedCopyStatements(
  database: Database,
  key: string,
  groupKey: string,
  copies: readonly PreparedTranslationCopy[],
  checksum: string,
  version: number,
  onlyIfMissing: boolean,
) {
  const now = new Date().toISOString();
  return copies.flatMap(({ locale, raw }) => [
    orm(database)
      .table("translation_records")
      .insertUsing(
        [
          "key",
          "locale",
          "value_json",
          "revision",
          "source_checksum",
          "source_version",
          "origin",
          "created_at",
          "updated_at",
        ],
        "select s.key, ?, ?, 1, s.checksum, s.version, 'translated', ?, ? from translation_sources s join translation_groups g on g.group_key = s.group_key collate binary and g.source_locale = s.source_locale collate binary left join translation_records r on r.key = s.key collate binary and r.locale = ? collate binary and r.origin = 'translated' and r.source_version = s.version and r.source_checksum = s.checksum and r.value_json = ? collate binary where s.key = ? and s.group_key = ? and s.version = ? and s.checksum = ? and r.key is null",
        locale,
        raw,
        now,
        now,
        locale,
        raw,
        key,
        groupKey,
        version,
        checksum,
      )
      .onConflictRaw(onlyIfMissing
        ? "(key, locale) do nothing"
        : "(key, locale) do update set value_json=excluded.value_json, revision=translation_records.revision+1, source_checksum=excluded.source_checksum, source_version=excluded.source_version, origin=excluded.origin, updated_at=excluded.updated_at",
      )
      .statement(),
    translationEffectFromCurrentStatement(database, key, locale, now),
  ]);
}

async function saveTranslationSource(
  database: Database,
  key: string,
  groupKey: string,
  sourceLocale: string,
  raw: string,
  checksum: string,
  copies: readonly PreparedTranslationCopy[],
  onlyIfMissing: boolean,
  guard?: DatabaseStatement,
  context?: string,
) {
  const readSnapshot = () => orm(database)
    .table("translation_sources")
    .select("checksum", "version", "group_key", "source_locale", "context")
    .whereBinary("key", key)
    .first<{ checksum: string; version: number; group_key: string; source_locale: string; context: string | null }>();
  for (;;) {
    const existing = await readSnapshot();
    if (existing && onlyIfMissing) return;
    const now = new Date().toISOString();
    const changed = existing && (existing.checksum !== checksum || existing.source_locale !== sourceLocale);
    const version = existing ? assertSourceVersion(existing.version) + (changed ? 1 : 0) : 1;
    if (version >= Number.MAX_SAFE_INTEGER) throw new TranslationValidationError("Invalid translation source version");

    let mutation: DatabaseStatement | undefined;
    if (!existing) {
      const db = orm(database);
      mutation = db
        .table("translation_sources")
        .insertUsing(
          ["key", "group_key", "source_locale", "source_json", "checksum", "version", "updated_at", "context"],
          `select ?, ?, ?, ?, ?, 1, ?, ? from translation_groups where group_key = ? and source_locale = ? ${guard ? "and changes() > 0" : ""} ${copies.length ? "" : "on conflict(key) do nothing"}`,
        )
        .statement(key, groupKey, sourceLocale, raw, checksum, now, context ?? null, groupKey, sourceLocale);
    } else if (guard || changed || existing.group_key !== groupKey || (groupKey === adminSceneGroup && existing.context !== (context ?? null))) {
      const db = orm(database);
      mutation = db
        .table("translation_sources")
        .where(
          expr.all(
            expr.eq(expr.col("key"), key),
            expr.eq(expr.col("checksum"), existing.checksum),
            expr.eq(expr.col("version"), existing.version),
            expr.eq(expr.col("group_key"), existing.group_key),
            ...(guard ? [new Expression(({ dialect }) => dialect === "mysql" ? "row_count() > 0" : "changes() > 0")] : []),
            db
              .table("translation_groups")
              .project(expr.number(1))
              .where(
                expr.all(
                  expr.eq(expr.col("group_key"), groupKey),
                  expr.eq(expr.col("source_locale"), sourceLocale),
                ),
              )
              .exists(),
          ),
        )
        .update({
          group_key: groupKey,
          source_locale: sourceLocale,
          source_json: raw,
          checksum: checksum,
          version: version,
          ...(changed || existing.group_key !== groupKey || existing.context !== (context ?? null) ? { updated_at: now } : {}),
          context: context ?? null,
        })
        .statement();
    }

    if (copies.length) {
      const statements = alignedCopyStatements(database, key, groupKey, copies, checksum, version, Boolean(guard));
      if (mutation) {
        const db = orm(database);
        statements.unshift(mutation, db.table().selectRaw("json_extract(case when changes() > 0 then 'null' else 'Translation source changed' end, '$') as valid").statement());
      }
      if (guard) statements.unshift(guard);
      let results;
      try {
        results = await database.batch(statements);
      } catch (error) {
        if (guard && !(await guard.run()).rowsWritten) return;
        if (mutation) {
          const current = await readSnapshot();
          if (existing?.version !== current?.version || existing?.group_key !== current?.group_key ||
              existing?.checksum !== current?.checksum) return;
          const db = orm(database);
          const group = await db
            .table("translation_groups")
            .select("source_locale")
            .where("group_key", groupKey)
            .first<{ source_locale: string }>();
          if (group?.source_locale !== sourceLocale) return;
        }
        throw error;
      }
      const offset = (mutation ? 2 : 0) + (guard ? 1 : 0);
      const written = copies.filter((_, index) => Number(results[offset + index * 2]?.rowsWritten));
      return { version, written };
    }

    if (!mutation) return { version, written: [] };
    try {
      if (guard) {
        const [matched, result] = await database.batch([guard, mutation]);
        if (Number(result?.rowsWritten)) return { version, written: [] };
        if (!Number(matched?.rowsWritten) || onlyIfMissing) return;
      } else if (Number((await mutation.run()).rowsWritten)) return { version, written: [] };
    } catch (error) {
      if (existing || !isDatabaseConstraintError(error, "unique")) throw error;
    }
    const db = orm(database);
    const group = await db
      .table("translation_groups")
      .select("source_locale")
      .where("group_key", groupKey)
      .first<{ source_locale: string }>();
    if (group?.source_locale !== sourceLocale) return;
  }
}

async function clearTranslation(dependencies: TranslationDependencies, input: TranslationClear, guard?: DatabaseStatement) {
  const selected = [
    "key" in input && input.key !== undefined ? "key" : "",
    "prefix" in input && input.prefix !== undefined ? "prefix" : "",
    "groupKey" in input && input.groupKey !== undefined ? "groupKey" : "",
  ].filter((name) => name !== "");
  if (selected.length !== 1 || (guard && (selected[0] !== "key" || ("locale" in input && input.locale !== undefined)))) {
    throw new TranslationValidationError("Invalid translation clear");
  }
  if ("locale" in input && input.locale !== undefined && selected[0] !== "key") {
    throw new TranslationValidationError("Invalid translation clear");
  }
  if ("prefix" in input && input.prefix !== undefined) {
    await removeTranslationPrefix(dependencies, input.prefix);
    return;
  }
  if ("groupKey" in input && input.groupKey !== undefined) {
    await clearTranslationGroup(dependencies, normalizeGroupKey(input.groupKey), input.declarationRevision);
    return;
  }
  if (!("key" in input) || input.key === undefined) {
    throw new TranslationValidationError("Invalid translation clear");
  }
  if ("locale" in input && input.locale !== undefined) {
    await removeTranslationLocale(dependencies, input.key, input.locale);
    await drainTranslationEffects(dependencies.database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
    return;
  }
  await removeTranslationKey(dependencies, input.key, guard);
  await drainTranslationEffects(dependencies.database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
}

async function clearTranslationGroup(dependencies: TranslationDependencies, groupKey: string, revisionInput?: number) {
  const database = dependencies.database;
  const revision = revisionInput === undefined ? undefined : assertExpectedRevision(revisionInput);
  const now = new Date().toISOString();
  const token = crypto.randomUUID();
  const db = orm(database);
  const group = db.table("translation_groups").whereBinary("group_key", groupKey);
  const eligible = revision === undefined ? group : group.where(expr.any(
    expr.isNull(expr.col("declaration_revision")), expr.lte(expr.col("declaration_revision"), revision),
  ));
  const owned = group.where("clearing_token", token).project(expr.number(1)).exists();
  const [, , , , , pending] = await database.batch([
    db.table("translation_groups").insertValues(["group_key", "updated_at"], "(?, ?)", groupKey, now)
      .onConflictRaw("(group_key) do update set group_key = excluded.group_key").statement(),
    eligible.where(expr.any(
      expr.not(expr.isNull(expr.col("source_locale"))),
      expr.all(
        expr.isNull(expr.col("declaration_revision")),
        revision === undefined ? expr.isNull(expr.col("clearing_token")) : expr.number(1),
      ),
      expr.lt(expr.col("declaration_revision"), revision ?? null),
    )).update({
      source_locale: null,
      declaration_revision: revision ?? expr.col("declaration_revision"),
      updated_at: now,
      clearing_token: token,
    }).statement(),
    db.table("translation_group_locales").whereBinary("group_key", groupKey).where(owned).delete().statement(),
    db.table("translation_work").whereBinary("group_key", groupKey).where(owned).delete().statement(),
    db.table("translation_source_intents").whereBinary("group_key", groupKey).where(owned).delete().statement(),
    eligible.whereNotNull("clearing_token").select("clearing_token").statement(),
  ]);
  const clearing = pending?.results?.[0] as { clearing_token: string } | undefined;
  if (clearing) await finishTranslationGroupClear(dependencies, groupKey, clearing.clearing_token);
}

async function finishTranslationGroupClear(dependencies: TranslationDependencies, groupKey: string, token: string) {
  const database = dependencies.database;
  let afterKey = "";
  for (;;) {
    const page = await listTranslationSources(database, { groupKey, afterKey, limit: 10 });
    for (const source of page) await removeClearingGroupSource(dependencies, groupKey, token, source.key);
    const last = page.at(-1);
    if (!last || page.length < 10) break;
    afterKey = last.key;
  }
  const group = orm(database).table("translation_groups").whereBinary("group_key", groupKey);
  const owned = group.where("clearing_token", token);
  const [retired, removed] = await database.batch([
    owned.whereNotNull("declaration_revision").update({ clearing_token: null }).statement(),
    owned.whereNull("declaration_revision").delete().statement(),
  ]);
  if (!retired?.rowsWritten && !removed?.rowsWritten && await group.whereNotNull("clearing_token").select("group_key").first()) {
    throw new TranslationConflictError("Translation group clear is in progress");
  }
  await drainTranslationEffects(database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
}

async function removeClearingGroupSource(dependencies: TranslationDependencies, groupKey: string, token: string, key: string) {
  const database = dependencies.database;
  const db = orm(database);
  const group = db.table("translation_groups").whereBinary("group_key", groupKey).where("clearing_token", token);
  const source = db.table("translation_sources").whereBinary("key", key).whereBinary("group_key", groupKey);
  const records = db.table("translation_records").whereBinary("key", key);
  const ownedSource = source.where(group.project(expr.number(1)).exists());
  const guard = ownedSource.project(expr.number(1)).exists();
  await forgetSourceHead(dependencies.cache, key);
  for (;;) {
    const listed = await records.select("key", "locale", "revision").orderBy("locale").limit(20).getResult<TranslationEffectRow>();
    const now = new Date().toISOString();
    const results = await database.batch([
      group.update({ clearing_token: expr.col("clearing_token") }).statement(),
      ...listed.results.flatMap(row => [
        records.whereBinary("locale", row.locale).where("revision", Number(row.revision)).where(guard).delete().statement(),
        translationEffectAfterDeleteStatement(database, row.key, row.locale, Number(row.revision), now),
      ]),
      ownedSource.where(expr.not(records.project(expr.number(1)).exists())).delete().statement(),
      ownedSource.select("key").statement(),
    ]);
    await publishTranslationRemovals(dependencies, listed.results.filter((_, index) => Number(results[1 + index * 2]?.rowsWritten)));
    if (!results.at(-1)?.results?.length) return;
  }
}

async function removeTranslationPrefix(dependencies: TranslationDependencies, prefixInput: string) {
  const database = dependencies.database;
  const [start, end] = keyRange(normalizeKeyPrefix(prefixInput));
  const db = orm(database);
  const listed = await db
    .table("translation_records")
    .select("key", "locale", "revision")
    .whereBinary("key", ">=", start)
    .whereBinary("key", "<", end)
    .getResult<{
      key: string;
      locale: string;
      revision: number;
    }>();
  if (!Array.isArray(listed.results)) throw new Error("Prefix delete did not return identities");
  const sourceKeys = await db
    .table("translation_sources")
    .select("key")
    .whereBinary("key", ">=", start)
    .whereBinary("key", "<", end)
    .getResult<{ key: string }>();
  await Promise.all(sourceKeys.results.map(row => forgetSourceHead(dependencies.cache, row.key)));
  await database.batch([
    db.table("translation_source_intents").whereBinary("key", ">=", start).whereBinary("key", "<", end).delete().statement(),
    db
      .table("translation_sources")
      .whereBinary("key", ">=", start)
      .whereBinary("key", "<", end)
      .delete()
      .statement(),
    db
      .table("translation_work")
      .whereBinary("key", ">=", start)
      .whereBinary("key", "<", end)
      .delete()
      .statement(),
  ]);
  const removed = listed.results.filter((row) => row.key != null && row.locale != null);
  const now = new Date().toISOString();
  const results = removed.length ? await database.batch(removed.flatMap((row) => [
    orm(database)
      .table("translation_records")
      .whereBinary("key", row.key)
      .whereBinary("locale", row.locale)
      .where("revision", Number(row.revision))
      .delete()
      .statement(),
    translationEffectAfterDeleteStatement(database, row.key, row.locale, Number(row.revision), now),
  ])) : [];
  const deleted = removed.filter((_, index) => Number(results[index * 2]?.rowsWritten));
  await repairRemovedTranslations(dependencies, start, end);
  await drainTranslationEffects(database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
  return deleted.length;
}

async function repairRemovedTranslations(dependencies: TranslationDependencies, key: string, prefixEnd?: string) {
  const { database, cache } = dependencies;
  let after = { key: "", locale: "" };
  const matching = prefixEnd === undefined ? "key collate binary=?" : "key collate binary>=? and key collate binary<?";
  const keys = prefixEnd === undefined ? [key] : [key, prefixEnd];
  for (;;) {
    const rows = await orm(database).table("translation_effects")
      .selectRaw("key,locale,revision")
      .whereRaw(`removed=1 and ${matching} and (key collate binary>? or (key collate binary=? and locale collate binary>?))`,
        ...keys, after.key, after.key, after.locale)
      .orderByRaw("key collate binary, locale collate binary")
      .limitRaw("50").statement().all<TranslationEffectRow>();
    await Promise.all(rows.results.map(row => repairTranslationRecordCache(database, cache, row)));
    const last = rows.results.at(-1);
    if (!last || rows.results.length < 50) return;
    after = last;
  }
}

async function removeTranslationKey(dependencies: TranslationDependencies, keyInput: string, guard?: DatabaseStatement) {
  const database = dependencies.database;
  const key = normalizeKey(keyInput);
  const db = orm(database);
  const records = db.table("translation_records").whereBinary("key", key);
  const listRecords = () => records.select("key", "locale", "revision").getResult<TranslationEffectRow>();
  if (guard) {
    let cleared = false;
    for (;;) {
      const listed = await listRecords();
      const now = new Date().toISOString();
      const results = await database.batch([
        guard,
        db.table("translation_sources").deleteFrom().whereRaw("key=? collate binary and changes()>0", key).statement(),
        guard,
        db.table("translation_work").deleteFrom().whereRaw("key=? collate binary and changes()>0", key).statement(),
        ...listed.results.flatMap(row => [
          guard,
          db.table("translation_records").deleteFrom()
            .whereRaw("key=? collate binary and locale=? collate binary and revision=? and changes()>0", key, row.locale, Number(row.revision))
            .statement(),
          translationEffectAfterDeleteStatement(database, key, row.locale, Number(row.revision), now),
        ]),
        records.select("key").limit(1).statement(),
      ]);
      if (!results[0]?.rowsWritten) break;
      cleared = true;
      if (!results.at(-1)?.results?.length) break;
    }
    if (!cleared) return;
    await forgetSourceHead(dependencies.cache, key);
    await repairRemovedTranslations(dependencies, key);
    return;
  }
  const listed = await listRecords();
  if (!Array.isArray(listed.results)) throw new Error("Translation key delete did not return identities");
  await database.batch([
    db.table("translation_source_intents").whereBinary("key", key).delete().statement(),
    db.table("translation_sources").whereBinary("key", key).delete().statement(),
    db.table("translation_work").whereBinary("key", key).delete().statement(),
  ]);
  await forgetSourceHead(dependencies.cache, key);
  const removed = listed.results.filter((row) => row.key != null && row.locale != null);
  const now = new Date().toISOString();
  if (removed.length) await database.batch(
    removed.flatMap((row) => [
      orm(database)
        .table("translation_records")
        .whereBinary("key", row.key)
        .whereBinary("locale", row.locale)
        .where("revision", Number(row.revision))
        .delete()
        .statement(),
      translationEffectAfterDeleteStatement(database, row.key, row.locale, Number(row.revision), now),
    ]),
  );
  await repairRemovedTranslations(dependencies, key);
}

async function removeTranslationLocale(dependencies: TranslationDependencies, keyInput: string, localeInput: string) {
  const database = dependencies.database;
  const id = identity(keyInput, localeInput);
  const db = orm(database);
  await db
    .table("translation_work")
    .whereBinary("key", id.key)
    .whereBinary("locale", id.locale)
    .delete()
    .run();
  const row = await db
    .table("translation_records")
    .select("key", "locale", "revision")
    .whereBinary("key", id.key)
    .whereBinary("locale", id.locale)
    .first<{ key: string; locale: string; revision: number }>();
  if (!row) return;
  const now = new Date().toISOString();
  const results = await database.batch([
    db
      .table("translation_records")
      .whereBinary("key", row.key)
      .whereBinary("locale", row.locale)
      .where("revision", Number(row.revision))
      .delete()
      .statement(),
    translationEffectAfterDeleteStatement(database, row.key, row.locale, Number(row.revision), now),
  ]);
  if (!Number(results[0]?.rowsWritten)) return;
  await publishTranslationRemovals(dependencies, [row]);
}

function toSourceRecord(row: TranslationSourceRow): TranslationSourceRecord {
  if (typeof row.source_json !== "string") throw new Error("Translation source is invalid");
  let source: JsonValue;
  try {
    source = JSON.parse(row.source_json) as JsonValue;
  } catch {
    throw new Error("Translation source is invalid");
  }
  return {
    key: row.key,
    groupKey: row.group_key,
    sourceLocale: row.source_locale,
    source,
    checksum: row.checksum,
    version: assertSourceVersion(row.version),
    updatedAt: row.updated_at,
    ...(row.context ? { context: row.context } : {}),
  };
}

const translationProgressStatus = [
  "case",
  "when gl.locale is null then null",
  `when r.origin = 'translated' and ${matchingTranslationSourceSql} then 'translated'`,
  `when r.origin = 'translated' and r.source_version is not null and not (${matchingTranslationSourceSql}) then 'expired'`,
  "when gl.locale is not null then 'untranslated'",
  "else null",
  "end",
].join(" ");

const translationProgressTargetsJoin = [
  "left join translation_group_locales gl",
  "on gl.group_key = s.group_key collate binary and gl.removed_at is null and g.source_locale is not null and gl.locale <> g.source_locale collate binary",
  `and ${sourceIntentAllowsTranslationSql}`,
  `and (s.group_key not in ${adminTranslationGroupsSql}`,
  "or exists (select 1 from translation_work w where w.key = s.key collate binary and w.group_key = s.group_key collate binary and w.locale = gl.locale collate binary)",
  "or exists (select 1 from translation_records existing where existing.key = s.key collate binary and existing.locale = gl.locale collate binary))",
].join(" ");

const progressTargets = [
  "classified as (",
  "select s.group_key as group_key, s.key as key, s.source_locale as source_locale,",
  "s.updated_at as updated_at, s.version as version,",
  `${translationProgressStatus} as status`,
  "from translation_sources s",
  "join translation_groups g on g.group_key = s.group_key collate binary",
  translationProgressTargetsJoin,
  "left join translation_records r",
  "on gl.locale is not null and r.key = s.key collate binary and r.locale = gl.locale collate binary",
  ")",
].join(" ");

async function replaceGroupLocales(
  dependencies: TranslationDependencies,
  input: TranslationSetGroupLocales,
): Promise<TranslationGroupLocaleChange> {
  const groupKey = normalizeGroupKey(input.groupKey);
  const sourceLocale = normalizeTranslationLocale(input.sourceLocale);
  const locales = normalizeLocaleList(input.locales).filter((locale) => locale !== sourceLocale);
  const revision = input.declarationRevision === undefined ? null : assertExpectedRevision(input.declarationRevision);
  const database = dependencies.database;
  const now = new Date().toISOString();
  const db = orm(database);
  const newerDeclaration = expr.all(
    expr.isNull(expr.col("clearing_token")),
    expr.any(expr.isNull(expr.col("declaration_revision")), expr.lt(expr.col("declaration_revision"), revision)),
  );
  const editable = db.table("translation_groups").project(expr.number(1))
    .whereBinary("group_key", groupKey)
    .where(newerDeclaration)
    .exists();
  const [, previousGroup, previousTargets, ...writes] = await database.batch([
    db.table("translation_groups")
      .insertValues(["group_key", "updated_at"], "(?, ?)", groupKey, now)
      .onConflictRaw("(group_key) do update set group_key = excluded.group_key")
      .statement(),
    db
      .table("translation_groups")
      .select("source_locale", "declaration_revision", "clearing_token")
      .where("group_key", groupKey)
      .statement(),
    db
      .table("translation_group_locales")
      .select("locale")
      .where("group_key", groupKey)
      .whereNull("removed_at")
      .statement(),
    ...locales.map((locale) => orm(database)
      .table("translation_group_locales")
      .insertUsing(
        ["group_key", "locale", "removed_at"],
        "select ?, ?, null where exists (select 1 from translation_groups where group_key = ? and clearing_token is null and (declaration_revision is null or declaration_revision < ?))",
        groupKey, locale, groupKey, revision,
      )
      .onConflictRaw("(group_key, locale) do update set removed_at = null")
      .statement()),
    db
      .table("translation_group_locales")
      .where(expr.all(
        expr.eq(expr.col("group_key"), groupKey),
        expr.isNull(expr.col("removed_at")),
        expr.not(expr.in(expr.col("locale"), locales)),
        editable,
      ))
      .update({ removed_at: now })
      .statement(),
    db
      .table("translation_work")
      .where(
        expr.all(
          expr.eq(expr.col("group_key"), expr.binaryText(groupKey)),
          editable,
          expr.any(
            expr.all(
              expr.eq(expr.col("state"), "queued"),
              expr.not(
                db
                  .table("translation_group_locales")
                  .as("gl")
                  .project(expr.number(1))
                  .where(
                    expr.all(
                      expr.eq(
                        expr.col("gl.group_key"),
                        expr.binaryText(expr.col("translation_work.group_key")),
                      ),
                      expr.eq(
                        expr.col("gl.locale"),
                        expr.binaryText(expr.col("translation_work.locale")),
                      ),
                      expr.isNull(expr.col("gl.removed_at")),
                    ),
                  )
                  .exists(),
              ),
            ),
            expr.all(
              expr.in(expr.col("state"), ["queued", "running"]),
              db
                .table("translation_sources")
                .as("s")
                .project(expr.number(1))
                .where(
                  expr.all(
                    expr.eq(expr.col("s.key"), expr.binaryText(expr.col("translation_work.key"))),
                    expr.ne(expr.col("s.source_locale"), expr.binaryText(sourceLocale)),
                  ),
                )
                .exists(),
            ),
          ),
        ),
      )
      .delete()
      .statement(),
    db.table("translation_groups")
      .whereBinary("group_key", groupKey)
      .where(newerDeclaration)
      .update({
        source_locale: sourceLocale,
        updated_at: now,
        declaration_revision: revision,
      })
      .statement(),
  ]);
  const previous = previousGroup?.results?.[0] as { source_locale: string | null; declaration_revision: number | null; clearing_token: string | null } | undefined;
  if (!writes.at(-1)?.rowsWritten) {
    if (previous?.clearing_token && (previous.declaration_revision === null || (revision !== null && revision > Number(previous.declaration_revision)))) {
      throw new TranslationConflictError("Translation group clear is in progress");
    }
    return { added: [], removed: [] };
  }
  const sourceChanged = previous?.source_locale !== sourceLocale;
  const targets = (previousTargets?.results ?? []) as readonly { locale: string }[];
  const active = new Set(targets.map(row => row.locale));
  const next = new Set(locales);
  const change = {
    added: locales.filter(locale => !active.has(locale)),
    removed: [...active].filter(locale => !next.has(locale)).sort(),
  };
  if (sourceChanged || change.added.length) await enqueueGroupSync(dependencies, groupKey);
  return change;
}

async function publishReconcile(dependencies: TranslationDependencies, purged: readonly TranslationEffectRow[]) {
  await publishTranslationRemovals(dependencies, purged);
  await drainTranslationEffects(dependencies.database, dependencies.queue, translationSettings().scanLimit, dependencies.cache);
}

export async function missingTranslationSources(database: Database, keys: readonly string[]) {
  const missing: string[] = [];
  for (let offset = 0; offset < keys.length; offset += 80) {
    const batch = keys.slice(offset, offset + 80);
    const db = orm(database);
    const rows = await db
      .table("translation_sources")
      .select("key")
      .whereIn("key", batch)
      .getResult<{ key: string }>();
    const found = new Set(rows.results.map(row => row.key));
    missing.push(...batch.filter(key => !found.has(key)));
  }
  return missing;
}

export async function runTranslationMaintenance(dependencies: TranslationDependencies) {
  const { database } = dependencies;
  const clearing = await orm(database)
    .table("translation_groups")
    .select("group_key", "clearing_token")
    .whereNotNull("clearing_token")
    .orderBy("updated_at")
    .limit(translationSettings().scanLimit)
    .getResult<{ group_key: string; clearing_token: string }>();
  const failures: unknown[] = [];
  for (const group of clearing.results) {
    try {
      await finishTranslationGroupClear(dependencies, group.group_key, group.clearing_token);
    } catch (error) {
      if (!(error instanceof TranslationConflictError)) failures.push(error);
    }
  }
  const activatedAt = await readActiveJobRevisionTime(database, translationTranslateKeyJob.key, translationTranslateKeyJob.revision ?? 1);
  if (activatedAt) {
    const creditErrorPrefix = "This request would exceed your available credits given your current in-flight requests";
    const db = orm(database);
    await db
      .table("translation_work")
      .deleteFrom()
      .whereRaw(
        "state='failed' and updated_at < ? and (last_error in (?, ?, ?) or lower(substr(last_error, 1, ?)) = lower(?))",
        activatedAt,
        "AI agent returned invalid JSON: translation.translate",
        "Translation result changed the JSON shape",
        translationLiteralError,
        creditErrorPrefix.length,
        creditErrorPrefix,
      )
      .run();
  }
  const result = await reconcileTranslationWork(dependencies);
  await publishReconcile(dependencies, result.purged);
  if (failures.length) throw new AggregateError(failures, "Translation group cleanup failed");
}

async function readTranslationProgress(dependencies: TranslationDependencies): Promise<TranslationProgress> {
  const db = orm(dependencies.database);
  const grouped = await db
    .table("classified")
    .selectRaw(
      "group_key, count(distinct key) as sources, sum(case when status is not null then 1 else 0 end) as targets, sum(case when status = 'translated' then 1 else 0 end) as translated, sum(case when status = 'expired' then 1 else 0 end) as expired, sum(case when status = 'untranslated' then 1 else 0 end) as untranslated",
    )
    .groupByRaw("group_key")
    .orderByRaw("group_key collate binary")
    .withRaw(progressTargets)
    .getResult<ProgressCountRow & Readonly<{ group_key: string }>>();
  if (!Array.isArray(grouped.results)) throw new Error("Translation progress did not return items");
  const groups = grouped.results.filter((row) => row.group_key != null).map((row) => ({
    groupKey: row.group_key,
    ...countsOf(row),
  }));
  const undeclared = await db
    .table("translation_sources")
    .as("s")
    .project({ expression: expr.aggregate("count"), as: "total" })
    .where(
      expr.not(
        db
          .table("translation_groups")
          .as("g")
          .project(expr.number(1))
          .where(expr.eq(expr.col("g.group_key"), expr.binaryText(expr.col("s.group_key"))))
          .exists(),
      ),
    )
    .first<{ total?: unknown }>();
  const failures = await db
    .table("translation_work")
    .as("w")
    .project(
      expr.col("w.locale"),
      { expression: expr.col("w.last_error"), as: "reason" },
      { expression: expr.aggregate("count"), as: "total" },
    )
    .join(
      "translation_sources",
      "s",
      expr.all(
        expr.eq(expr.col("s.key"), expr.col("w.key")),
        expr.eq(expr.col("s.group_key"), expr.col("w.group_key")),
        expr.eq(expr.col("s.version"), expr.col("w.source_version")),
      ),
    )
    .join(
      "translation_groups",
      "g",
      expr.all(
        expr.eq(expr.col("g.group_key"), expr.col("s.group_key")),
        expr.ne(expr.col("g.source_locale"), expr.col("w.locale")),
      ),
    )
    .join(
      "translation_group_locales",
      "gl",
      expr.all(
        expr.eq(expr.col("gl.group_key"), expr.col("g.group_key")),
        expr.eq(expr.col("gl.locale"), expr.col("w.locale")),
        expr.isNull(expr.col("gl.removed_at")),
      ),
    )
    .where(expr.all(expr.eq(expr.col("w.state"), "failed"), sourceIntentAllowsTranslationPredicate))
    .groupBy(expr.col("w.locale"), expr.col("w.last_error"))
    .orderByExpression(expr.aggregate("count"), "desc")
    .getResult<{ locale: string; reason: string | null; total: number }>();
  return {
    failures: failures.results.map(row => ({ ...row, total: Number(row.total) })),
    declared: groups.reduce(addCounts, emptyCounts()),
    undeclaredSources: readTotal(undeclared?.total),
    groups,
  };
}

async function listTranslationSourceProgress(
  dependencies: TranslationDependencies,
  input: TranslationSourceQuery,
): Promise<TranslationSourcePage> {
  const page = positiveInteger(input.page, "page");
  const pageSize = positiveInteger(input.pageSize, "pageSize");
  if (pageSize > maxPageSize) throw new TranslationValidationError(`pageSize must be between 1 and ${maxPageSize}`);
  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) throw new TranslationValidationError("page is too large");
  const groupKey = input.groupKey === undefined ? "" : normalizeGroupKey(input.groupKey);
  const status = input.status === undefined ? "" : normalizeProgressStatus(input.status);
  const where = [
    groupKey ? "group_key = ? collate binary" : "",
    status ? "sum(case when status = ? then 1 else 0 end) > 0" : "",
  ].filter(Boolean);
  const having = status ? ` having ${where.filter((item) => item.startsWith("sum")).join(" and ")}` : "";
  const groupWhere = groupKey ? ` where ${where.filter((item) => item.startsWith("group_key")).join(" and ")}` : "";
  const values = [...(groupKey ? [groupKey] : []), ...(status ? [status] : [])];
  const db = orm(dependencies.database);
  const listed = await db
    .table(
      fromExpression(
        `( select count(*) as total from ( select key from classified ${groupKey ? ` where ${where.filter((item) => item.startsWith("group_key")).join(" and ")}` : ""} group by key, group_key, source_locale, updated_at ${status ? ` having ${where.filter((item) => item.startsWith("sum")).join(" and ")}` : ""} ) as matched ) as counted`,
      ),
    )
    .selectRaw(
      "counted.total as total, progress.key as key, progress.group_key as group_key, progress.source_locale as source_locale, progress.updated_at as updated_at, progress.targets as targets, progress.translated as translated, progress.expired as expired, progress.untranslated as untranslated",
    )
    .joinRaw(
      `left join ( select key, group_key, source_locale, updated_at, sum(case when status is not null then 1 else 0 end) as targets, sum(case when status = 'translated' then 1 else 0 end) as translated, sum(case when status = 'expired' then 1 else 0 end) as expired, sum(case when status = 'untranslated' then 1 else 0 end) as untranslated from classified ${groupKey ? ` where ${where.filter((item) => item.startsWith("group_key")).join(" and ")}` : ""} group by key, group_key, source_locale, updated_at ${status ? ` having ${where.filter((item) => item.startsWith("sum")).join(" and ")}` : ""} order by key collate binary limit ? offset ? ) as progress on 1 = 1`,
    )
    .orderByRaw("progress.key collate binary")
    .withRaw(progressTargets)
    .statement(...values, ...values, pageSize, offset)
    .all<ProgressSourceRow & Readonly<{ total?: unknown }>>();
  if (!Array.isArray(listed.results)) throw new Error("Translation source progress did not return items");
  const total = readTotal(listed.results[0]?.total);
  return {
    items: listed.results.filter((row) => row.key != null).map(sourceProgressOf),
    total,
    page,
    pageSize,
    pageCount: total === 0 ? 0 : Math.ceil(total / pageSize),
  };
}

async function readTranslationSourceProgress(
  dependencies: TranslationDependencies,
  keyInput: string,
): Promise<TranslationSourceDetail | undefined> {
  const key = normalizeKey(keyInput);
  const db = orm(dependencies.database);
  const listed = await db
    .table("translation_sources")
    .as("s")
    .selectRaw(
      `s.group_key as group_key, s.source_locale as source_locale, s.updated_at as updated_at, s.source_json as source_json, s.version as version, s.context as context, gl.locale as locale, r.origin as origin, r.source_version as source_version, ${translationProgressStatus} as status`,
    )
    .joinRaw("join translation_groups g on g.group_key = s.group_key collate binary")
    .joinRaw(translationProgressTargetsJoin)
    .joinRaw(
      "left join translation_records r on gl.locale is not null and r.key = s.key collate binary and r.locale = gl.locale collate binary",
    )
    .whereRaw("s.key = ? collate binary")
    .orderByRaw("gl.locale collate binary")
    .statement(key)
    .all<
      Readonly<{
        group_key: string;
        source_locale: string;
        updated_at: string;
        source_json: string;
        version: number;
        context: string | null;
        locale: string | null;
        origin: string | null;
        source_version: number | null;
        status: string | null;
      }>
    >();
  if (!Array.isArray(listed.results) || listed.results.length === 0) return undefined;
  const first = listed.results[0];
  if (!first?.group_key || typeof first.source_json !== "string") return undefined;
  const version = assertSourceVersion(first.version);
  const work = await translationWorkProgress(dependencies.database, key, first.group_key, version);
  let source: JsonValue;
  try {
    source = JSON.parse(first.source_json) as JsonValue;
  } catch {
    throw new Error("Translation source is invalid");
  }
  const locales = listed.results.flatMap((row) => {
    if (!row.locale || !isProgressStatus(row.status)) return [];
    return [{
      locale: row.locale,
      status: row.status,
      origin: storedOrigin(row.origin),
      sourceVersion: readSourceVersion(row.source_version),
      translating: work.get(row.locale)?.state === "running" && Date.parse(work.get(row.locale)?.leaseUntil ?? "") > Date.now(),
      work: work.get(row.locale) ?? null,
    }];
  });
  const counts = { sources: 1, targets: locales.length, translated: 0, expired: 0, untranslated: 0 };
  for (const locale of locales) counts[locale.status] += 1;
  return {
    key,
    groupKey: first.group_key,
    sourceLocale: first.source_locale,
    updatedAt: first.updated_at,
    targets: counts.targets,
    translated: counts.translated,
    expired: counts.expired,
    untranslated: counts.untranslated,
    version,
    source,
    ...(first.context ? { context: first.context } : {}),
    locales,
  };
}

type ProgressCountRow = Readonly<{
  sources?: unknown;
  targets?: unknown;
  translated?: unknown;
  expired?: unknown;
  untranslated?: unknown;
}>;

type ProgressSourceRow = Readonly<{
  key: string;
  group_key: string;
  source_locale: string;
  updated_at: string;
  targets?: unknown;
  translated?: unknown;
  expired?: unknown;
  untranslated?: unknown;
}>;

function sourceProgressOf(row: ProgressSourceRow): TranslationSourceProgress {
  return {
    key: row.key,
    groupKey: row.group_key,
    sourceLocale: row.source_locale,
    updatedAt: row.updated_at,
    targets: readTotal(row.targets),
    translated: readTotal(row.translated),
    expired: readTotal(row.expired),
    untranslated: readTotal(row.untranslated),
  };
}

function countsOf(row: ProgressCountRow): TranslationProgressCounts {
  return {
    sources: readTotal(row.sources),
    targets: readTotal(row.targets),
    translated: readTotal(row.translated),
    expired: readTotal(row.expired),
    untranslated: readTotal(row.untranslated),
  };
}

function emptyCounts(): TranslationProgressCounts {
  return { sources: 0, targets: 0, translated: 0, expired: 0, untranslated: 0 };
}

function addCounts(total: TranslationProgressCounts, row: TranslationGroupProgress): TranslationProgressCounts {
  return {
    sources: total.sources + row.sources,
    targets: total.targets + row.targets,
    translated: total.translated + row.translated,
    expired: total.expired + row.expired,
    untranslated: total.untranslated + row.untranslated,
  };
}

async function translationWorkProgress(database: Database, key: string, groupKey: string, version: number) {
  const db = orm(database);
  const listed = await db
    .table("translation_work")
    .select("locale", "state", "attempt_count", "next_attempt_at", "lease_until", "last_error")
    .whereBinary("key", key)
    .whereBinary("group_key", groupKey)
    .where("source_version", version)
    .getResult<{
      locale: string;
      state: TranslationWorkProgress["state"];
      attempt_count: number;
      next_attempt_at: string;
      lease_until: string | null;
      last_error: string | null;
    }>();
  return new Map(listed.results.map((row) => [row.locale, {
    state: row.state,
    attemptCount: Number(row.attempt_count),
    nextAttemptAt: row.next_attempt_at,
    leaseUntil: row.lease_until,
    lastError: row.last_error,
  } satisfies TranslationWorkProgress]));
}

function normalizeProgressStatus(value: string): TranslationLocaleStatus {
  if (isProgressStatus(value)) return value;
  throw new TranslationValidationError("Invalid translation progress status");
}

function isProgressStatus(value: string | null): value is TranslationLocaleStatus {
  return translationLocaleStatuses.some((status) => status === value);
}

function normalizeLocaleList(locales: readonly string[]) {
  if (!Array.isArray(locales)) throw new TranslationValidationError("Invalid translation locales");
  const normalized = [...new Set(locales.map((locale) => normalizeTranslationLocale(locale)))];
  if (normalized.length > maxTargetLocales) {
    throw new TranslationValidationError(`locales must contain at most ${maxTargetLocales} values`);
  }
  return normalized;
}

function normalizeGroupKey(value: string) {
  if (typeof value !== "string" || value.length < 3 || value.length > 64 || /\s/.test(value)) {
    throw new TranslationValidationError("Invalid translation group");
  }
  const dot = value.indexOf(".");
  if (dot === -1) {
    if (!/^[a-z][a-z0-9-]*$/.test(value)) throw new TranslationValidationError("Invalid translation group");
    return value;
  }
  if (dot < 1 || dot === value.length - 1 || !/^[a-z][a-z0-9-]*$/.test(value.slice(0, dot))) {
    throw new TranslationValidationError("Invalid translation group");
  }
  return value;
}

function readTotal(value: unknown) {
  const total = typeof value === "bigint" || typeof value === "string" ? Number(value) : value;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
    throw new Error("Page query did not return a total");
  }
  return total;
}

export async function commitTranslatedWork(
  dependencies: TranslationDependencies,
  payload: TranslationWorkPayload,
  value: JsonValue,
  scene?: Readonly<{ complete: boolean; expectedRevision: number | null }>,
) {
  const database = dependencies.database;
  const db = orm(database);
  const origin = scene?.complete === false ? "copied" : "translated";
  const raw = encodeValue(value);
  const results = await writeTranslationWorkBatch(database, (now) => [
    db
      .table("translation_records")
      .insertUsing(
        [
          "key",
          "locale",
          "value_json",
          "revision",
          "source_checksum",
          "source_version",
          "origin",
          "created_at",
          "updated_at",
        ],
        `select s.key, ?, ?, 1, s.checksum, s.version, ?, ?, ? from translation_sources s join translation_work w on w.key = s.key collate binary and w.locale = ? collate binary where s.key = ? collate binary and s.group_key = ? collate binary and s.version = ? and w.attempt_id = ? and w.state = 'running' and w.source_version = s.version and w.lease_until > ? and s.source_locale <> ? collate binary and ${sourceIntentAllowsTranslationSql} and ${behindSourceSql}${scene ? " and coalesce((select r.revision from translation_records r where r.key = s.key collate binary and r.locale = ? collate binary), 0) = ?" : ""}`,
      )
      .onConflictRaw(
        "(key, locale) do update set value_json = excluded.value_json, source_checksum = excluded.source_checksum, source_version = excluded.source_version, origin = excluded.origin, revision = translation_records.revision + 1, updated_at = excluded.updated_at",
      )
      .statement(
        payload.locale,
        raw,
        origin,
        now,
        now,
        payload.locale,
        payload.key,
        payload.groupKey,
        payload.version,
        payload.attemptId,
        now,
        payload.locale,
        payload.locale,
        ...(scene ? [payload.locale, scene.expectedRevision ?? 0] : []),
      ),
    translationEffectFromRecordStatement(database, payload.key, payload.locale, payload.attemptId, now, origin),
    ...(scene?.complete === false ? [] : [finishCommittedTranslationWork(database, payload)]),
  ]);
  if (!Number(results[0]?.rowsWritten)) return undefined;
  const row = await readTranslationRow(database, { key: payload.key, locale: payload.locale });
  if (!row) throw new Error("Translated work did not return a record");
  const record = toRecord(row);
  await publishTranslationRecord(dependencies, record);
  return record;
}

export { registerTranslationDocumentProjector, type TranslationDocumentProjection } from "./parts.ts";
