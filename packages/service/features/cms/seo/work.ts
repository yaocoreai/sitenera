import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { AI } from "../../../common/ai/contracts.ts";
import type { Translation } from "../../../common/translation/contracts.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Queue } from "../../../common/queue/model/contracts.ts";
import { cmsConfigFrom, readSiteRecord } from "../site/document.ts";
import { seoGenerateAgent } from "./agent.ts";
import { generatePageSeoLocales } from "./generate.ts";
import { cmsSeoFillPageJob, cmsSeoSyncLocalesJob, type CmsSeoFillPagePayload, type CmsSeoSyncLocalesPayload } from "./jobs.ts";
import { seoLocaleFillSettings } from "./settings.ts";
import { refreshPageLocale, refreshPageSeoBundle } from "../page/record-cache.ts";
import { advancePageDocumentGeneration } from "../page/service.ts";

const copyCompleteSql = "(locale_row.title is not null and locale_row.description is not null)";

type FillDependencies = Readonly<{
  database: Database;
  ai: Pick<AI, "describe" | "run">;
  translation?: Translation;
  cache?: Cache;
  queue?: Queue;
}>;

type DispatchDependencies = Readonly<{
  database: Database;
  queue?: Queue;
  ai?: Pick<AI, "describe">;
  cache?: Cache;
}>;

export function prepareSeoLocaleChange(
  database: Database,
  input: Readonly<{
    defaultLocale: string;
    previousLocales: readonly string[];
    nextLocales: readonly string[];
    now?: string;
  }>,
) {
  const now = input.now ?? new Date().toISOString();
  const previous = targetLocales(input.previousLocales, input.defaultLocale);
  const next = targetLocales(input.nextLocales, input.defaultLocale);
  const removed = [...previous].filter((locale) => !next.has(locale)).sort();
  const added = [...next].filter((locale) => !previous.has(locale)).sort();
  const db = orm(database);
  const statements: DatabaseStatement[] = [];
  for (const locale of removed) {
    statements.push(db
      .table("cms_seo_locale_removals")
      .insertValues(["locale", "removed_at"], "(?, ?)", locale, now)
      .onConflictRaw("(locale) do update set removed_at = excluded.removed_at")
      .statement());
    statements.push(db
      .table("cms_seo_locale_work")
      .where(
        expr.all(
          expr.eq(expr.col("locale"), locale),
          expr.not(
            expr.all(expr.eq(expr.col("state"), "running"), expr.gt(expr.col("lease_until"), now)),
          ),
        ),
      )
      .delete()
      .statement());
  }
  for (const locale of added) {
    statements.push(db.table("cms_seo_locale_removals").where("locale", locale).delete().statement());
    const attemptId = crypto.randomUUID();
    const missingCopy = (pageId: string) =>
      `not exists (select 1 from cms_seo_locales locale_row where locale_row.page_id = ${pageId} and locale_row.locale = ? and ${copyCompleteSql})`;
    statements.push(
      db.table("cms_seo_locale_work")
        .insertUsing(
          ["page_id", "locale", "attempt_id", "state", "attempt_count", "next_attempt_at", "lease_until", "last_error", "updated_at"],
          `select page.id, ?, ?, 'queued', 1, ?, null, null, ? from cms_pages page where ${missingCopy("page.id")}`,
        )
        .onConflictRaw("(page_id, locale) do nothing")
        .statement(locale, attemptId, now, now, locale),
      db.table("cms_seo_locale_work")
        .updateRaw("attempt_id = ?, state = 'queued', attempt_count = 1, next_attempt_at = ?, lease_until = null, last_error = null, updated_at = ?", attemptId, now, now)
        .whereRaw("locale = ? and attempt_id <> ?", locale, attemptId)
        .whereRaw(missingCopy("cms_seo_locale_work.page_id"), locale)
        .statement(),
    );
  }
  return {
    statements,
    hasAddedLocales: added.length > 0,
    async complete() {},
  };
}

export async function wakeSeoLocaleFill(queue: Queue | undefined) {
  try {
    await queue?.enqueue({ job: cmsSeoSyncLocalesJob, payload: {} });
  } catch {
    // The scheduled reconcile can dispatch the committed work without this wake-up.
  }
}

export async function runSeoSyncLocales(
  dependencies: Readonly<{ database: Database; queue: Queue }>,
  payload: CmsSeoSyncLocalesPayload,
  now = new Date().toISOString(),
) {
  await dispatchDueSeoPages(dependencies, now, payload.cursor);
}

export async function runSeoFillPage(dependencies: FillDependencies, payload: CmsSeoFillPagePayload, now = new Date().toISOString()): Promise<boolean> {
  const settings = seoLocaleFillSettings();
  const db = orm(dependencies.database);
  const pending = await db
    .table("cms_seo_locale_work")
    .select("locale")
    .where("page_id", payload.pageId)
    .where("attempt_id", payload.attemptId)
    .where("state", "queued")
    .orderBy("locale")
    .getResult<{ locale: string }>();
  const locales = pending.results.map((row) => row.locale).filter(Boolean);
  if (!locales.length) return false;
  const until = new Date(Date.parse(now) + settings.leaseMs).toISOString();
  const claimed = await db
    .table("cms_seo_locale_work")
    .where("page_id", payload.pageId)
    .where("attempt_id", payload.attemptId)
    .where("state", "queued")
    .update({ state: "running", lease_until: until, next_attempt_at: until, updated_at: now })
    .run();
  if (!Number(claimed.rowsWritten)) return false;
  let wrote = false;
  try {
    if (!await seoGenerateReady(dependencies.ai)) {
      await releaseSeoWork(dependencies.database, payload, now);
      return false;
    }
    const targets = await retainOpenSeoLocales(dependencies.database, dependencies.cache, payload, locales);
    if (!targets.length) return false;
    const generated = await generatePageSeoLocales(dependencies.database, dependencies.ai, { pageId: payload.pageId, locales: targets }, dependencies.translation);
    const stillOpen = await retainOpenSeoLocales(dependencies.database, dependencies.cache, payload, generated.locales.map((locale) => locale.locale));
    for (const locale of generated.locales) {
      if (!stillOpen.includes(locale.locale)) continue;
      if (await writeMissingSeoLocale(dependencies.database, payload, locale)) wrote = true;
    }
    if (wrote && dependencies.cache) await publishFilledPageSeo(dependencies.database, dependencies.cache, payload.pageId);
    for (const locale of stillOpen) await deleteSeoWork(dependencies.database, payload, locale);
    return wrote;
  } catch (error) {
    await failSeoWork(dependencies.database, payload, now, error);
    return wrote;
  } finally {
    if (dependencies.queue && await seoGenerateReady(dependencies.ai)) {
      await dispatchDueSeoPages({ database: dependencies.database, queue: dependencies.queue }, new Date().toISOString());
    }
  }
}

export async function runSeoLocaleReconcile(dependencies: DispatchDependencies & Readonly<{ ai: Pick<AI, "describe">; queue: Queue }>, now = new Date().toISOString()): Promise<boolean> {
  const purged = await purgeRemovedSeoLocales(dependencies.database, now, dependencies.cache);
  if (dependencies.cache) await reconcileFilledSeoWork(dependencies.database, dependencies.cache, now);
  if (!await seoGenerateReady(dependencies.ai)) return purged;
  await dispatchDueSeoPages(dependencies, now);
  return purged;
}

export async function seoGenerateReady(ai: Pick<AI, "describe">): Promise<boolean> {
  try {
    const catalog = await ai.describe();
    const agent = catalog.agents.find((item) => item.key === seoGenerateAgent);
    if (!agent?.enabled || !agent.configured) return false;
    const provider = catalog.providers.find((item) => item.key === agent.provider);
    return Boolean(provider?.enabled && provider.configured);
  } catch {
    return false;
  }
}

function targetLocales(locales: readonly string[], defaultLocale: string) {
  const source = defaultLocale.trim().toLowerCase();
  return new Set(locales.map((locale) => locale.trim().toLowerCase()).filter((locale) => locale && locale !== source));
}

async function dispatchDueSeoPages(
  dependencies: Readonly<{ database: Database; queue: Queue }>,
  now: string,
  cursor?: string,
) {
  const open = seoLocaleFillSettings().inFlightLimit - await countSeoPagesInFlight(dependencies.database, now);
  if (open <= 0) return;
  const db = orm(dependencies.database);
  const due = await db
    .table("cms_seo_locale_work")
    .selectRaw("page_id")
    .whereRaw(
      `state <> 'failed' and next_attempt_at <= ? and not (state = 'running' and lease_until > ?) ${cursor ? "and page_id > ?" : ""} and not exists (select 1 from cms_seo_locale_removals removal where removal.locale = cms_seo_locale_work.locale) and not exists (select 1 from cms_seo_locales locale_row where locale_row.page_id = cms_seo_locale_work.page_id and locale_row.locale = cms_seo_locale_work.locale and ${copyCompleteSql})`,
    )
    .groupByRaw("page_id")
    .orderByRaw("min(next_attempt_at), page_id")
    .limitRaw("?")
    .statement(now, now, ...(cursor ? [cursor] : []), open)
    .all<{ page_id: string }>();
  for (const row of due.results) {
    if (row.page_id) await dispatchSeoFillPage(dependencies, row.page_id, now);
  }
}

async function countSeoPagesInFlight(database: Database, now: string) {
  const db = orm(database);
  const row = await db
    .table("cms_seo_locale_work")
    .selectRaw("count(distinct page_id) as in_flight")
    .whereRaw(
      "(state = 'running' and lease_until > ?) or (state = 'queued' and next_attempt_at > ?)",
      now,
      now,
    )
    .first<{ in_flight: number }>();
  return Number(row?.in_flight ?? 0);
}

async function dispatchSeoFillPage(
  dependencies: Readonly<{ database: Database; queue: Queue }>,
  pageId: string,
  now: string,
) {
  const settings = seoLocaleFillSettings();
  const attemptId = crypto.randomUUID();
  const claimUntil = new Date(Date.parse(now) + settings.claimWindowMs).toISOString();
  const db = orm(dependencies.database);
  const renewed = await db
    .table("cms_seo_locale_work")
    .updateRaw(
      "attempt_id = ?, attempt_count = case when state = 'queued' then attempt_count else attempt_count + 1 end, state = 'queued', next_attempt_at = ?, lease_until = null, updated_at = ?",
    )
    .whereRaw(
      `page_id = ? and state <> 'failed' and next_attempt_at <= ? and not (state = 'running' and lease_until > ?) and not exists (select 1 from cms_seo_locale_removals removal where removal.locale = cms_seo_locale_work.locale) and not exists (select 1 from cms_seo_locales locale_row where locale_row.page_id = cms_seo_locale_work.page_id and locale_row.locale = cms_seo_locale_work.locale and ${copyCompleteSql})`,
    )
    .statement(attemptId, claimUntil, now, pageId, now, now)
    .run();
  if (!Number(renewed.rowsWritten)) return;
  try {
    await dependencies.queue.enqueue({ job: cmsSeoFillPageJob, payload: { pageId, attemptId } });
  } catch {
    const db = orm(dependencies.database);
    await db
      .table("cms_seo_locale_work")
      .where("page_id", pageId)
      .where("attempt_id", attemptId)
      .where("state", "queued")
      .update({ next_attempt_at: now, updated_at: now })
      .run();
  }
}

async function retainOpenSeoLocales(database: Database, cache: Cache | undefined, payload: CmsSeoFillPagePayload, locales: readonly string[]) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  const supported = new Set((site?.value.supportedLocales ?? []).map((locale) => locale.toLowerCase()));
  const source = site?.value.defaultLocale.toLowerCase() ?? "";
  const targets: string[] = [];
  for (const locale of locales) {
    const db = orm(database);
    const removal = await db.table("cms_seo_locale_removals").select("locale").where("locale", locale).first();
    const copy = await db
      .table("cms_seo_locales")
      .select("title", "description")
      .where("page_id", payload.pageId)
      .where("locale", locale)
      .first<{ title: string | null; description: string | null }>();
    const missing = copy?.title == null || copy.description == null;
    if (!site || locale === source || !supported.has(locale) || removal || !missing) {
      if (!missing && cache) await publishFilledPageSeo(database, cache, payload.pageId);
      await deleteSeoWork(database, payload, locale);
      continue;
    }
    targets.push(locale);
  }
  return targets;
}

async function writeMissingSeoLocale(
  database: Database,
  payload: CmsSeoFillPagePayload,
  locale: Readonly<{ locale: string; title: string; description: string; keywords: string }>,
) {
  const title = textOrNull(locale.title);
  const description = textOrNull(locale.description);
  const keywords = textOrNull(locale.keywords);
  if (!title || !description) throw new Error("SEO agent did not return a title and description");
  const db = orm(database);
  const active = "exists (select 1 from cms_seo_locale_work w where w.page_id=? and w.locale=? and w.attempt_id=? and w.state='running') and not exists (select 1 from cms_seo_locale_removals r where r.locale=?)";
  const guard = [payload.pageId, locale.locale, payload.attemptId, locale.locale];
  const table = db.table("cms_seo_locales");
  const results = await database.batch([
    table.insertUsing(["page_id", "locale", "title", "description", "keywords", "image_json", "noindex"],
      "select ?, ?, ?, ?, ?, null, 0 where " + active, payload.pageId, locale.locale, title, description, keywords, ...guard)
      .onConflictRaw("(page_id, locale) do nothing").statement(),
    table.updateRaw("title=coalesce(title, ?), description=coalesce(description, ?), keywords=coalesce(keywords, ?)", title, description, keywords)
      .whereRaw("page_id=? and locale=? and (title is null or description is null) and " + active,
        payload.pageId, locale.locale, ...guard).statement(),
  ]);
  return results.some(result => Number(result.rowsWritten) > 0);
}

async function failSeoWork(database: Database, payload: CmsSeoFillPagePayload, now: string, error: unknown) {
  const settings = seoLocaleFillSettings();
  const db = orm(database);
  const rows = await db
    .table("cms_seo_locale_work")
    .select("locale", "attempt_count")
    .where("page_id", payload.pageId)
    .where("attempt_id", payload.attemptId)
    .where("state", "running")
    .getResult<{ locale: string; attempt_count: number }>();
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  for (const row of rows.results) {
    if (!row.locale) continue;
    const attemptCount = Number(row.attempt_count);
    if (attemptCount > settings.maxRetries) {
      const db = orm(database);
      await db
        .table("cms_seo_locale_work")
        .where("page_id", payload.pageId)
        .where("locale", row.locale)
        .where("attempt_id", payload.attemptId)
        .update({ state: "failed", lease_until: null, last_error: message, updated_at: now })
        .run();
      continue;
    }
    const delay = settings.retryDelayMs[Math.min(Math.max(attemptCount - 1, 0), settings.retryDelayMs.length - 1)] ?? 0;
    const next = new Date(Date.parse(now) + delay).toISOString();
    const db = orm(database);
    await db
      .table("cms_seo_locale_work")
      .where("page_id", payload.pageId)
      .where("locale", row.locale)
      .where("attempt_id", payload.attemptId)
      .update({
        state: "retry_wait",
        lease_until: null,
        last_error: message,
        next_attempt_at: next,
        updated_at: now,
      })
      .run();
  }
}

async function releaseSeoWork(database: Database, payload: CmsSeoFillPagePayload, now: string) {
  const db = orm(database);
  await db
    .table("cms_seo_locale_work")
    .where("page_id", payload.pageId)
    .where("attempt_id", payload.attemptId)
    .where("state", "running")
    .update({ state: "queued", lease_until: null, next_attempt_at: now, updated_at: now })
    .run();
}

async function deleteSeoWork(database: Database, payload: CmsSeoFillPagePayload, locale: string) {
  const db = orm(database);
  await db
    .table("cms_seo_locale_work")
    .where("page_id", payload.pageId)
    .where("locale", locale)
    .where("attempt_id", payload.attemptId)
    .delete()
    .run();
}

async function publishFilledPageSeo(database: Database, cache: Cache, pageId: string) {
  await refreshPageSeoBundle(database, cache, pageId);
  await advancePageDocumentGeneration(cache, database);
}

async function reconcileFilledSeoWork(database: Database, cache: Cache, now: string) {
  const db = orm(database);
  const completed = `not (state = 'running' and lease_until > ?)
    and not exists (select 1 from cms_seo_locale_removals removal where removal.locale = cms_seo_locale_work.locale)
    and exists (select 1 from cms_seo_locales locale_row where locale_row.page_id = cms_seo_locale_work.page_id and locale_row.locale = cms_seo_locale_work.locale and ${copyCompleteSql})`;
  const pages = await db.table("cms_seo_locale_work")
    .selectRaw("distinct page_id")
    .whereRaw(completed)
    .orderByRaw("page_id")
    .limitRaw("?")
    .statement(now, seoLocaleFillSettings().inFlightLimit)
    .all<{ page_id: string }>();
  for (const page of pages.results) {
    const rows = await db.table("cms_seo_locale_work")
      .selectRaw("locale, attempt_id")
      .whereRaw(`page_id = ? and ${completed}`)
      .statement(page.page_id, now)
      .all<{ locale: string; attempt_id: string }>();
    if (!rows.results.length) continue;
    await publishFilledPageSeo(database, cache, page.page_id);
    for (const row of rows.results) {
      await db.table("cms_seo_locale_work")
        .deleteFrom()
        .whereRaw(`page_id = ? and locale = ? and attempt_id = ? and ${completed}`)
        .statement(page.page_id, row.locale, row.attempt_id, now)
        .run();
    }
  }
}

async function purgeRemovedSeoLocales(database: Database, now: string, cache?: Cache) {
  const deadline = new Date(Date.parse(now) - seoLocaleFillSettings().removedRetentionMs).toISOString();
  const db = orm(database);
  const removed = await db
    .table("cms_seo_locale_removals")
    .select("locale")
    .where("removed_at", "<=", deadline)
    .orderBy("locale")
    .getResult<{ locale: string }>();
  let wrote = false;
  for (const row of removed.results) {
    if (!row.locale) continue;
    const db = orm(database);
    const running = await db
      .table("cms_seo_locale_work")
      .project({ expression: expr.number(1), as: "running" })
      .where(
        expr.all(
          expr.eq(expr.col("locale"), row.locale),
          expr.eq(expr.col("state"), "running"),
          expr.gt(expr.col("lease_until"), now),
        ),
      )
      .first();
    if (running) continue;
    const dueRemoval = "exists (select 1 from cms_seo_locale_removals removal where removal.locale = ? and removal.removed_at <= ?)";
    const idleLocale = "not exists (select 1 from cms_seo_locale_work work where work.locale = ? and work.state = 'running' and work.lease_until > ?)";
    if (cache) {
      const hold = new Date(Date.parse(now) + 60_000).toISOString();
      const db = orm(database);
      await db
        .table("cms_seo_locale_work")
        .insertUsing(
          [
            "page_id",
            "locale",
            "attempt_id",
            "state",
            "attempt_count",
            "next_attempt_at",
            "updated_at",
          ],
          `select pages.page_id, ?, ?, 'queued', 1, ?, ? from (select page_id from cms_seo_locales where locale = ? union select page_id from cms_page_locales where locale = ?) pages where ${dueRemoval} and ${idleLocale} and not exists (select 1 from cms_seo_locale_work work where work.page_id = pages.page_id and work.locale = ?)`,
        )
        .statement(
          row.locale,
          crypto.randomUUID(),
          hold,
          now,
          row.locale,
          row.locale,
          row.locale,
          deadline,
          row.locale,
          now,
          row.locale,
        )
        .run();
    }
    const content = await database.batch([
      db
        .table("cms_seo_locales")
        .deleteFrom()
        .whereRaw(`locale = ? and ${dueRemoval} and ${idleLocale}`)
        .statement(row.locale, row.locale, deadline, row.locale, now),
      db
        .table("cms_page_locales")
        .deleteFrom()
        .whereRaw(`locale = ? and ${dueRemoval} and ${idleLocale}`)
        .statement(row.locale, row.locale, deadline, row.locale, now),
    ]);
    if (Number(content[0]?.rowsWritten) || Number(content[1]?.rowsWritten)) wrote = true;
    if (cache) {
      const db = orm(database);
      const pages = await db
        .table("cms_seo_locale_work")
        .selectRaw("distinct page_id")
        .whereRaw(`locale = ? and ${dueRemoval} and ${idleLocale}`)
        .statement(row.locale, row.locale, deadline, row.locale, now)
        .all<{ page_id: string }>();
      for (const page of pages.results) {
        if (!page.page_id) continue;
        await refreshPageSeoBundle(database, cache, page.page_id);
        await refreshPageLocale(database, cache, page.page_id, row.locale);
      }
      if (pages.results.some((page) => page.page_id)) {
        await advancePageDocumentGeneration(cache, database);
        wrote = true;
      }
    }
    await database.batch([
      db
        .table("cms_seo_locale_work")
        .where(
          expr.all(
            expr.eq(expr.col("locale"), row.locale),
            expr.not(
              expr.all(expr.eq(expr.col("state"), "running"), expr.gt(expr.col("lease_until"), now)),
            ),
            db
              .table("cms_seo_locale_removals")
              .as("removal")
              .project(expr.number(1))
              .where(
                expr.all(
                  expr.eq(expr.col("removal.locale"), expr.col("cms_seo_locale_work.locale")),
                  expr.lte(expr.col("removal.removed_at"), deadline),
                ),
              )
              .exists(),
          ),
        )
        .delete()
        .statement(),
      db
        .table("cms_seo_locale_removals")
        .where(
          expr.all(
            expr.eq(expr.col("locale"), row.locale),
            expr.lte(expr.col("removed_at"), deadline),
            expr.not(
              db
                .table("cms_seo_locale_work")
                .as("work")
                .project(expr.number(1))
                .where(
                  expr.all(
                    expr.eq(expr.col("work.locale"), expr.col("cms_seo_locale_removals.locale")),
                    expr.eq(expr.col("work.state"), "running"),
                    expr.gt(expr.col("work.lease_until"), now),
                  ),
                )
                .exists(),
            ),
          ),
        )
        .delete()
        .statement(),
    ]);
  }
  return wrote;
}

function textOrNull(value: string) {
  const text = value.trim();
  return text ? text : null;
}
