import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import { increment } from "@platform/database/expression.ts";
import type { CmsAnalyticsConsentRequirement } from "@service/features/cms/contract/analytics-consent.ts";
import type { TelemetryEngine } from "@platform/telemetry/engine.ts";
import type { Cache, Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../../common/database/error.ts";
import { cmsConfigFrom, cmsSiteOwnerId, readSiteRecord } from "../cms/service.ts";
import { programTimeZone } from "../../common/time/zone.ts";
import { siteTrafficDataset } from "./dataset.ts";

const analyticsSettingsId = "default";
const analyticsSettingsCacheKey = "analytics:settings";
const analyticsSettingsCacheTtl = 300;

export type AnalyticsSettings = Readonly<{
  siteId: string;
  consent: CmsAnalyticsConsentRequirement;
  timezone: string;
  revision: number;
}>;

type StoredAnalyticsSettings = Pick<AnalyticsSettings, "consent" | "timezone" | "revision">;

export async function readAnalyticsSettings(database: Database, siteId = cmsSiteOwnerId, cache?: Cache): Promise<AnalyticsSettings> {
  if (cache) {
    const stored = parseStoredSettings(await cache.get(analyticsSettingsCacheKey));
    if (stored) return { siteId, ...stored };
  }
  const settings = await loadAnalyticsSettings(database, siteId);
  await rememberAnalyticsSettings(cache, settings);
  return settings;
}

export async function writeAnalyticsSettings(
  database: Database,
  input: Readonly<{ siteId: string; consent: CmsAnalyticsConsentRequirement; timezone: string }>,
  cache?: Cache,
) {
  const now = new Date().toISOString();
  const db = orm(database);
  const update = db
    .table("analytics_settings")
    .where("id", analyticsSettingsId)
    .update({
      consent: input.consent,
      timezone: input.timezone,
      revision: increment("revision", 1),
      updated_at: now,
    })
    .statement();
  const updated = await update.run();
  if (Number(updated.rowsWritten) === 0) {
    try {
      const db = orm(database);
      await db
        .table("analytics_settings")
        .insert({
          id: analyticsSettingsId,
          consent: input.consent,
          timezone: input.timezone,
          revision: 1,
          created_at: now,
          updated_at: now,
        })
        .run();
    } catch (error) {
      if (!isDatabaseConstraintError(error, "unique")) throw error;
      await update.run();
    }
  }
  const saved = await loadAnalyticsSettings(database, input.siteId);
  await rememberAnalyticsSettings(cache, saved);
  return saved;
}

async function loadAnalyticsSettings(database: Database, siteId: string): Promise<AnalyticsSettings> {
  const db = orm(database);
  const row = await db
    .table("analytics_settings")
    .select("id", "consent", "timezone", "revision")
    .where("id", analyticsSettingsId)
    .first<{ id: string; consent: string; timezone: string; revision: number }>();
  if (!row) return { siteId, consent: "required", timezone: programTimeZone, revision: 0 };
  return {
    siteId,
    consent: row.consent === "exempt" ? "exempt" : "required",
    timezone: row.timezone || programTimeZone,
    revision: row.revision,
  };
}

async function rememberAnalyticsSettings(cache: Cache | undefined, settings: AnalyticsSettings) {
  if (!cache) return;
  const stored = { consent: settings.consent, timezone: settings.timezone, revision: settings.revision } satisfies StoredAnalyticsSettings;
  await cache.put(analyticsSettingsCacheKey, JSON.stringify(stored), { expirationTtl: analyticsSettingsCacheTtl });
}

function parseStoredSettings(raw: string | null): StoredAnalyticsSettings | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<StoredAnalyticsSettings>;
    if ((value.consent !== "required" && value.consent !== "exempt") || typeof value.timezone !== "string" || typeof value.revision !== "number") return undefined;
    return { consent: value.consent, timezone: value.timezone || programTimeZone, revision: value.revision };
  } catch {
    return undefined;
  }
}

export async function deleteAnalyticsSiteIndex(telemetry: TelemetryEngine, _siteId: string) {
  await telemetry.deleteIndex(siteTrafficDataset, cmsSiteOwnerId);
}

export function removeAnalyticsSiteStatements(
  database: Database,
  _siteId?: string,
  condition?: Readonly<{ sql: string; bindings: readonly unknown[] }>,
): readonly DatabaseStatement[] {
  const predicate = condition ? ` where (${condition.sql})` : "";
  const bindings = [...(condition?.bindings ?? [])];
  const db = orm(database);
  return [
    db
      .table(fromExpression(`analytics_rollups${predicate}`))
      .deleteFrom()
      .statement(...bindings),
    db
      .table(fromExpression(`analytics_settings${predicate}`))
      .deleteFrom()
      .statement(...bindings),
  ];
}

export async function listAnalyticsSites(database: Database) {
  const site = await readSiteRecord(cmsConfigFrom(database));
  if (!site) return [];
  const db = orm(database);
  const row = await db
    .table("analytics_settings")
    .select("timezone")
    .where("id", analyticsSettingsId)
    .first<{ timezone: string }>();
  return [{
    siteId: cmsSiteOwnerId,
    timezone: row?.timezone || programTimeZone,
  }];
}
