import { orm } from "@platform/database/builder.ts";
import { retryMysqlDeadlock } from "@platform/database/error.ts";
import { expr } from "@platform/database/expression.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { log } from "@platform/log/index.ts";
import type { TranslationJobEnqueuer } from "./contracts.ts";
import { notifyTranslationRecordsChanged, runTranslationFollowUps, runTranslationRemovals } from "./follow-up.ts";
import { translationSettings } from "./settings.ts";

export type TranslationEffectRow = Readonly<{
  key: string;
  locale: string;
  revision: number;
}>;

export function translationEffectFromCurrentStatement(
  database: Database,
  key: string,
  locale: string,
  now: string,
): DatabaseStatement {
  const db = orm(database);
  return db
    .table("translation_effects")
    .insertUsing(
      ["key", "locale", "revision", "removed", "notify_records", "updated_at"],
      "select r.key, r.locale, r.revision, 0, 1, ? from translation_records r where r.key = ? collate binary and r.locale = ? collate binary and changes() > 0",
      now,
      key,
      locale,
    )
    .onConflictRaw(
      "(key, locale) do update set revision = excluded.revision, removed = excluded.removed, notify_records = 1, updated_at = excluded.updated_at, claimed_until = null, claim_id = null",
    )
    .statement();
}

export function translationEffectAfterDeleteStatement(
  database: Database,
  key: string,
  locale: string,
  revision: number,
  now: string,
): DatabaseStatement {
  const db = orm(database);
  return db
    .table("translation_effects")
    .insertUsing(
      ["key", "locale", "revision", "removed", "notify_records", "updated_at"],
      "select ?, ?, ?, 1, 1, ? from (select 1) as translation_guard where changes() > 0",
      key,
      locale,
      revision,
      now,
    )
    .onConflictRaw(
      "(key, locale) do update set revision = excluded.revision, removed = excluded.removed, notify_records = 1, updated_at = excluded.updated_at, claimed_until = null, claim_id = null",
    )
    .statement();
}

export function translationEffectFromRecordStatement(
  database: Database,
  key: string,
  locale: string,
  attemptId: string,
  now: string,
  origin: "translated" | "copied" = "translated",
): DatabaseStatement {
  const db = orm(database);
  return db
    .table("translation_effects")
    .insertUsing(
      ["key", "locale", "revision", "removed", "updated_at"],
      "select r.key, r.locale, r.revision, 0, ? from translation_records r join translation_work w on w.key = r.key collate binary and w.locale = r.locale collate binary where changes() > 0 and r.key = ? collate binary and r.locale = ? collate binary and r.origin = ? and r.source_version = w.source_version and w.attempt_id = ? and w.state = 'running' and w.lease_until > ?",
      now,
      key,
      locale,
      origin,
      attemptId,
      now,
    )
    .onConflictRaw(
      "(key, locale) do update set revision = excluded.revision, removed = excluded.removed, updated_at = excluded.updated_at, claimed_until = null, claim_id = null",
    )
    .statement();
}

export async function dispatchTranslationEffects(
  database: Database, queue: TranslationJobEnqueuer | undefined, limit: number, cache: Cache,
  repairCache: (row: TranslationEffectRow) => Promise<void>,
) {
  if (!queue) return;
  const now = new Date().toISOString();
  const settings = translationSettings();
  const db = orm(database);
  const claimed = await db
    .table("translation_effects")
    .count("claimed")
    .where("claimed_until", ">", now)
    .first<{ claimed: number }>();
  const open = Math.min(limit, settings.inFlightLimit) - Number(claimed?.claimed ?? 0);
  if (open <= 0) return;
  const until = new Date(Date.parse(now) + settings.queuedMs).toISOString();
  const listed = await db
    .table("translation_effects")
    .project(expr.col("key"), expr.col("locale"), expr.col("revision"), expr.col("removed"), expr.col("notify_records"))
    .where(
      expr.any(expr.isNull(expr.col("claimed_until")), expr.lte(expr.col("claimed_until"), now)),
    )
    .orderByExpression(expr.col("updated_at"))
    .orderByExpression(expr.binaryText(expr.col("key")))
    .orderByExpression(expr.binaryText(expr.col("locale")))
    .limit(open)
    .getResult<TranslationEffectRow & { removed: number; notify_records: number }>();
  const pending: (TranslationEffectRow & { removed: boolean; notify: boolean; claimId: string })[] = [];
  for (const row of listed.results) {
    if (!row.key || !row.locale) continue;
    const claimId = crypto.randomUUID();
    const db = orm(database);
    const reserve = db
      .table("translation_effects")
      .updateRaw("claimed_until = ?, claim_id = ?", until, claimId)
      .whereRaw(
        "key = ? collate binary and locale = ? collate binary and revision = ? and removed = ? and notify_records = ? and (claimed_until is null or claimed_until <= ?) and (select active.claimed from (select count(*) as claimed from translation_effects where claimed_until > ?) active) < ?",
        row.key,
        row.locale,
        Number(row.revision),
        Number(row.removed),
        Number(row.notify_records),
        now,
        now,
        settings.inFlightLimit,
      )
      .statement();
    const reserved = await retryMysqlDeadlock(database, () => reserve.run());
    if (!Number(reserved.rowsWritten)) continue;
    pending.push({ key: row.key, locale: row.locale, revision: Number(row.revision), removed: Boolean(Number(row.removed)), notify: Boolean(Number(row.notify_records)), claimId });
  }
  const repairs = await Promise.allSettled(pending.map(repairCache));
  let notified = true;
  try {
    const records = pending.filter((row, index) => row.notify && repairs[index]?.status === "fulfilled");
    if (records.length) {
      await queue.prepareRecordEffects?.();
      await notifyTranslationRecordsChanged(database, cache, records, queue);
    }
  } catch (error) {
    notified = false;
    log.warn({ module: "translation", feature: "effects", message: "Translation record notifications pending", error });
  }
  for (const [index, row] of pending.entries()) {
    const claim = db.table("translation_effects")
      .whereBinary("key", row.key)
      .whereBinary("locale", row.locale)
      .where("claim_id", row.claimId);
    const repair = repairs[index];
    if (repair?.status === "rejected") {
      log.warn({ module: "translation", feature: "effects", message: "Translation record cache repair pending", error: repair.reason });
    }
    if (repair?.status === "rejected" || (row.notify && !notified)) {
      await claim.update({ claimed_until: null, claim_id: null, updated_at: now }).run();
      continue;
    }
    try {
      if (row.notify && !Number((await claim.update({ notify_records: 0 }).run()).rowsWritten)) continue;
      const enqueued = row.removed
        ? await runTranslationRemovals(queue, row.key, row.locale, row.revision, row.claimId)
        : await runTranslationFollowUps(queue, row.key, row.locale, row.revision, row.claimId);
      if (!enqueued) await claim.delete().run();
    } catch {
      await claim.update({ claimed_until: null, claim_id: null }).run();
    }
  }
}

export async function completeTranslationEffect(database: Database, key: string, locale: string, revision: number, claimId: string) {
  const db = orm(database);
  await db
    .table("translation_effects")
    .whereBinary("key", key)
    .whereBinary("locale", locale)
    .where("revision", revision)
    .where("claim_id", claimId)
    .delete()
    .run();
}
