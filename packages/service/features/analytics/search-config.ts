import type { SerpSettings } from "./serp/config.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Config } from "../../common/config/contracts.ts";
import { isStaleConfigError, prepareConfigVersionGuard } from "../../common/config/service.ts";
import type { RequestContext } from "../../common/route/controller.ts";
import type { SearchSettings } from "./search-console.ts";

export const googleConfigKey = "analytics.search.google";
export const bingConfigKey = "analytics.search.bing";

export function savedSearchCredentialError(provider: "Google" | "Bing", error: unknown) {
  if (error instanceof DOMException && error.name === "OperationError") {
    return `${provider} saved credentials could not be decrypted with the current application key. Reconnect this provider.`;
  }
  if (error instanceof Error && /^APP_KEY (?:is not configured|must contain at least 32 bytes)$/.test(error.message)) {
    return `${provider} saved credentials cannot be read because the application key is unavailable or invalid.`;
  }
  return `${provider} saved credentials could not be read. Reconnect this provider.`;
}

type BingSettings = { site: string; encryptedKey: string; scopeId: string };
type SyncState = { scopeId?: string; revision: number; syncedAt: string | null; throughDay: string | null; error: string | null };

async function readConnection<T extends { scopeId: string }>(config: Config, key: string) {
  const [record, status] = await config.getMany([key, key + ".sync"]);
  if (!record) return undefined;
  const saved = status?.value as SyncState | undefined;
  const settings = record.value as T;
  const state = saved && (saved.revision === record.version || saved.scopeId === settings.scopeId) ? saved : undefined;
  return {
    settings, revision: record.version, key, statusVersion: status?.version ?? 0,
    syncedAt: state?.syncedAt ?? null, throughDay: state?.throughDay ?? null, error: state?.revision === record.version ? state.error : null,
  };
}

export function loadSearchSettings(config: Config) {
  return readConnection<SearchSettings>(config, googleConfigKey);
}

export function loadBingConnection(config: Config) {
  return readConnection<BingSettings>(config, bingConfigKey);
}

export async function writeSettings(ctx: RequestContext, key: string, settings: SearchSettings | BingSettings | SerpSettings, revision: number) {
  const config = await ctx.app.config();
  const db = await ctx.app.database();
  try {
    const plan = await config.prepareSet(key, { value: settings, visibility: "private" }, "admin", revision);
    await plan.complete(await db.batch(plan.statements));
  } catch (error) {
    if (isStaleConfigError(error)) ctx.fail(409, "search_conflict", "Settings changed. Reload the page.");
    throw error;
  }
}

export async function commitSearchSync(
  db: Database, config: Config,
  row: { key: string; revision: number; statusVersion: number; settings: { scopeId: string } },
  state: Omit<SyncState, "revision" | "scopeId">, metrics: DatabaseStatement[],
) {
  try {
    const plan = await config.prepareSet(row.key + ".sync", {
      value: { ...state, scopeId: row.settings.scopeId, revision: row.revision }, visibility: "private",
    }, "analytics", row.statusVersion);
    const statements = [
      prepareConfigVersionGuard(db, row.key, row.revision),
      prepareConfigVersionGuard(db, row.key + ".sync", row.statusVersion),
    ];
    const offset = statements.length + metrics.length;
    const result = await db.batch([...statements, ...metrics, ...plan.statements]);
    await plan.complete(result.slice(offset));
  } catch (error) {
    if (!isStaleConfigError(error)) throw error;
  }
}
