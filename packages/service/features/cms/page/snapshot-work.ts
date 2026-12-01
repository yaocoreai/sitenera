import type { Cache, Database } from "@platform/capability/contracts.ts";
import { isStaleConfigError, readConfigPrefixPage } from "../../../common/config/service.ts";
import { cmsConfigFrom } from "../site/document.ts";
import type { ConfigRecord } from "../../../common/config/contracts.ts";

const prefix = "cms.site.page-snapshot-work.";
type Work = { pageId: string; locale?: string; token: string; kind?: "seo" };

function workKey(pageId: string, locale?: string) {
  return prefix + pageId + (locale ? "." + locale : "");
}

export async function preparePageSnapshotWork(database: Database, pageId: string, locale?: string, kind?: Work["kind"]) {
  const token = crypto.randomUUID();
  const key = kind ? `${prefix}${kind}.${pageId}${locale ? `.${locale}` : ""}` : workKey(pageId, locale);
  const plan = await cmsConfigFrom(database).prepareSet(key, { value: { pageId, token, ...(locale ? { locale } : {}), ...(kind ? { kind } : {}) } });
  return { ...plan, marker: appliedKey(token) };
}

function appliedKey(token: string) {
  return `public-page-snapshot-applied:${token}`;
}

export async function pageSnapshotWorkMarker(database: Database, pageId: string, locale?: string) {
  const entry = await cmsConfigFrom(database).get(workKey(pageId, locale));
  const token = (entry?.value as Work | undefined)?.token;
  return token ? appliedKey(token) : undefined;
}

export async function markPageSnapshotWorkApplied(cache: Cache, marker: string | undefined) {
  if (marker) await cache.put(marker, "1", { expirationTtl: 86_400 });
}

export async function* unappliedPageSnapshotWork(database: Database, cache: Cache) {
  const pageSize = 100;
  let afterKey: string | undefined;
  for (;;) {
    const rows = await readConfigPrefixPage(database, prefix, pageSize + 1, afterKey);
    const batch = rows.slice(0, pageSize);
    const work = batch.map(pageSnapshotWork).filter(item => item !== undefined);
    const tokens = work.flatMap(item => item.token ? [item.token] : []);
    const markers = tokens.length ? await cache.getMany(tokens.map(appliedKey)) : [];
    const applied = new Set(tokens.filter((_, index) => markers[index] === "1"));
    yield* work.filter(item => !applied.has(item.token));
    if (rows.length <= pageSize) return;
    afterKey = batch.at(-1)!.key;
  }
}

function pageSnapshotWork(record: ConfigRecord) {
  const work = record.value as Work | undefined;
  return work?.pageId ? work : undefined;
}

async function isPageSnapshotWorkApplied(cache: Cache, token: string) {
  return token ? await cache.get(appliedKey(token)) === "1" : false;
}

export async function markSnapshotWorkReplayed(cache: Cache, token: string) {
  await markPageSnapshotWorkApplied(cache, token ? appliedKey(token) : undefined);
}

export async function rebuildPendingPageSnapshots(database: Database, cache: Cache, build: (work: Work, applied: boolean) => Promise<void>) {
  const config = cmsConfigFrom(database);
  const pending = await config.list({ keyPrefix: prefix, page: 1, pageSize: 6 });
  const failures: unknown[] = [];
  for (const record of pending.items) {
    const work = pageSnapshotWork(record);
    if (!work) continue;
    try {
      const applied = await isPageSnapshotWorkApplied(cache, work.token);
      await build(work, applied);
      const latest = await config.get(record.key);
      if (!latest || (latest.value as Work).token !== work.token) continue;
      const plan = await config.prepareDelete(record.key, undefined, record.version);
      await plan.complete(await database.batch(plan.statements));
    } catch (error) {
      if (!isStaleConfigError(error)) failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Page snapshot publication failed");
}
