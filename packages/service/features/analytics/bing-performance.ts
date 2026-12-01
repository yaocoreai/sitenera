import type { Config } from "../../common/config/contracts.ts";
import { loadSearchSettings, commitSearchSync, loadBingConnection, savedSearchCredentialError } from "./search-config.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { CryptoService } from "../../common/crypto/contracts.ts";
import type { SearchMetric } from "./search-console.ts";
import { metricInserts, reportEnd, shiftDay } from "./search-performance.ts";
import { bingMetrics } from "./bing-webmaster.ts";

export const bingKeyPurpose = "analytics.bing-webmaster";
export async function readBingReport(db: Database, config: Config) {
  const row = await loadBingConnection(config);
  const keywords = (await loadSearchSettings(config))?.settings.keywords ?? [];
  const to = row?.throughDay ?? shiftDay(reportEnd(row?.syncedAt ? new Date(row.syncedAt) : undefined), 1);
  const from = shiftDay(to, -27);
  const queries = orm(db);
  const weekly = row ? (await queries
    .table("analytics_search_days")
    .select("day", "keyword", "clicks", "impressions", "position")
    .where("scope_id", row.settings.scopeId)
    .where("day", ">=", from)
    .where("day", "<=", to)
    .orderBy("day", "desc")
    .orderBy("keyword")
    .getResult<SearchMetric>()).results : [];
  return { site: row?.settings.site ?? "", configured: Boolean(row?.settings.encryptedKey), revision: row?.revision ?? 0,
    syncedAt: row?.syncedAt ?? null, error: row?.error ?? null, from, to, weekly };
}

export async function syncBingReport(db: Database, config: Config, secrets: CryptoService, signal?: AbortSignal) {
  const row = await loadBingConnection(config);
  if (!row) return;
  let phase = "stored credentials";
  try {
    const key = await secrets.decrypt(row.settings.encryptedKey, bingKeyPurpose);
    phase = "Bing API";
    const { dates, metrics } = await bingMetrics(row.settings.site, key, signal);
    const to = shiftDay(reportEnd(), 1);
    const from = shiftDay(to, -27);
    const statements = [...dates].filter(day => day >= from && day <= to).map(day =>
      orm(db)
        .table("analytics_search_days")
        .where("scope_id", row.settings.scopeId)
        .where("day", day)
        .delete()
        .statement());
    statements.push(...metricInserts(db, row.settings.scopeId, metrics.filter(m => m.day >= from && m.day <= to)));
    signal?.throwIfAborted();
    phase = "saving the report";
    await commitSearchSync(db, config, row, {
      throughDay: to, syncedAt: new Date().toISOString(), error: null,
    }, statements);
  } catch (error) {
    const message = phase === "stored credentials" ? savedSearchCredentialError("Bing", error)
      : error instanceof Error && /^Bing Webmaster query failed \(HTTP \d{3}\)\.$/.test(error.message)
      ? error.message : `Bing Webmaster sync failed during ${phase}.`;
    await commitSearchSync(db, config, row, {
      throughDay: row.throughDay, syncedAt: row.syncedAt, error: message,
    }, []);
    throw new Error(message);
  }
}

