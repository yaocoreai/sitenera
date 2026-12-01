import { orm } from "@platform/database/builder.ts";
import { retryMysqlDeadlock } from "@platform/database/error.ts";
import { expr, Expression } from "@platform/database/expression.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { forgetSourceHead, rememberSourceHead } from "./source-cache.ts";
import type { TranslationJobEnqueuer } from "./contracts.ts";
import { translationEffectAfterDeleteStatement, type TranslationEffectRow } from "./effect.ts";
import { adminSceneGroup, adminUiGroup, adminTranslationGroupsSql, legacyAdminUiGroup } from "./admin-scenes.ts";
import { translationSyncGroupJob } from "./jobs.ts";
import { translationTranslateKeyJob } from "./jobs.ts";
import { sourceIntentAllowsTranslationSql } from "./source-intents.ts";
import { translationSettings } from "./settings.ts";
import type { TranslationWorkState } from "./state.ts";

export type WorkDependencies = Readonly<{ database: Database; queue?: TranslationJobEnqueuer; cache?: Cache }>;
export type WorkSource = Readonly<{ key: string; groupKey: string; sourceLocale: string; version: number; checksum?: string }>;
export type TranslationWorkPayload = Readonly<{ groupKey: string; key: string; version: number; locale: string; attemptId: string }>;
export type { TranslationWorkState };
export type TranslationWorkProgress = Readonly<{
  state: TranslationWorkState;
  attemptCount: number;
  nextAttemptAt: string;
  leaseUntil: string | null;
  lastError: string | null;
}>;
export type TranslationRetryResult = Readonly<{ dispatched: number; failed: number; skipped: number }>;
export type TranslationReconcileResult = TranslationRetryResult & Readonly<{ purged: readonly TranslationEffectRow[] }>;

function activeTargetSql(locale: "?" | "translation_work.locale") {
  return [
    "exists (select 1 from translation_group_locales gl",
    "join translation_groups g on g.group_key = gl.group_key collate binary",
    `where gl.group_key = s.group_key collate binary and gl.locale = ${locale} collate binary and gl.removed_at is null`,
    "and g.source_locale = s.source_locale collate binary and gl.locale <> g.source_locale collate binary)",
  ].join(" ");
}
const workSourceVersionSql = [
  "s.key = translation_work.key collate binary",
  "s.version = translation_work.source_version",
  "s.group_key = translation_work.group_key collate binary",
  sourceIntentAllowsTranslationSql,
].join(" and ");
const currentWorkSourceSql = [
  `exists (select 1 from translation_sources s where ${workSourceVersionSql}`,
  `and ${activeTargetSql("translation_work.locale")})`,
].join(" ");
const modelInFlightSql = [
  "(state = 'running' and lease_until > ?)",
  `or (state = 'queued' and last_error is null and next_attempt_at > ? and ${currentWorkSourceSql})`,
].join(" ");
const modelInFlightCountSql = `(select total from (select count(*) as total from translation_work where ${modelInFlightSql}) in_flight)`;
export const matchingTranslationSourceSql = "r.source_version = s.version and (r.source_checksum is null or r.source_checksum = s.checksum)";
const completedWorkRecordSql = [
  "exists (select 1 from translation_records r join translation_sources s on s.key = r.key collate binary",
  "where r.key = translation_work.key collate binary and r.locale = translation_work.locale collate binary",
  "and s.group_key = translation_work.group_key collate binary and s.version = translation_work.source_version",
  `and r.origin = 'translated' and ${matchingTranslationSourceSql})`,
].join(" ");

export const behindSourceSql = [
  "not exists (select 1 from translation_records r where r.key = s.key collate binary and r.locale = ? collate binary",
  `and r.origin = 'translated' and ${matchingTranslationSourceSql})`,
].join(" ");

export async function requestTranslationWork(
  dependencies: WorkDependencies,
  source: WorkSource,
  locale: string,
  requestedAt?: string,
): Promise<"dispatched" | "deferred" | "failed" | "skipped"> {
  if (locale === source.sourceLocale) return "skipped";
  const database = dependencies.database;
  const settings = translationSettings();
  const attemptId = crypto.randomUUID();
  const eligibleSource = [
    "from translation_sources s where s.key = ? collate binary and s.group_key = ? collate binary and s.version = ?",
    `and ${activeTargetSql("?")} and ${behindSourceSql} and ${sourceIntentAllowsTranslationSql}`,
  ].join(" ");
  const sourceArgs = [source.key, source.groupKey, source.version, locale, locale];
  const db = orm(database);
  const claims = await writeTranslationWorkBatch(database, (now) => [
    db
      .table("translation_work")
      .updateRaw(
        "attempt_count = case when source_version <> ? or group_key <> ? then 1 when state = 'queued' then attempt_count else attempt_count + 1 end, group_key = ?, source_version = ?, attempt_id = ?, state = 'queued', next_attempt_at = ?, lease_until = null, last_error = null, updated_at = ?",
      )
      .whereRaw(
        `key = ? collate binary and locale = ? collate binary and (state <> 'running' or lease_until is null or lease_until <= ?) and (source_version <> ? or group_key <> ? or (state <> 'failed' and next_attempt_at <= ? and (state <> 'running' or attempt_count <= ?))) and exists (select 1 ${eligibleSource})`,
      )
      .statement(
        source.version,
        source.groupKey,
        source.groupKey,
        source.version,
        attemptId,
        now,
        now,
        source.key,
        locale,
        now,
        source.version,
        source.groupKey,
        now,
        settings.maxRetries,
        ...sourceArgs,
      ),
    db
      .table("translation_work")
      .insertUsing(
        [
          "key",
          "locale",
          "group_key",
          "source_version",
          "attempt_id",
          "state",
          "attempt_count",
          "next_attempt_at",
          "lease_until",
          "last_error",
          "updated_at",
        ],
        `select s.key, ?, s.group_key, s.version, ?, 'queued', 1, ?, null, null, ? ${eligibleSource}`,
      )
      .onConflictRaw("(key, locale) do nothing")
      .statement(locale, attemptId, now, now, ...sourceArgs),
    db
      .table("translation_work")
      .updateRaw("next_attempt_at = ?", new Date(Date.parse(now) + settings.queuedMs).toISOString())
      .whereRaw(
        `key = ? and locale = ? and attempt_id = ? and ${modelInFlightCountSql} < ?`,
        source.key,
        locale,
        attemptId,
        now,
        now,
        settings.inFlightLimit,
      )
      .statement(),
  ], "serializable", requestedAt);
  if (!claims.some((claim) => Number(claim.rowsWritten))) return "skipped";
  if (!Number(claims[2]?.rowsWritten)) return "deferred";
  const payload = { groupKey: source.groupKey, key: source.key, version: source.version, locale, attemptId };
  try {
    if (!dependencies.queue) throw new Error("Translation queue is unavailable");
    await dependencies.queue.enqueue({ job: translationTranslateKeyJob, payload });
    return "dispatched";
  } catch (error) {
    const failedAt = database.mysqlLockedBatch ? new Date().toISOString() : requestedAt ?? new Date().toISOString();
    await postponeQueuedWork(database, payload, error, failedAt);
    return "failed";
  }
}

export function writeTranslationWorkBatch(
  database: Database,
  prepare: (now: string) => readonly DatabaseStatement[],
  isolation?: "serializable",
  requestedAt?: string,
) {
  const lockedBatch = database.mysqlLockedBatch?.bind(database);
  if (!lockedBatch) return database.batch(prepare(requestedAt ?? new Date().toISOString()));
  return retryMysqlDeadlock(database, () => lockedBatch("translation-work", () => {
    const now = new Date().toISOString();
    return prepare(requestedAt && requestedAt > now ? requestedAt : now);
  }, isolation));
}

async function postponeQueuedWork(database: Database, payload: TranslationWorkPayload, error: unknown, now: string) {
  const delay = translationSettings().retryDelayMs[0] ?? 0;
  const next = new Date(Date.parse(now) + delay).toISOString();
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  const db = orm(database);
  await db
    .table("translation_work")
    .whereBinary("key", payload.key)
    .whereBinary("locale", payload.locale)
    .where("attempt_id", payload.attemptId)
    .where("state", "queued")
    .update({
      state: "queued",
      lease_until: null,
      last_error: message,
      next_attempt_at: next,
      updated_at: now,
    })
    .run();
}

export async function claimTranslationWork(database: Database, payload: TranslationWorkPayload, requestedAt?: string) {
  const db = orm(database);
  const prepare = (now: string) => {
    const until = new Date(Date.parse(now) + translationSettings().leaseMs).toISOString();
    return db
      .table("translation_work")
      .updateRaw("state = 'running', lease_until = ?, next_attempt_at = ?, updated_at = ?")
      .whereRaw(
        `key = ? collate binary and locale = ? collate binary and attempt_id = ? and source_version = ? and state = 'queued' and ${currentWorkSourceSql} and ((last_error is null and next_attempt_at > ?) or ${modelInFlightCountSql} < ?)`,
      )
      .statement(
        until,
        until,
        now,
        payload.key,
        payload.locale,
        payload.attemptId,
        payload.version,
        now,
        now,
        now,
        translationSettings().inFlightLimit,
      );
  };
  const result = database.mysqlLockedBatch
    ? (await writeTranslationWorkBatch(database, (now) => [prepare(now)], "serializable", requestedAt))[0]
    : await prepare(requestedAt ?? new Date().toISOString()).run();
  return Number(result?.rowsWritten) > 0;
}

export async function renewTranslationWork(database: Database, payload: TranslationWorkPayload) {
  const db = orm(database);
  const prepare = (now: string) => {
    const until = new Date(Date.parse(now) + translationSettings().leaseMs).toISOString();
    return db
      .table("translation_work")
      .updateRaw("lease_until = ?, next_attempt_at = ?")
      .whereRaw(
        `key = ? collate binary and locale = ? collate binary and attempt_id = ? and state = 'running' and lease_until > ? and exists (select 1 from translation_sources s where ${workSourceVersionSql})`,
      )
      .statement(until, until, payload.key, payload.locale, payload.attemptId, now);
  };
  const result = database.mysqlLockedBatch
    ? (await writeTranslationWorkBatch(database, (now) => [prepare(now)]))[0]
    : await prepare(new Date().toISOString()).run();
  return Number(result?.rowsWritten) > 0;
}

export async function failTranslationWork(
  database: Database,
  payload: TranslationWorkPayload,
  error: unknown,
  now = new Date().toISOString(),
  awaitingAI = false,
) {
  const db = orm(database);
  const active = db
    .table("translation_work")
    .whereBinary("key", payload.key)
    .whereBinary("locale", payload.locale)
    .where("attempt_id", payload.attemptId)
    .where("state", "running")
    .where("lease_until", ">", now);
  const current = await active.select("attempt_count").first<{ attempt_count: number }>();
  if (!current) return;
  const settings = translationSettings();
  const attemptCount = Number(current.attempt_count);
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  if (awaitingAI) {
    await active.update({
      state: "queued",
      attempt_id: crypto.randomUUID(),
      lease_until: null,
      last_error: message,
      next_attempt_at: new Date(Date.parse(now) + (settings.retryDelayMs[0] ?? 5 * 60_000)).toISOString(),
      updated_at: now,
    }).run();
    return;
  }
  if (attemptCount > settings.maxRetries) {
    await active
      .update({ state: "failed", lease_until: null, last_error: message, updated_at: now })
      .run();
    return;
  }
  const delay = settings.retryDelayMs[Math.min(Math.max(attemptCount - 1, 0), settings.retryDelayMs.length - 1)] ?? settings.retryDelayMs.at(-1) ?? 0;
  const next = new Date(Date.parse(now) + delay).toISOString();
  await active
    .update({
      state: "retry_wait",
      lease_until: null,
      last_error: message,
      next_attempt_at: next,
      updated_at: now,
    })
    .run();
}

export function finishTranslationWork(database: Database, payload: TranslationWorkPayload): DatabaseStatement {
  const db = orm(database);
  return db
    .table("translation_work")
    .whereBinary("key", payload.key)
    .whereBinary("locale", payload.locale)
    .where("attempt_id", payload.attemptId)
    .delete()
    .statement();
}

export function finishCommittedTranslationWork(database: Database, payload: TranslationWorkPayload): DatabaseStatement {
  const db = orm(database);
  return db
    .table("translation_work")
    .deleteFrom()
    .whereRaw(
      `key = ? collate binary and locale = ? collate binary and attempt_id = ? and (changes() > 0 or ${completedWorkRecordSql})`,
      payload.key,
      payload.locale,
      payload.attemptId,
    )
    .statement();
}

export async function rebaseSourceLocale(
  database: Database,
  source: WorkSource,
  sourceLocale: string,
  now: string,
  cache?: Cache,
): Promise<WorkSource> {
  if (source.sourceLocale === sourceLocale) return source;
  const version = source.version + 1;
  if (version >= Number.MAX_SAFE_INTEGER) throw new Error("Invalid translation source version");
  const db = orm(database);
  const updated = await db
    .table("translation_sources")
    .where(
      expr.all(
        expr.eq(expr.col("key"), expr.binaryText(source.key)),
        expr.eq(expr.col("group_key"), expr.binaryText(source.groupKey)),
        expr.eq(expr.col("version"), source.version),
        expr.ne(expr.col("source_locale"), expr.binaryText(sourceLocale)),
        db
          .table("translation_groups")
          .as("g")
          .project(expr.number(1))
          .where(
            expr.all(
              expr.eq(
                expr.col("g.group_key"),
                expr.binaryText(expr.col("translation_sources.group_key")),
              ),
              expr.eq(expr.col("g.source_locale"), expr.binaryText(sourceLocale)),
            ),
          )
          .exists(),
      ),
    )
    .update({ source_locale: sourceLocale, version: version, updated_at: now })
    .run();
  if (Number(updated.rowsWritten)) {
    await publishRebasedHead(cache, source.key, version, source.checksum);
    return { ...source, sourceLocale, version };
  }
  const current = await db
    .table("translation_sources")
    .select("source_locale", "version", "checksum")
    .whereBinary("key", source.key)
    .whereBinary("group_key", source.groupKey)
    .first<{ source_locale: string; version: number; checksum: string }>();
  if (!current?.source_locale || !current.version) return source;
  const currentVersion = Number(current.version);
  if (currentVersion !== source.version) await publishRebasedHead(cache, source.key, currentVersion, current.checksum);
  return { ...source, sourceLocale: current.source_locale, version: currentVersion };
}

async function publishRebasedHead(cache: Cache | undefined, key: string, version: number, checksum: string | undefined) {
  if (
    cache &&
    typeof checksum === "string" &&
    /^[0-9a-f]{64}$/.test(checksum) &&
    Number.isSafeInteger(version) &&
    version >= 1
  ) {
    await rememberSourceHead(cache, key, { version, checksum });
    return;
  }
  await forgetSourceHead(cache, key, version);
}

export async function enqueueGroupSync(dependencies: WorkDependencies, groupKey: string) {
  if (!dependencies.queue) return;
  try {
    await dependencies.queue.enqueue({ job: translationSyncGroupJob, payload: { groupKey } });
  } catch {
  }
}

export async function reconcileTranslationWork(dependencies: WorkDependencies, input: Readonly<{ key?: string; locale?: string; manual?: boolean; now?: string }> = {}): Promise<TranslationReconcileResult> {
  const database = dependencies.database;
  const settings = translationSettings();
  const now = input.now ?? new Date().toISOString();
  const purged = await purgeRemovedLocales(database, now, settings.removedRetentionMs);
  const db = orm(database);
  await db
    .table("translation_work")
    .where(
      expr.any(
        expr.not(
          db
            .table("translation_sources")
            .as("s")
            .project(expr.number(1))
            .where(
              expr.all(
                expr.eq(expr.col("s.key"), expr.binaryText(expr.col("translation_work.key"))),
                new Expression(() => sourceIntentAllowsTranslationSql),
                expr.any(
                  expr.eq(expr.col("s.version"), expr.col("translation_work.source_version")),
                  expr.eq(expr.col("s.group_key"), adminSceneGroup),
                  expr.eq(expr.col("s.group_key"), adminUiGroup),
                  expr.eq(expr.col("s.group_key"), legacyAdminUiGroup),
                ),
                expr.eq(
                  expr.col("s.group_key"),
                  expr.binaryText(expr.col("translation_work.group_key")),
                ),
                expr.ne(
                  expr.col("s.source_locale"),
                  expr.binaryText(expr.col("translation_work.locale")),
                ),
              ),
            )
            .exists(),
        ),
        new Expression(() => completedWorkRecordSql),
      ),
    )
    .delete()
    .run();
  const aiUnavailable = "(last_error = 'AI provider is not configured' or last_error like 'AI provider is not configured: %' or last_error like 'AI provider is disabled: %' or last_error like 'AI agent is disabled: %')";
  if (!input.manual) {
    const legacy = db.table("translation_work").selectRaw("1").whereRaw(`state='failed' and ${aiUnavailable}`).limitRaw(1);
    if (await legacy.first()) {
      await retryMysqlDeadlock(database, () => db.table("translation_work")
        .updateRaw("state='queued', attempt_id=?, attempt_count=1, next_attempt_at=?, lease_until=null, updated_at=?", crypto.randomUUID(), now, now)
        .whereRaw(`state='failed' and ${aiUnavailable}`).run());
    }
  }
  if (input.manual) {
    const identity = `${input.key ? " and key = ? collate binary" : ""}${input.locale ? " and locale = ? collate binary" : ""}`;
    const condition = `state ${input.key ? "in ('failed', 'retry_wait')" : "= 'failed'"}${identity}`;
    const bindings = [...(input.key ? [input.key] : []), ...(input.locale ? [input.locale] : [])];
    await database.batch([
      db.table("translation_work")
        .deleteFrom()
        .whereRaw(`group_key not in ${adminTranslationGroupsSql} and ${condition}`)
        .statement(...bindings),
      db.table("translation_work")
        .updateRaw("state = 'queued', attempt_id = ?, attempt_count = 1, next_attempt_at = ?, lease_until = null, last_error = null, updated_at = ?")
        .whereRaw(`group_key in ${adminTranslationGroupsSql} and ${condition}`)
        .statement(crypto.randomUUID(), now, now, ...bindings),
      db.table("translation_work")
        .updateRaw("next_attempt_at = ?, updated_at = ?", now, now)
        .whereRaw(`state='queued' and next_attempt_at > ? and ${aiUnavailable}${identity}`, now, ...bindings)
        .statement(),
    ]);
  }
  const filled = await fillTranslationSlots(dependencies, { ...input, now });
  return { ...filled, purged };
}

export async function fillTranslationSlots(
  dependencies: WorkDependencies,
  input: Readonly<{ key?: string; locale?: string; manual?: boolean; now?: string }> = {},
): Promise<TranslationRetryResult> {
  const database = dependencies.database;
  const now = input.now ?? new Date().toISOString();
  const settings = translationSettings();
  const db = orm(database);
  const expiredWork = db
    .table("translation_work")
    .where("state", "running")
    .where("lease_until", "<=", now)
    .where("attempt_count", ">=", settings.maxRetries + 1);
  if (database.dialect !== "mysql" || await expiredWork.project(expr.number(1)).limit(1).first()) {
    const failExpiredWork = expiredWork.update({
      state: "failed",
      last_error: "Translation worker lease expired on the final attempt",
      lease_until: null,
      updated_at: now,
    }).statement();
    await retryMysqlDeadlock(database, () => failExpiredWork.run());
  }
  const open = settings.inFlightLimit - await countTranslationModelInFlight(database, now);
  const result = { dispatched: 0, failed: 0, skipped: 0 };
  if (open <= 0) return result;
  const admitted = input.manual && input.key ? "" : `and (s.group_key not in ${adminTranslationGroupsSql} or w.group_key = s.group_key collate binary)`;
  const listed = await db
    .table("translation_sources")
    .as("s")
    .selectRaw(
      "s.key, s.group_key, s.source_locale, s.version, s.checksum, g.source_locale as group_locale, gl.locale",
    )
    .joinRaw(
      "join translation_groups g on g.group_key = s.group_key collate binary and g.source_locale is not null",
    )
    .joinRaw(
      "join translation_group_locales gl on gl.group_key = s.group_key collate binary and gl.removed_at is null and gl.locale <> g.source_locale collate binary",
    )
    .joinRaw(
      "left join translation_work w on w.key = s.key collate binary and w.locale = gl.locale collate binary",
    )
    .whereRaw(
      `${sourceIntentAllowsTranslationSql} and (s.source_locale <> g.source_locale collate binary or not exists (select 1 from translation_records r where r.key = s.key collate binary and r.locale = gl.locale collate binary and r.origin = 'translated' and ${matchingTranslationSourceSql})) and (w.key is null or s.source_locale <> g.source_locale collate binary or w.source_version <> s.version or w.group_key <> s.group_key or (w.state <> 'failed' and w.next_attempt_at <= ?)) and (w.state <> 'running' or w.lease_until is null or w.lease_until <= ?) ${admitted} ${input.key ? "and s.key = ? collate binary" : ""} ${input.locale ? "and gl.locale = ? collate binary" : ""}`,
    )
    .orderByRaw(
      "coalesce(w.next_attempt_at, '') asc, s.key collate binary, gl.locale collate binary",
    )
    .limitRaw("?")
    .statement(
      now,
      now,
      ...(input.key ? [input.key] : []),
      ...(input.locale ? [input.locale] : []),
      open,
    )
    .all<{
      key: string;
      group_key: string;
      source_locale: string;
      version: number;
      checksum: string;
      group_locale: string;
      locale: string;
    }>();
  for (const row of listed.results) {
    const source = await rebaseSourceLocale(database, {
      key: row.key,
      groupKey: row.group_key,
      sourceLocale: row.source_locale,
      version: Number(row.version),
      checksum: row.checksum,
    }, row.group_locale, now, dependencies.cache);
    const outcome = await requestTranslationWork(dependencies, source, row.locale, now);
    if (outcome === "deferred") break;
    result[outcome] += 1;
  }
  return result;
}

export async function countTranslationModelInFlight(database: Database, now: string) {
  const db = orm(database);
  const row = await db.table("translation_work")
    .selectRaw("count(*) as in_flight")
    .whereRaw(modelInFlightSql)
    .statement(now, now)
    .first<{ in_flight: number }>();
  return Number(row?.in_flight ?? 0);
}

async function purgeRemovedLocales(database: Database, now: string, retentionMs: number): Promise<TranslationEffectRow[]> {
  const deadline = new Date(Date.parse(now) - retentionMs).toISOString();
  const db = orm(database);
  const removed = await db
    .table("translation_group_locales")
    .project(expr.col("group_key"), expr.col("locale"))
    .where(
      expr.all(
        expr.not(expr.isNull(expr.col("removed_at"))),
        expr.lte(expr.col("removed_at"), deadline),
      ),
    )
    .orderByExpression(expr.binaryText(expr.col("group_key")))
    .orderByExpression(expr.binaryText(expr.col("locale")))
    .getResult<{ group_key: string; locale: string }>();
  const purged: TranslationEffectRow[] = [];
  for (const row of removed.results) {
    if (!row.group_key || !row.locale) continue;
    const db = orm(database);
    const running = await db
      .table("translation_work")
      .project({ expression: expr.number(1), as: "running" })
      .where(
        expr.all(
          expr.eq(expr.col("group_key"), expr.binaryText(row.group_key)),
          expr.eq(expr.col("locale"), expr.binaryText(row.locale)),
          expr.eq(expr.col("state"), "running"),
          expr.gt(expr.col("lease_until"), now),
        ),
      )
      .first();
    if (running) continue;
    const records = await db
      .table("translation_records")
      .as("r")
      .project(expr.col("r.key"), expr.col("r.locale"), expr.col("r.revision"))
      .join(
        "translation_sources",
        "s",
        expr.eq(expr.col("s.key"), expr.binaryText(expr.col("r.key"))),
      )
      .where(
        expr.all(
          expr.eq(expr.col("s.group_key"), expr.binaryText(row.group_key)),
          expr.eq(expr.col("r.locale"), expr.binaryText(row.locale)),
        ),
      )
      .orderByExpression(expr.binaryText(expr.col("r.key")))
      .limit(translationSettings().scanLimit)
      .getResult<{ key: string; locale: string; revision: number }>();
    const statements: DatabaseStatement[] = [];
    const candidates: TranslationEffectRow[] = [];
    for (const record of records.results) {
      if (!record.key || !record.locale) continue;
      const revision = Number(record.revision);
      const db = orm(database);
      statements.push(db
        .table("translation_records")
        .where(
          expr.all(
            expr.eq(expr.col("key"), expr.binaryText(record.key)),
            expr.eq(expr.col("locale"), expr.binaryText(record.locale)),
            expr.eq(expr.col("revision"), revision),
            db
              .table("translation_sources")
              .as("s")
              .project(expr.number(1))
              .join(
                "translation_group_locales",
                "gl",
                expr.eq(expr.col("gl.group_key"), expr.binaryText(expr.col("s.group_key"))),
              )
              .where(
                expr.all(
                  expr.eq(expr.col("s.key"), expr.binaryText(expr.col("translation_records.key"))),
                  expr.eq(expr.col("s.group_key"), expr.binaryText(row.group_key)),
                  expr.eq(
                    expr.col("gl.locale"),
                    expr.binaryText(expr.col("translation_records.locale")),
                  ),
                  expr.not(expr.isNull(expr.col("gl.removed_at"))),
                  expr.lte(expr.col("gl.removed_at"), deadline),
                ),
              )
              .exists(),
          ),
        )
        .delete()
        .statement());
      statements.push(translationEffectAfterDeleteStatement(database, record.key, record.locale, Math.max(revision, 1), now));
      candidates.push({ key: record.key, locale: record.locale, revision });
    }
    statements.push(db
      .table("translation_work")
      .where(
        expr.all(
          expr.eq(expr.col("group_key"), expr.binaryText(row.group_key)),
          expr.eq(expr.col("locale"), expr.binaryText(row.locale)),
          expr.not(
            expr.all(expr.eq(expr.col("state"), "running"), expr.gt(expr.col("lease_until"), now)),
          ),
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
                expr.eq(expr.col("gl.locale"), expr.binaryText(expr.col("translation_work.locale"))),
                expr.not(expr.isNull(expr.col("gl.removed_at"))),
                expr.lte(expr.col("gl.removed_at"), deadline),
              ),
            )
            .exists(),
        ),
      )
      .delete()
      .statement());
    statements.push(db
      .table("translation_group_locales")
      .where(
        expr.all(
          expr.eq(expr.col("group_key"), expr.binaryText(row.group_key)),
          expr.eq(expr.col("locale"), expr.binaryText(row.locale)),
          expr.not(expr.isNull(expr.col("removed_at"))),
          expr.lte(expr.col("removed_at"), deadline),
          expr.not(
            db
              .table("translation_sources")
              .as("s")
              .project(expr.number(1))
              .join(
                "translation_records",
                "r",
                expr.eq(expr.col("r.key"), expr.binaryText(expr.col("s.key"))),
              )
              .where(
                expr.all(
                  expr.eq(
                    expr.col("s.group_key"),
                    expr.binaryText(expr.col("translation_group_locales.group_key")),
                  ),
                  expr.eq(
                    expr.col("r.locale"),
                    expr.binaryText(expr.col("translation_group_locales.locale")),
                  ),
                ),
              )
              .exists(),
          ),
          expr.not(
            db
              .table("translation_work")
              .as("w")
              .project(expr.number(1))
              .where(
                expr.all(
                  expr.eq(
                    expr.col("w.group_key"),
                    expr.binaryText(expr.col("translation_group_locales.group_key")),
                  ),
                  expr.eq(
                    expr.col("w.locale"),
                    expr.binaryText(expr.col("translation_group_locales.locale")),
                  ),
                ),
              )
              .exists(),
          ),
        ),
      )
      .delete()
      .statement());
    const results = await database.batch(statements);
    purged.push(...candidates.filter((_, index) => Number(results[index * 2]?.rowsWritten)));
  }
  return purged;
}
