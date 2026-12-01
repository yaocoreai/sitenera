import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { BackgroundDefinitionManifestEntry } from "./manifest.ts";

export type PersistedBackgroundDefinitionRow = Readonly<{
  definition_kind: string;
  definition_key: string;
  revision: number;
  checksum: string;
  definition_json: string;
  status: string;
  updated_at: string;
}>;

export type ActiveBackgroundDefinitionRow = Readonly<{
  definition_kind: string;
  definition_key: string;
  revision: number;
  checksum: string;
  status: string;
}>;

export async function readBackgroundDefinitions(database: Database) {
  const db = orm(database);
  return (
    await db
      .table("queue_job_definitions")
      .select(
        "definition_kind",
        "definition_key",
        "revision",
        "checksum",
        "definition_json",
        "status",
        "updated_at",
      )
      .getResult<PersistedBackgroundDefinitionRow>()
  ).results;
}

export async function readBackgroundDefinitionVersions(database: Database, activeOnly = false) {
  const query = orm(database).table("queue_job_definitions")
    .select("definition_kind", "definition_key", "revision", "checksum", "status");
  return (await (activeOnly ? query.where("status", "active") : query)
    .getResult<ActiveBackgroundDefinitionRow>()).results;
}

export function readActiveBackgroundDefinitions(database: Database) {
  return readBackgroundDefinitionVersions(database, true);
}

export async function readActiveJobRevisionTime(database: Database, key: string, revision: number) {
  const db = orm(database);
  const row = await db
    .table("queue_job_definitions")
    .select("updated_at")
    .where("definition_kind", "job")
    .where("definition_key", key)
    .where("revision", revision)
    .where("status", "active")
    .first<{ updated_at: string }>();
  return row?.updated_at;
}

export function prepareInsertBackgroundDefinition(
  database: Database,
  item: BackgroundDefinitionManifestEntry,
  definitionJson: string,
  now: string,
) {
  const db = orm(database);
  return db
    .table("queue_job_definitions")
    .insertValues(
      [
        "definition_kind",
        "definition_key",
        "revision",
        "checksum",
        "definition_json",
        "status",
        "updated_at",
      ],
      "(?,?,?,?,?,'active',?)",
      item.kind,
      item.key,
      item.revision,
      item.checksum,
      definitionJson,
      now,
    )
    .onConflictRaw("(definition_kind,definition_key) do nothing")
    .statement();
}

export function prepareReviseBackgroundDefinition(
  database: Database,
  item: BackgroundDefinitionManifestEntry,
  previous: PersistedBackgroundDefinitionRow,
  definitionJson: string,
  now: string,
) {
  return observedBackgroundDefinition(database, previous)
    .update({
      revision: item.revision,
      checksum: item.checksum,
      definition_json: definitionJson,
      status: "active",
      updated_at: now,
    })
    .statement();
}

export function prepareRetireBackgroundDefinition(
  database: Database,
  row: PersistedBackgroundDefinitionRow,
  now: string,
) {
  return observedBackgroundDefinition(database, row)
    .update({ status: "retired", updated_at: now })
    .statement();
}

function observedBackgroundDefinition(database: Database, row: PersistedBackgroundDefinitionRow) {
  return orm(database)
    .table("queue_job_definitions")
    .where("definition_kind", row.definition_kind)
    .where("definition_key", row.definition_key)
    .where("revision", row.revision)
    .where("checksum", row.checksum)
    .where("status", row.status)
    .where("updated_at", row.updated_at);
}

export function activeScheduleRegistration(
  key: string,
  expected?: Pick<BackgroundDefinitionManifestEntry, "revision" | "checksum">,
) {
  const registration = orm().table("queue_job_definitions")
    .where("definition_kind", "schedule")
    .where("definition_key", key)
    .where("status", "active");
  const matching = expected
    ? registration.where("revision", expected.revision).where("checksum", expected.checksum)
    : registration;
  return matching.selectRaw("definition_key,revision").compile();
}

export async function assertNoUnfinishedJobsInQueue(database: Database, queueKey: string) {
  const row = await orm(database)
    .table("queue_job_records")
    .select("id")
    .where("queue_key", queueKey)
    .whereIn("status", unfinishedJobStatuses)
    .limit(1)
    .first();
  if (row) throw new Error(`Cannot retire Queue ${queueKey}; unfinished Job records remain`);
}

const unfinishedJobStatuses = [
  "recorded", "dispatch_failed", "dispatching", "dispatched",
  "running", "consume_failed", "unknown_outcome",
] as const;

export async function assertNoUnfinishedJobs(
  database: Database,
  jobKey: string,
  action: string,
  supportedPayloadVersions?: readonly number[],
) {
  const query = orm(database)
    .table("queue_job_records")
    .count("count")
    .where("job_key", jobKey)
    .whereIn("status", unfinishedJobStatuses);
  const unfinished = supportedPayloadVersions
    ? query.where(expr.not(expr.in(expr.col("payload_version"), supportedPayloadVersions)))
    : query;
  const row = await unfinished.first<{ count: number }>();
  const count = Number(row?.count ?? 0);
  if (count > 0) {
    throw new Error(
      `Cannot ${action}; ${count} unfinished Job record${count === 1 ? "" : "s"} remain`,
    );
  }
}
