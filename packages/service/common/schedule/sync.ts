import { orm } from "@platform/database/builder.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import {
  assertNoUnfinishedJobs,
  assertNoUnfinishedJobsInQueue,
  activeScheduleRegistration,
  prepareInsertBackgroundDefinition,
  prepareRetireBackgroundDefinition,
  prepareReviseBackgroundDefinition,
  readActiveBackgroundDefinitions,
  readBackgroundDefinitionVersions,
  readBackgroundDefinitions,
  type PersistedBackgroundDefinitionRow,
} from "../queue/service.ts";
import {
  loadBackgroundDefinitions,
  type BackgroundDefinitions,
} from "../queue/service.ts";
import { normalizeTimestamp } from "../queue/service.ts";
import { registeredBackgroundCatalog } from "../queue/registration.ts";
import { assertNoUnfinishedEventDeliveries } from "../event/service.ts";
import {
  createBackgroundDefinitionManifest,
  type BackgroundDefinitionManifestEntry,
} from "../queue/service.ts";

function loadAppBackgroundDefinitions(registered = registeredBackgroundCatalog()) {
  return loadBackgroundDefinitions({
    queues: registered.queues,
    modules: registered.modules,
  });
}

export type BackgroundDefinitionSyncResult = Readonly<{
  active: number;
  created: number;
  updated: number;
  retired: number;
  schedules: number;
}>;

export type ScheduleCronTiming = Readonly<{
  intervalSeconds: number;
  anchorAt: string;
  nextRunAt: string;
}>;

type PersistedScheduleRow = Readonly<{
  schedule_key: string;
  revision: number;
  enabled: number;
  paused: number;
  next_run_at: string;
}>;

const appManifests = new WeakMap<object, Promise<readonly BackgroundDefinitionManifestEntry[]>>();

function readAppManifest() {
  const registered = registeredBackgroundCatalog();
  let pending = appManifests.get(registered);
  if (!pending) {
    pending = loadAppBackgroundDefinitions(registered)
      .then(createBackgroundDefinitionManifest);
    appManifests.set(registered, pending);
    void pending.catch(() => appManifests.delete(registered));
  }
  return pending;
}

export function isBackgroundDefinitionDrift(error: unknown): error is Error {
  return (
    error instanceof Error &&
    (error.message.startsWith("Job Definition revision decreased:") ||
      error.message.startsWith("Job Definition checksum changed without revision:") ||
      error.message.startsWith("Active Background Definition is missing locally:"))
  );
}

export function isMissingRelationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    /no such table/i.test(error.message) ||
    /relation ["'].+["'] does not exist/i.test(error.message) ||
    /table ["'`].+["'`] doesn't exist/i.test(error.message) ||
    /table .+ doesn't exist/i.test(error.message)
  );
}

export async function findBackgroundDefinitionDrift(
  database: Database,
): Promise<string | undefined> {
  let rows: Awaited<ReturnType<typeof readBackgroundDefinitionVersions>>;
  try {
    rows = await readBackgroundDefinitionVersions(database);
  } catch (error) {
    if (isMissingRelationError(error)) return undefined;
    throw error;
  }
  const manifest = await readAppManifest();
  const existing = new Map(
    rows.map((row) => [`${row.definition_kind}:${row.definition_key}`, row]),
  );
  for (const item of manifest) {
    const identity = `${item.kind}:${item.key}`;
    const current = existing.get(identity);
    if (!current) continue;
    existing.delete(identity);
    if (Number(current.revision) > item.revision) {
      return `Job Definition revision decreased: ${identity}`;
    }
    if (
      Number(current.revision) === item.revision &&
      String(current.checksum) !== item.checksum
    ) {
      return `Job Definition checksum changed without revision: ${identity}@${item.revision}`;
    }
  }
  for (const [identity, row] of existing) {
    if (row.status === "active")
      return `Active Background Definition is missing locally: ${identity}`;
  }
  return undefined;
}

export async function syncBackgroundDefinitions(
  database: Database,
  options: Readonly<{
    definitions?: BackgroundDefinitions;
    manifest?: readonly BackgroundDefinitionManifestEntry[];
    now?: string;
    retireMissing?: boolean;
  }> = {},
): Promise<BackgroundDefinitionSyncResult> {
  const now = normalizeTimestamp(
    options.now ?? new Date().toISOString(),
    "Background definition sync time",
  );
  const manifest =
    options.manifest ??
    (await createBackgroundDefinitionManifest(
      options.definitions ?? (await loadAppBackgroundDefinitions()),
    ));
  const totals = { created: 0, updated: 0, retired: 0 };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await syncBackgroundDefinitionsPass(
      database, manifest, now, options.retireMissing ?? true, totals,
    );
    if (result) return { ...result, ...totals };
  }
  throw new Error("Background definitions changed repeatedly during synchronization");
}

type DefinitionChanges = { created: number; updated: number; retired: number };

async function syncBackgroundDefinitionsPass(
  database: Database,
  manifest: readonly BackgroundDefinitionManifestEntry[],
  now: string,
  retireMissing: boolean,
  totals: DefinitionChanges,
) {
  const existingRows = await readBackgroundDefinitions(database);
  const existing = new Map(
    existingRows.map((row) => [
      `${row.definition_kind}:${row.definition_key}`,
      row,
    ]),
  );
  const changes: Array<{ kind: keyof DefinitionChanges; statement: DatabaseStatement }> = [];
  let active = manifest.length;
  const schedules: BackgroundDefinitionManifestEntry[] = [];

  for (const item of manifest) {
    const identity = `${item.kind}:${item.key}`;
    const current = existing.get(identity);
    if (current && Number(current.revision) > item.revision) {
      throw new Error(`Job Definition revision decreased: ${identity}`);
    }
    if (
      current &&
      Number(current.revision) === item.revision &&
      String(current.checksum) !== item.checksum
    ) {
      throw new Error(
        `Job Definition checksum changed without revision: ${identity}@${item.revision}`,
      );
    }
    if (!retireMissing && current?.status === "retired") {
      active -= 1;
      continue;
    }
    if (item.kind === "schedule") schedules.push(item);
    if (current && (item.kind === "job" || item.kind === "event")) {
      await guardPayloadVersionChange(database, item, current);
    }
    if (current?.status === "active" && item.kind === "subscriber" &&
        parseDefinition(current)?.eventKey !== item.definition.eventKey) {
      await assertNoUnfinishedEventDeliveries(database, "subscriber", item.key);
    }
    const definitionJson = JSON.stringify(item.definition);
    if (!current) {
      changes.push({
        kind: "created",
        statement: prepareInsertBackgroundDefinition(database, item, definitionJson, now),
      });
    } else if (
      Number(current.revision) !== item.revision ||
      String(current.checksum) !== item.checksum ||
      current.status !== "active"
    ) {
      changes.push({
        kind: "updated",
        statement: prepareReviseBackgroundDefinition(database, item, current, definitionJson, now),
      });
    }
    existing.delete(identity);
  }

  for (const row of retireMissing ? existing.values() : []) {
    if (row.status === "retired") continue;
    if (row.definition_kind === "job") {
      await assertNoUnfinishedJobs(
        database,
        String(row.definition_key),
        `retire Job Definition job:${row.definition_key}`,
      );
    }
    if (row.definition_kind === "queue")
      await assertNoUnfinishedJobsInQueue(database, row.definition_key);
    if (row.definition_kind === "event" || row.definition_kind === "subscriber" || row.definition_kind === "queue")
      await assertNoUnfinishedEventDeliveries(database, row.definition_kind, row.definition_key);
    changes.push({ kind: "retired", statement: prepareRetireBackgroundDefinition(database, row, now) });
  }

  const scheduleStatements = await buildScheduleProjectionStatements(
    database,
    schedules,
    now,
    retireMissing,
  );
  const statements = [...changes.map(({ statement }) => statement), ...scheduleStatements];
  if (statements.length > 0) {
    const results = await database.batch(statements);
    let conflict = false;
    changes.forEach(({ kind }, index) => {
      if (Number(results[index]?.rowsWritten) > 0) totals[kind] += 1;
      else conflict = true;
    });
    if (conflict) return undefined;
  }

  return { active, schedules: schedules.length };
}

export async function auditBackgroundDefinitions(
  database: Database,
  options: Readonly<{
    definitions?: BackgroundDefinitions;
    manifest?: readonly BackgroundDefinitionManifestEntry[];
  }> = {},
): Promise<Readonly<{ active: number; status: "ok" }>> {
  const manifest =
    options.manifest ??
    (await createBackgroundDefinitionManifest(
      options.definitions ?? (await loadAppBackgroundDefinitions()),
    ));
  const rows = await readActiveBackgroundDefinitions(database);
  const actual = new Map(
    rows.map((row) => [`${row.definition_kind}:${row.definition_key}`, row]),
  );
  const drift: string[] = [];
  for (const item of manifest) {
    const identity = `${item.kind}:${item.key}`;
    const row = actual.get(identity);
    if (!row) drift.push(`${identity}:missing`);
    else if (
      Number(row.revision) !== item.revision ||
      String(row.checksum) !== item.checksum
    ) {
      drift.push(`${identity}:drift`);
    }
    actual.delete(identity);
  }
  drift.push(...[...actual.keys()].map((identity) => `${identity}:unexpected`));

  const db = orm(database);
  const schedules = new Map(
    (
      await db
        .table("schedule_definitions")
        .select("schedule_key", "revision", "enabled", "paused")
        .getResult<{ schedule_key: string; revision: number; enabled: number; paused: number }>()
    ).results.map((row) => [String(row.schedule_key), row]),
  );
  for (const item of manifest.filter((entry) => entry.kind === "schedule")) {
    const row = schedules.get(item.key);
    if (
      !row ||
      Number(row.revision) !== item.revision ||
      Number(row.enabled) !== (Number(row.paused) === 1 ? 0 : 1)
    ) {
      drift.push(`schedule-projection:${item.key}:drift`);
    }
    schedules.delete(item.key);
  }
  for (const [key, row] of schedules) {
    if (Number(row.enabled) === 1) {
      drift.push(`schedule-projection:${key}:unexpected`);
    }
  }
  if (drift.length) {
    throw new Error(`Job Definition audit failed: ${drift.join(", ")}`);
  }
  return { active: manifest.length, status: "ok" };
}

export function computeScheduleCronTiming(
  cron: string,
  now: string,
): ScheduleCronTiming {
  const instant = new Date(now);
  const normalizedCron = cron === "* * * * *" ? "*/1 * * * *" : cron;
  const interval = /^\*\/(\d{1,2}) \* \* \* \*$/.exec(normalizedCron);
  if (interval) {
    const minutes = Number(interval[1]);
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 59) {
      throw new Error(`Unsupported Schedule cron: ${cron}`);
    }
    const intervalSeconds = minutes * 60;
    const anchorMs =
      Math.floor(instant.getTime() / 1_000 / intervalSeconds) *
      intervalSeconds *
      1_000;
    return {
      intervalSeconds,
      anchorAt: new Date(anchorMs).toISOString(),
      nextRunAt: new Date(anchorMs + intervalSeconds * 1_000).toISOString(),
    };
  }
  const hourly = /^(\d{1,2}) \* \* \* \*$/.exec(cron);
  if (hourly) {
    const minute = Number(hourly[1]);
    if (minute > 59) throw new Error(`Unsupported Schedule cron: ${cron}`);
    const next = new Date(
      Date.UTC(
        instant.getUTCFullYear(),
        instant.getUTCMonth(),
        instant.getUTCDate(),
        instant.getUTCHours(),
        minute,
      ),
    );
    if (next.getTime() <= instant.getTime()) {
      next.setUTCHours(next.getUTCHours() + 1);
    }
    return {
      intervalSeconds: 3_600,
      anchorAt: new Date(next.getTime() - 3_600_000).toISOString(),
      nextRunAt: next.toISOString(),
    };
  }
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(cron);
  if (daily) {
    const minute = Number(daily[1]);
    const hour = Number(daily[2]);
    if (minute > 59 || hour > 23) {
      throw new Error(`Unsupported Schedule cron: ${cron}`);
    }
    const next = new Date(
      Date.UTC(
        instant.getUTCFullYear(),
        instant.getUTCMonth(),
        instant.getUTCDate(),
        hour,
        minute,
      ),
    );
    if (next.getTime() <= instant.getTime()) {
      next.setUTCDate(next.getUTCDate() + 1);
    }
    return {
      intervalSeconds: 86_400,
      anchorAt: new Date(next.getTime() - 86_400_000).toISOString(),
      nextRunAt: next.toISOString(),
    };
  }
  throw new Error(`Unsupported Schedule cron: ${cron}`);
}

async function buildScheduleProjectionStatements(
  database: Database,
  schedules: readonly BackgroundDefinitionManifestEntry[],
  now: string,
  retireMissing: boolean,
): Promise<DatabaseStatement[]> {
  const db = orm(database);
  const existingRows = (
    await db
      .table("schedule_definitions")
      .select("schedule_key", "revision", "enabled", "paused", "next_run_at")
      .getResult<PersistedScheduleRow>()
  ).results;
  const existing = new Map(
    existingRows.map((row) => [String(row.schedule_key), row]),
  );
  const active = new Set(schedules.map((item) => item.key));
  const statements: DatabaseStatement[] = [];

  for (const item of schedules) {
    const registration = activeScheduleRegistration(item.key, item);
    const timing = computeScheduleCronTiming(
      String(item.definition.cron),
      now,
    );
    const current = existing.get(item.key);
    if (!current) {
      const db = orm(database);
      statements.push(
        db
          .table("schedule_definitions")
          .insertUsing(
            [
              "schedule_key",
              "revision",
              "enabled",
              "interval_seconds",
              "anchor_at",
              "next_run_at",
              "last_scheduled_at",
              "updated_at",
            ],
            `select registered.definition_key,registered.revision,1,(? + 0),?,?,null,? from (${registration.sql}) registered where 1=1`,
          )
          .onConflictRaw(
            `(schedule_key) do update set next_run_at=case when schedule_definitions.revision>excluded.revision then schedule_definitions.next_run_at when schedule_definitions.revision=excluded.revision and schedule_definitions.enabled=1 and ${readablePersistedInstantSql("schedule_definitions.next_run_at")} then schedule_definitions.next_run_at else excluded.next_run_at end,revision=case when excluded.revision>=schedule_definitions.revision then excluded.revision else schedule_definitions.revision end,enabled=case when excluded.revision>=schedule_definitions.revision then 1-schedule_definitions.paused else schedule_definitions.enabled end,interval_seconds=case when excluded.revision>=schedule_definitions.revision then excluded.interval_seconds else schedule_definitions.interval_seconds end,anchor_at=case when excluded.revision>=schedule_definitions.revision then excluded.anchor_at else schedule_definitions.anchor_at end,updated_at=case when excluded.revision>=schedule_definitions.revision then excluded.updated_at else schedule_definitions.updated_at end`,
          )
          .statement(
            timing.intervalSeconds,
            timing.anchorAt,
            timing.nextRunAt,
            now,
            ...registration.bindings,
          ),
      );
    } else {
      const revisionUnchanged = Number(current.revision) === item.revision;
      const nextRunValid = isReadablePersistedInstant(String(current.next_run_at));
      if (revisionUnchanged && Number(current.enabled) === (Number(current.paused) === 1 ? 0 : 1) && nextRunValid) continue;
      const db = orm(database);
      statements.push(
        db
          .table("schedule_definitions")
          .updateRaw(
            `next_run_at=case when revision>? then next_run_at when revision=? and enabled=1 and ${readablePersistedInstantSql("next_run_at")} then next_run_at else ? end,revision=case when ?>=revision then ? else revision end,enabled=case when ?>=revision then 1-paused else enabled end,interval_seconds=case when ?>=revision then ? else interval_seconds end,anchor_at=case when ?>=revision then ? else anchor_at end,updated_at=case when ?>=revision then ? else updated_at end`,
          )
          .whereRaw(`schedule_key=? and exists (${registration.sql})`)
          .statement(
            item.revision,
            item.revision,
            timing.nextRunAt,
            item.revision,
            item.revision,
            item.revision,
            item.revision,
            timing.intervalSeconds,
            item.revision,
            timing.anchorAt,
            item.revision,
            now,
            item.key,
            ...registration.bindings,
          ),
      );
    }
  }

  for (const row of existingRows) {
    if (retireMissing && Number(row.enabled) === 1 && !active.has(String(row.schedule_key))) {
      const db = orm(database);
      const registration = activeScheduleRegistration(row.schedule_key);
      statements.push(
        db
          .table("schedule_definitions")
          .where("schedule_key", row.schedule_key)
          .where("revision", row.revision)
          .updateRaw("enabled=0,updated_at=?", now)
          .whereRaw(`not exists (${registration.sql})`, ...registration.bindings)
          .statement(),
      );
    }
  }

  return statements;
}

function readablePersistedInstantSql(column: string) {
  const textAt = (start: number, length: number, expected: string) =>
    "substr(" + column + "," + String(start) + "," + String(length) + ")='" + expected + "'";
  const rangeAt = (start: number, low: string, high: string) =>
    "substr(" + column + "," + String(start) + ",2) between '" + low + "' and '" + high + "'";
  const digitAt = (start: number) =>
    "substr(" + column + "," + String(start) + ",1) between '0' and '9'";
  return [
    "length(" + column + ")=24",
    textAt(5, 1, "-"),
    textAt(8, 1, "-"),
    textAt(11, 1, "T"),
    textAt(14, 1, ":"),
    textAt(17, 1, ":"),
    textAt(20, 1, "."),
    textAt(24, 1, "Z"),
    rangeAt(6, "01", "12"),
    rangeAt(9, "01", "31"),
    rangeAt(12, "00", "23"),
    rangeAt(15, "00", "59"),
    rangeAt(18, "00", "59"),
    ...[1, 2, 3, 4, 6, 7, 9, 10, 12, 13, 15, 16, 18, 19, 21, 22, 23].map(digitAt),
  ].join(" and ");
}

export function isReadablePersistedInstant(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return false;
  }
  const month = value.slice(5, 7);
  const day = value.slice(8, 10);
  const hour = value.slice(11, 13);
  const minute = value.slice(14, 16);
  const second = value.slice(17, 19);
  if (
    month < "01" ||
    month > "12" ||
    day < "01" ||
    day > "31" ||
    hour < "00" ||
    hour > "23" ||
    minute < "00" ||
    minute > "59" ||
    second < "00" ||
    second > "59"
  ) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

async function guardPayloadVersionChange(
  database: Database,
  item: BackgroundDefinitionManifestEntry,
  current: PersistedBackgroundDefinitionRow,
) {
  const previous = parseDefinition(current);
  const versionField = item.kind === "event" ? "version" : "payloadVersion";
  const before = Number(previous?.[versionField]);
  const after = Number(item.definition[versionField]);
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after)) return;
  const previousCompatible = Array.isArray(previous?.compatiblePayloadVersions)
    ? previous.compatiblePayloadVersions
    : [];
  const nextCompatible = Array.isArray(item.definition.compatiblePayloadVersions)
    ? item.definition.compatiblePayloadVersions
    : [];
  const supportedVersions = [after, ...nextCompatible];
  if (before === after && previousCompatible.every((version) => supportedVersions.includes(version)))
    return;
  if (item.kind === "event") {
    await assertNoUnfinishedEventDeliveries(database, "event", item.key, supportedVersions);
    return;
  }
  await assertNoUnfinishedJobs(
    database,
    item.key,
    `change supported payload versions for Job Definition job:${item.key}`,
    supportedVersions,
  );
}

function parseDefinition(
  row: PersistedBackgroundDefinitionRow,
): Record<string, unknown> | undefined {
  try {
    return typeof row.definition_json === "string"
      ? (JSON.parse(row.definition_json) as Record<string, unknown>)
      : (row.definition_json as unknown as Record<string, unknown>);
  } catch (error) {
    throw new Error(
      `Invalid persisted Background Definition JSON: ${row.definition_kind}:${row.definition_key}`,
      { cause: error },
    );
  }
}
