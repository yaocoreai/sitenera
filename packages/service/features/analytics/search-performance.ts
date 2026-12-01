import type { Config } from "../../common/config/contracts.ts";
import { loadSearchSettings, commitSearchSync, savedSearchCredentialError } from "./search-config.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { CryptoService } from "../../common/crypto/contracts.ts";
import { discoverKeywords, googleToken, latestFinalSearchDay, queryKeywords, type GoogleAccount, type SearchMetric } from "./search-console.ts";

export const accountPurpose = "analytics.search-console";
export function shiftDay(day: string, offset: number) {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function reportEnd(now = new Date()) {
  const pacificDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return shiftDay(pacificDay, -1);
}

export async function readSearchReport(db: Database, config: Config) {
  const row = await loadSearchSettings(config);
  const to = row?.throughDay ?? reportEnd();
  const from = shiftDay(to, -27);
  const settings = row?.settings;
  const queries = orm(db);
  const daily = settings ? (await queries
    .table("analytics_search_days")
    .select("day", "keyword", "clicks", "impressions", "position")
    .where("scope_id", settings.scopeId)
    .where("day", ">=", from)
    .where("day", "<=", to)
    .orderBy("day", "desc")
    .orderBy("keyword")
    .getResult<SearchMetric>()).results : [];
  return { property: settings?.property ?? "", country: settings?.country ?? "", device: settings?.device ?? "",
    configured: Boolean(settings?.encryptedAccount), keywords: settings?.keywords ?? [], revision: row?.revision ?? 0,
    syncedAt: row?.syncedAt ?? null, error: row?.error ?? null, from, to, daily };
}

export async function syncSearchReport(db: Database, config: Config, secrets: CryptoService, signal?: AbortSignal) {
  const row = await loadSearchSettings(config);
  if (!row?.settings.encryptedAccount) return;
  const { settings } = row;
  const requestedEnd = reportEnd();
  let phase = "stored credentials";
  try {
    const account: GoogleAccount = JSON.parse(await secrets.decrypt(settings.encryptedAccount, accountPurpose));
    phase = "Google API";
    const token = await googleToken(account, signal);
    const end = await latestFinalSearchDay(settings, token, shiftDay(requestedEnd, -27), requestedEnd, signal);
    if (!end) {
      signal?.throwIfAborted();
      phase = "saving the report";
      await commitSearchSync(db, config, row, {
        throughDay: row.throughDay, syncedAt: row.syncedAt, error: null,
      }, []);
      return;
    }
    const earliest = shiftDay(end, -27);
    const discovered = await discoverKeywords(settings, token, earliest, end, signal);
    const keywords = [...new Set([...settings.keywords, ...discovered])];
    const statements: DatabaseStatement[] = [
      orm(db).table("analytics_search_days")
        .where("scope_id", settings.scopeId).where("day", ">=", earliest).where("day", "<=", end)
        .delete().statement(),
    ];
    for (let i = 0; i < keywords.length; i += 10) {
      const words = keywords.slice(i, i + 10);
      const metrics = await queryKeywords(settings, words, token, earliest, end, signal);
      statements.push(...metricInserts(db, settings.scopeId, metrics));
    }
    signal?.throwIfAborted();
    phase = "saving the report";
    await commitSearchSync(db, config, row, {
      throughDay: end, syncedAt: new Date().toISOString(), error: null,
    }, statements);
  } catch (error) {
    const message = phase === "stored credentials" ? savedSearchCredentialError("Google", error)
      : error instanceof Error && error.message.startsWith("Google ")
      ? error.message : `Search Console sync failed during ${phase}.`;
    await commitSearchSync(db, config, row, {
      throughDay: row.throughDay, syncedAt: row.syncedAt, error: message,
    }, []);
    throw new Error(message);
  }
}

export function metricInserts(db: Database, scopeId: string, metrics: SearchMetric[]) {
  const statements: DatabaseStatement[] = [];
  for (let i = 0; i < metrics.length; i += 15) {
    const page = metrics.slice(i, i + 15);
    const values = page.flatMap(m => [scopeId, m.day, m.keyword, m.clicks, m.impressions, m.position]);
    const queries = orm(db);
    statements.push(queries
      .table("analytics_search_days")
      .insertValues(
        ["scope_id", "day", "keyword", "clicks", "impressions", "position"],
        page.map(() => "(?,?,?,?,?,?)").join(","),
      )
      .statement(...values));
  }
  return statements;
}
