import type { ColumnType, TableDefinition } from "@platform/database/definition.ts";
import { maintenanceEndpointMenu } from "../maintenance/plan.ts";

export const SYNC_ENDPOINTS = [
  "local:standalone",
  "local:container",
  "local:cloudflare",
  "remote:standalone",
  "remote:container",
  "remote:cloudflare",
] as const;

export const SYNC_OPTIONS = ["database", "files"] as const;

export const SYNC_MODES = ["incremental", "full"] as const;

export const SYNC_USAGE = `Usage: npm run sync -- [--source <endpoint>] [--target <endpoint>] [--only database,files] [--mode incremental|full] [--tables name,name|all] [--yes]

Local database copy: npm run sync -- --source-env <file> --target-env <file> --only database [--structure incremental|full] [--data incremental|full] [--tables name,name|all] --yes
Omitting both --structure and --data rebuilds the schema and replaces the data. With no --tables, tables present only on the target are dropped. --mode is not accepted on this path.

Endpoints: ${SYNC_ENDPOINTS.join(", ")}
Default mode: incremental when the target is remote, full when the target is local.
--tables name,name limits endpoint database sync for either mode. Omit it, or pass all, to sync every business table.
Endpoint full sync of every business table also clears runtime tables that are not copied: sessions, queue jobs, events, schedule runs, verification challenges, and upload sessions.
On a schema or data rebuild, omitting --tables or passing all includes every source table, including runtime tables.`;

export type SyncEndpoint = (typeof SYNC_ENDPOINTS)[number];
export type SyncOption = (typeof SYNC_OPTIONS)[number];
export type SyncPlace = "local" | "remote";
export type SyncTarget = "standalone" | "container" | "cloudflare";
export type SyncDirection = "pull" | "push" | "local" | "remote";
export type SyncResource = "database" | "files";
export type SyncMode = (typeof SYNC_MODES)[number];

export type SyncArgs = {
  sourceEnv?: string;
  targetEnv?: string;
  source?: SyncEndpoint;
  target?: SyncEndpoint;
  only?: readonly SyncOption[];
  mode?: SyncMode;
  structure?: SyncMode;
  data?: SyncMode;
  tables?: string;
  yes: boolean;
};

export type SyncEvent =
  | { event: "sync_table"; table: string; inserted: number; updated: number; deleted: number }
  | { event: "sync_verified_table"; table: string; rows: number }
  | { event: "sync_verified_shared_files"; objects: number }
  | { event: "sync_runtime_cleared"; table: string; deleted: number }
  | { event: "sync_files"; copied: number; total: number; deleted: number };

export type SyncSummary = {
  direction: SyncDirection;
  mode: SyncMode;
  source: SyncEndpoint;
  target: SyncEndpoint;
  options: readonly SyncOption[];
  pings: readonly {
    side: "source" | "target";
    origin: string;
    deployment: string;
    appName: string;
  }[];
  skippedDatabases: readonly { side: "source" | "target"; names: readonly string[] }[];
  tables?: readonly { name: string; rows: number }[];
  untouched: readonly string[];
  clearOnly: readonly string[];
  selectedTables?: readonly string[];
  fileCount?: number;
  fileTotal?: number;
  warnings: readonly string[];
};

export type ResourceIdentities = Partial<Record<SyncResource, string>>;

export type SelfForeignKey = {
  columns: readonly string[];
  references: readonly string[];
  nullableColumns: readonly string[];
};

export type TableSyncPlan = {
  untouched: readonly string[];
  clearOnly: readonly string[];
  copy: readonly string[];
  insertOrder: readonly string[];
  deleteOrder: readonly string[];
  clearOrder: readonly string[];
  selfForeignKeys: Readonly<Record<string, readonly SelfForeignKey[]>>;
};

export type SyncRow = Readonly<Record<string, unknown>>;

const untouchedTables = new Set([
  "database_migration_records",
  "database_migration_lock",
  "database_migration_history",
  "queue_job_definitions",
  "schedule_definitions",
  "ai_agent_usage",
  "email_send_usage",
]);

const clearOnlyTables = new Set([
  "queue_job_records",
  "queue_job_attempts",
  "queue_completion_counts",
  "event_log",
  "event_deliveries",
  "event_delivery_attempts",
  "schedule_runs",
  "challenge_slider",
  "challenge_code",
  "challenge_ticket",
  "challenge_code_cooldown",
  "guest_sessions",
  "member_sessions",
  "admin_sessions",
  "chat_preview_sessions",
  "admin_assistant_tool_calls",
  "storage_upload_sessions",
  "storage_upload_parts",
]);

export const syncObjectByteLimit = 32 * 1024 * 1024;

export const directionLabels: Record<SyncDirection, string> = {
  pull: "Pull for local debugging",
  push: "Push to live",
  local: "Sync between local endpoints",
  remote: "Sync between live endpoints",
};

let endpointNumber = 1;
export const endpointMenu = maintenanceEndpointMenu.flatMap((group) => {
  const choices = group.choices.filter((choice) =>
    (SYNC_ENDPOINTS as readonly string[]).includes(choice.endpoint),
  );
  if (!choices.length) return [];
  return [{
    group: group.group,
    choices: choices.map((choice) => ({
      number: String(endpointNumber++),
      endpoint: choice.endpoint as SyncEndpoint,
      label: choice.label,
    })),
  }];
});

const optionLabels: Record<SyncOption, string> = {
  database: "Database",
  files: "Files",
};

export function optionLabel(option: SyncOption) {
  return optionLabels[option];
}

function fullDatabaseWarning(files: boolean, limited: boolean) {
  const filesSentence = files
    ? " It writes every source file and deletes files missing on the source."
    : "";
  if (limited) {
    return `Full sync inserts and updates the selected tables by primary key, then deletes rows in those tables that are missing on the source.${filesSentence} Identical rows stay in place. It does not clear ${runtimeTables}, and it does not empty tables first.`;
  }
  return `Full sync inserts and updates by primary key, then deletes business rows missing on the source, and clears ${runtimeTables}.${filesSentence} Identical rows stay in place. It does not empty tables first.`;
}

function listedResources(options: readonly SyncOption[]) {
  const database = options.includes("database");
  const files = options.includes("files");
  if (database && files) return "the database and files that are present on the source";
  if (database) return "the database that is present on the source";
  if (files) return "files that are present on the source";
  return "";
}

function incrementalResources(options: readonly SyncOption[]) {
  const database = options.includes("database");
  const files = options.includes("files");
  if (database && files) return "database rows and files that are missing or different on the target";
  if (database) return "database rows that are missing or different on the target";
  if (files) return "files that are missing or different on the target";
  return "nothing";
}

export function parseEndpoint(value: string | undefined, label = "Endpoint"): SyncEndpoint {
  if (!value || !(SYNC_ENDPOINTS as readonly string[]).includes(value)) {
    throw new Error(`${label} must be one of ${SYNC_ENDPOINTS.join(", ")}`);
  }
  return value as SyncEndpoint;
}

export function endpointParts(endpoint: SyncEndpoint): { place: SyncPlace; target: SyncTarget } {
  const [place, target] = endpoint.split(":") as [SyncPlace, SyncTarget];
  return { place, target };
}

export function syncDirection(source: SyncEndpoint, target: SyncEndpoint): SyncDirection {
  if (source === target) throw new Error("Source and target must be different endpoints");
  const from = endpointParts(source).place;
  const to = endpointParts(target).place;
  if (from === "remote" && to === "local") return "pull";
  if (from === "local" && to === "remote") return "push";
  if (from === "local") return "local";
  return "remote";
}

export function confirmAccepted(direction: SyncDirection, target: SyncEndpoint, answer: string) {
  const text = answer.trim();
  if (direction === "pull" || direction === "local") return text === "yes";
  return text === target;
}

export function defaultSyncMode(target: SyncEndpoint): SyncMode {
  return endpointParts(target).place === "remote" ? "incremental" : "full";
}

export function confirmPrompt(direction: SyncDirection, target: SyncEndpoint, mode: SyncMode) {
  const live = direction === "push" || direction === "remote";
  if (!live) {
    return mode === "full"
      ? "Confirm a full write to the target data. Type yes:"
      : "Confirm an incremental write to the target data. Type yes:";
  }
  return mode === "full"
    ? `Confirm a full rewrite of live data. Type ${target}:`
    : `Confirm an incremental write to live data. Type ${target}:`;
}

export function parseSyncArgs(argv: readonly string[]): SyncArgs {
  const files: {sourceEnv?: string; targetEnv?: string} = {};
  let source: SyncEndpoint | undefined;
  let target: SyncEndpoint | undefined;
  let only: readonly SyncOption[] | undefined;
  let mode: SyncMode | undefined;
  let structure: SyncMode | undefined;
  let data: SyncMode | undefined;
  let tables: string | undefined;
  let yes = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--source-env" || arg === "--target-env") {
      const path = argv[++index];
      if (!path || path.startsWith("--")) throw new Error(arg+" requires an environment file");
      files[arg === "--source-env" ? "sourceEnv" : "targetEnv"] = path;
      continue;
    }
    if (arg === "--yes") {
      yes = true;
      continue;
    }
    if (arg === "--source") {
      source = parseEndpoint(argv[index + 1], "--source");
      index += 1;
      continue;
    }
    if (arg === "--target") {
      target = parseEndpoint(argv[index + 1], "--target");
      index += 1;
      continue;
    }
    if (arg === "--only") {
      only = parseOnly(argv[index + 1]);
      index += 1;
      continue;
    }
    if (arg === "--structure" || arg === "--data") {
      const value = parseMode(argv[++index]);
      if (arg === "--structure") structure = value;
      else data = value;
      continue;
    }
    if (arg === "--mode") {
      mode = parseMode(argv[index + 1]);
      index += 1;
      continue;
    }
    if (arg === "--tables") {
      tables = argv[index + 1];
      if (!tables?.trim()) throw new Error("--tables expects table names or all");
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg ?? ""}`);
  }
  return {
    ...files,
    ...(structure ? { structure } : {}),
    ...(data ? { data } : {}),
    ...(source ? { source } : {}),
    ...(target ? { target } : {}),
    ...(only ? { only } : {}),
    ...(mode ? { mode } : {}),
    ...(tables ? { tables } : {}),
    yes,
  };
}

export function localDatabaseCopyModes(args: { mode?: SyncMode; structure?: SyncMode; data?: SyncMode }) {
  if (args.mode) throw new Error("--mode applies to endpoint sync. Local database copy uses --structure and --data");
  if (args.structure || args.data) return { structure: args.structure, data: args.data };
  return { structure: "full" as const, data: "full" as const };
}

export function parseMode(value: string | undefined): SyncMode {
  if (value === "incremental" || value === "full") return value;
  throw new Error("--mode must be incremental or full");
}

export function modeFromAnswer(answer: string, fallback: SyncMode): SyncMode {
  const text = answer.trim();
  if (!text) return fallback;
  if (text === "1" || text === "incremental") return "incremental";
  if (text === "2" || text === "full") return "full";
  throw new Error("Sync mode must be incremental or full");
}

export function copyTableNames(tables: readonly TableDefinition[]) {
  return buildTablePlan(tables).copy;
}

export function parseTableSelection(value: string | undefined, allowed: readonly string[]) {
  const text = value?.trim() ?? "";
  if (!text) throw new Error("--tables expects table names");
  const names = text.split(",").map((part) => part.trim()).filter(Boolean);
  return retainTableOrder(names, allowed);
}

export function retainTableOrder(names: readonly string[], allowed: readonly string[]) {
  const chosen = new Set<string>();
  for (const name of names) {
    if (!allowed.includes(name)) throw new Error(`Sync cannot include table: ${name}`);
    chosen.add(name);
  }
  if (!chosen.size) throw new Error("Choose at least one table");
  return allowed.filter((name) => chosen.has(name));
}

export function missingCopyParents(
  selected: readonly string[],
  tables: readonly TableDefinition[],
  copy: readonly string[],
) {
  const chosen = new Set(selected);
  const copyNames = new Set(copy);
  const seen = new Set<string>();
  const missing: { table: string; parent: string }[] = [];
  for (const table of tables) {
    if (!chosen.has(table.name)) continue;
    for (const foreignKey of table.foreignKeys ?? []) {
      const parent = foreignKey.references.table;
      if (parent === table.name || !copyNames.has(parent) || chosen.has(parent)) continue;
      const key = `${table.name}:${parent}`;
      if (seen.has(key)) continue;
      seen.add(key);
      missing.push({ table: table.name, parent });
    }
  }
  return missing;
}

export function parseOnly(value: string | undefined): readonly SyncOption[] {
  const parts = value?.split(",").map((part) => part.trim()).filter(Boolean) ?? [];
  if (!parts.length || parts.some((part) => !(SYNC_OPTIONS as readonly string[]).includes(part))) {
    throw new Error("--only expects database or files");
  }
  return [...new Set(parts)] as SyncOption[];
}

export function optionsFromAnswer(answer: string): readonly SyncOption[] {
  const text = answer.trim();
  if (!text) return [...SYNC_OPTIONS];
  const map: Record<string, SyncOption> = { "1": "database", "2": "files" };
  const numbers = text.split(",").map((part) => part.trim()).filter(Boolean);
  if (!numbers.length || numbers.some((number) => !map[number])) {
    throw new Error("Sync options must be 1 or 2");
  }
  return [...new Set(numbers.map((number) => map[number]!))];
}

export function endpointFromAnswer(answer: string): SyncEndpoint {
  const choice = endpointMenu.flatMap((group) => group.choices).find((item) => item.number === answer.trim());
  if (!choice) throw new Error("Choose an endpoint by number");
  return choice.endpoint;
}

export function identityKeys(options: readonly SyncOption[]): readonly SyncResource[] {
  const keys: SyncResource[] = [];
  if (options.includes("database")) keys.push("database");
  if (options.includes("files")) keys.push("files");
  return keys;
}

const runtimeTables = "sessions, queue jobs, events, schedule runs, verification challenges, and upload sessions";

export function syncWarnings(input: {
  mode: SyncMode;
  target: SyncEndpoint;
  options: readonly SyncOption[];
  tables?: readonly string[];
  limited?: boolean;
  missingParents?: readonly { table: string; parent: string }[];
}) {
  const resources = listedResources(input.options);
  const warnings: string[] = [];
  const database = input.options.includes("database");
  const files = input.options.includes("files");
  if (input.mode === "incremental") {
    warnings.push(`Incremental sync writes ${incrementalResources(input.options)}. It does not delete extra target data, and it does not clear ${runtimeTables}.`);
  } else if (database) {
    warnings.push(fullDatabaseWarning(files, input.limited === true));
  } else {
    warnings.push(`Full sync writes ${resources}, then deletes target data missing on the source. It does not empty the target first.`);
  }
  if (input.mode === "full" && endpointParts(input.target).place === "remote") {
    warnings.push("The target is live. A full sync deletes data that exists only on the live side.");
  }
  if (input.options.includes("database") !== input.options.includes("files")) {
    warnings.push("Object records in the database and files in the bucket may not match.");
  }
  if ((input.tables ?? []).includes("config_records")) {
    warnings.push("config_records contains private settings, potentially including payment driver credentials; verify the destination and configuration before syncing.");
  }
  const analytics = (input.tables ?? []).filter((name) => name === "analytics_settings" || name === "analytics_rollups");
  if (analytics.length) {
    warnings.push(`${analytics.join(", ")} will be written. Raw visit records stay in DuckDB or Cloudflare analytics and are not synced.`);
  }
  for (const missing of input.missingParents ?? []) {
    warnings.push(`${missing.table} references unselected ${missing.parent}. The target must already have the parent rows.`);
  }
  return warnings;
}

export function shouldFlushBatch(count: number, bytes: number, nextBytes: number, maxItems: number, maxBytes: number) {
  return count >= maxItems || (count > 0 && bytes + nextBytes > maxBytes);
}

export function assertDistinctResources(
  source: ResourceIdentities,
  target: ResourceIdentities,
  keys: readonly SyncResource[],
) {
  for (const key of keys) {
    const left = source[key];
    const right = target[key];
    if (!left || !right) throw new Error(`Missing ${key} identity`);
    if (left === right) {
      throw new Error(`Refusing to sync ${key}: source and target are the same resource (${left})`);
    }
  }
}

export function filesToCopy<T extends { key: string; size?: number; etag?: string }>(
  source: readonly T[],
  target: readonly { key: string; size?: number; etag?: string }[],
  mode: SyncMode,
) {
  if (mode === "full") return [...source];
  const existing = new Map(target.map((object) => [object.key, object]));
  return source.filter((object) => !storedObjectMatches(object, existing.get(object.key)));
}

function storedObjectMatches(
  source: { size?: number; etag?: string },
  target: { size?: number; etag?: string } | undefined,
) {
  if (!target) return false;
  if (source.size !== undefined && target.size !== undefined && source.size !== target.size) return false;
  const left = canonicalEtag(source.etag);
  const right = canonicalEtag(target.etag);
  if (left && right && sameEtagShape(left, right)) return left === right;
  return source.size !== undefined && source.size === target.size;
}

function sameEtagShape(left: string, right: string) {
  return multipartPartCount(left) === multipartPartCount(right);
}

function multipartPartCount(etag: string) {
  const match = etag.match(/-(\d+)$/);
  if (!match) return 0;
  const count = Number(match[1]);
  return Number.isSafeInteger(count) && count >= 1 ? count : 0;
}

function canonicalEtag(value: string | undefined) {
  const text = value?.trim().replace(/^W\//i, "").replace(/^"|"$/g, "").toLowerCase();
  return text || undefined;
}

export function assertObjectSizes(objects: readonly { key: string; size?: number }[]) {
  for (const object of objects) {
    if (object.size !== undefined && object.size > syncObjectByteLimit) {
      throw new Error(`Object exceeds 32MB: ${object.key}`);
    }
  }
}

export function buildTablePlan(tables: readonly TableDefinition[]): TableSyncPlan {
  const present = new Set(tables.map((table) => table.name));
  const untouched = [...untouchedTables].filter((name) => present.has(name));
  const clearOnly = [...clearOnlyTables].filter((name) => present.has(name));
  const mutable = new Set([...clearOnly, ...tables.map((table) => table.name)].filter((name) => !untouchedTables.has(name) && present.has(name)));
  for (const table of tables) {
    if (!mutable.has(table.name)) continue;
    for (const foreignKey of selfForeignKeys(table)) {
      if (!foreignKey.nullableColumns.length) {
        throw new Error(`Self-reference has no nullable column: ${table.name}.${foreignKey.columns.join(",")}`);
      }
    }
  }
  const insertOrder = topological(tables, (name) => mutable.has(name) && !clearOnlyTables.has(name));
  const deleteOrder = topological(tables, (name) => mutable.has(name)).reverse();
  const clearOrder = topological(tables, (name) => clearOnlyTables.has(name) && present.has(name)).reverse();
  const selfForeignKeysByTable: Record<string, readonly SelfForeignKey[]> = {};
  for (const table of tables) {
    if (!mutable.has(table.name)) continue;
    const keys = selfForeignKeys(table);
    if (keys.length) selfForeignKeysByTable[table.name] = keys;
  }
  return {
    untouched,
    clearOnly,
    copy: insertOrder,
    insertOrder,
    deleteOrder,
    clearOrder,
    selfForeignKeys: selfForeignKeysByTable,
  };
}

export function diffRows(
  source: readonly SyncRow[],
  target: readonly SyncRow[],
  primaryKey: readonly string[],
  columns: readonly { name: string; type: ColumnType }[],
  mode: SyncMode,
) {
  const targetByKey = new Map(target.map((row) => [rowKey(row, primaryKey), row]));
  const sourceKeys = new Set<string>();
  const inserts: SyncRow[] = [];
  const updates: SyncRow[] = [];
  for (const row of source) {
    const key = rowKey(row, primaryKey);
    sourceKeys.add(key);
    const current = targetByKey.get(key);
    if (!current) {
      inserts.push(row);
      continue;
    }
    if (columns.some((column) => !valuesEqual(row[column.name], current[column.name], column.type))) {
      updates.push(row);
    }
  }
  const deletes = mode === "full"
    ? target.filter((row) => !sourceKeys.has(rowKey(row, primaryKey)))
    : [];
  return { inserts, updates, deletes };
}

export function orderRowsForInsert(
  table: string,
  rows: readonly SyncRow[],
  foreignKeys: readonly SelfForeignKey[],
  existing: readonly SyncRow[] = [],
): SyncRow[] {
  if (!foreignKeys.length) return [...rows];
  const inserted = foreignKeys.map((foreignKey) =>
    new Set(existing.map((row) => rowKey(row, foreignKey.references))));
  const remaining = [...rows];
  const ordered: SyncRow[] = [];
  while (remaining.length) {
    const ready: SyncRow[] = [];
    const blocked: SyncRow[] = [];
    for (const row of remaining) {
      if (rowIsReady(row, foreignKeys, inserted, table)) ready.push(row);
      else blocked.push(row);
    }
    if (!ready.length) throw new Error(`Self-reference cycle in table data: ${table}`);
    for (const row of ready) {
      foreignKeys.forEach((foreignKey, index) => {
        inserted[index]?.add(rowKey(row, foreignKey.references));
      });
      ordered.push(row);
    }
    remaining.length = 0;
    remaining.push(...blocked);
  }
  return ordered;
}

export function orderRowsForDelete(
  table: string,
  rows: readonly SyncRow[],
  foreignKeys: readonly SelfForeignKey[],
): SyncRow[] {
  if (!foreignKeys.length) return [...rows];
  const parentsByKey = foreignKeys.map(() => new Map<string, number[]>());
  rows.forEach((row, index) => {
    foreignKeys.forEach((foreignKey, keyIndex) => {
      const key = rowKey(row, foreignKey.references);
      const matches = parentsByKey[keyIndex]?.get(key) ?? [];
      matches.push(index);
      parentsByKey[keyIndex]?.set(key, matches);
    });
  });
  const parentsOf = rows.map(() => new Set<number>());
  const childCount = new Array<number>(rows.length).fill(0);
  rows.forEach((row, index) => {
    foreignKeys.forEach((foreignKey, keyIndex) => {
      const values = foreignKey.columns.map((column) => row[column]);
      if (values.some((value) => value === null || value === undefined)) return;
      const key = values.map(valueKey).join("\u0000");
      for (const parent of parentsByKey[keyIndex]?.get(key) ?? []) {
        if (parent === index && table === "cms_modules") continue;
        if (parent === index) throw new Error(`Self-reference cycle in table data: ${table}`);
        if (parentsOf[index]?.has(parent)) continue;
        parentsOf[index]?.add(parent);
        childCount[parent] = (childCount[parent] ?? 0) + 1;
      }
    });
  });
  const ready = rows.map((_, index) => index).filter((index) => childCount[index] === 0);
  const ordered: SyncRow[] = [];
  for (let cursor = 0; cursor < ready.length; cursor += 1) {
    const index = ready[cursor];
    if (index === undefined) break;
    const row = rows[index];
    if (row) ordered.push(row);
    for (const parent of parentsOf[index] ?? []) {
      childCount[parent] = (childCount[parent] ?? 0) - 1;
      if (childCount[parent] === 0) ready.push(parent);
    }
  }
  if (ordered.length !== rows.length) throw new Error(`Self-reference cycle in table data: ${table}`);
  return ordered;
}

export function nullableSelfColumns(foreignKeys: readonly SelfForeignKey[]) {
  const seen = new Set<string>();
  const columns: string[] = [];
  for (const foreignKey of foreignKeys) {
    for (const column of foreignKey.nullableColumns) {
      if (seen.has(column)) continue;
      seen.add(column);
      columns.push(column);
    }
  }
  return columns;
}

export function uniqueParks(
  table: TableDefinition,
  primaryKey: readonly string[],
  targetRows: readonly SyncRow[],
  desiredRows: readonly SyncRow[],
  movableRows: readonly SyncRow[],
) {
  const movableKeys = new Set(movableRows.map((row) => rowKey(row, primaryKey)));
  const columns = new Map(table.columns.map((column) => [column.name, column]));
  const foreign = new Set((table.foreignKeys ?? []).flatMap((foreignKey) => foreignKey.columns));
  const parks = new Map<string, { primaryKey: SyncRow; assignments: Record<string, string | number | null> }>();
  const removals = new Map<string, SyncRow>();
  for (const index of table.indexes ?? []) {
    if (!index.unique || index.columns.every((column) => primaryKey.includes(column))) continue;
    const predicates = indexPredicates(index.where);
    if (predicates === undefined) continue;
    const holders = new Map<string, SyncRow>();
    for (const row of targetRows) {
      if (removals.has(rowKey(row, primaryKey)) || !occupiesUniqueSlot(row, predicates, index.columns)) continue;
      holders.set(rowKey(row, index.columns), row);
    }
    const occupied = new Set(holders.keys());
    const desiredKeys = new Set<string>();
    const seen = new Map<string, string>();
    for (const desired of desiredRows) {
      if (!occupiesUniqueSlot(desired, predicates, index.columns)) continue;
      const key = rowKey(desired, index.columns);
      const desiredKey = rowKey(desired, primaryKey);
      const previous = seen.get(key);
      if (previous !== undefined && previous !== desiredKey) {
        throw new Error(`Unique value is repeated in the source: ${table.name}.${index.columns.join(",")}`);
      }
      seen.set(key, desiredKey);
      desiredKeys.add(key);
      const holder = holders.get(key);
      if (!holder || rowKey(holder, primaryKey) === desiredKey) continue;
      const holderKey = rowKey(holder, primaryKey);
      if (removals.has(holderKey)) continue;
      if (!movableKeys.has(holderKey)) {
        throw new Error(`Unique value is held by a row this sync will not change: ${table.name}.${index.columns.join(",")}`);
      }
      const existing = parks.get(holderKey);
      if (existing && index.columns.some((column) => column in existing.assignments)) continue;
      const holderRow = existing ? assignedRow(holder, existing.assignments) : holder;
      const assignment = parkAssignment(
        table,
        columns,
        foreign,
        predicates,
        index.columns,
        holderRow,
        parkToken(holder, primaryKey),
        occupied,
        desiredKeys,
      );
      if (!assignment) {
        parks.delete(holderKey);
        removals.set(holderKey, holder);
        occupied.delete(rowKey(holderRow, index.columns));
        continue;
      }
      const column = Object.keys(assignment)[0];
      if (!column) continue;
      const parked = assignedRow(holderRow, assignment);
      occupied.delete(rowKey(holderRow, index.columns));
      if (occupiesUniqueSlot(parked, predicates, index.columns)) occupied.add(rowKey(parked, index.columns));
      parks.set(holderKey, {
        primaryKey: pkValues(holder, primaryKey),
        assignments: { ...(existing?.assignments ?? {}), ...assignment },
      });
    }
  }
  return { parks: [...parks.values()], removals: [...removals.values()] };
}

function parkAssignment(
  table: TableDefinition,
  columns: ReadonlyMap<string, TableDefinition["columns"][number]>,
  foreign: ReadonlySet<string>,
  predicates: readonly IndexPredicate[],
  indexColumns: readonly string[],
  holder: SyncRow,
  holderKey: string,
  occupied: ReadonlySet<string>,
  desiredKeys: ReadonlySet<string>,
) {
  for (const predicate of predicates) {
    if (predicate.kind !== "eq" || indexColumns.includes(predicate.column)) continue;
    const column = columns.get(predicate.column);
    if (!column) continue;
    const value = valueOutside(column, predicate.value);
    if (value === undefined || value === holder[predicate.column] || (foreign.has(predicate.column) && value !== null) || checkBlocks(table, predicate.column, value)) continue;
    const parked = assignedRow(holder, { [predicate.column]: value });
    if (!occupiesUniqueSlot(parked, predicates, indexColumns)) return { [predicate.column]: value };
  }
  const names = [
    ...[...indexColumns].reverse().filter((column) => !foreign.has(column)),
    ...[...indexColumns].reverse().filter((column) => foreign.has(column)),
  ];
  const current = rowKey(holder, indexColumns);
  for (const name of names) {
    const column = columns.get(name);
    if (!column) continue;
    const requiresNull = predicates.some((predicate) => predicate.kind === "null" && predicate.column === name && predicate.isNull);
    for (const value of parkCandidates(column, holderKey, requiresNull)) {
      if (value === holder[name] || (foreign.has(name) && value !== null) || checkBlocks(table, name, value)) continue;
      const parked = assignedRow(holder, { [name]: value });
      if (!occupiesUniqueSlot(parked, predicates, indexColumns)) return { [name]: value };
      const next = rowKey(parked, indexColumns);
      if (next === current || occupied.has(next) || desiredKeys.has(next)) continue;
      return { [name]: value };
    }
  }
  return undefined;
}

function assignedRow(row: SyncRow, assignments: Readonly<Record<string, string | number | null>>): SyncRow {
  return { ...row, ...assignments };
}

function parkCandidates(
  column: TableDefinition["columns"][number],
  holderKey: string,
  requiresNull: boolean,
) {
  const values: Array<string | null> = [];
  if (!column.notNull && !requiresNull) values.push(null);
  if (column.type !== "text") return values;
  const max = column.maxLength ?? holderKey.length + 1;
  const seeds = [holderKey, ...Array.from({ length: 64 }, (_, index) => String(index))];
  const seen = new Set<string>();
  for (const seed of seeds) {
    if (seed.length + 1 > max) continue;
    const value = temporaryText(column, seed);
    if (value === undefined || seen.has(value)) continue;
    seen.add(value);
    values.push(value);
  }
  return values;
}

function parkToken(row: SyncRow, primaryKey: readonly string[]) {
  return primaryKey.map((column) => String(row[column] ?? "")).join("-").replace(/[^\x20-\x7e]/g, "");
}

function temporaryText(column: TableDefinition["columns"][number], holderKey: string) {
  if (column.type !== "text") return undefined;
  if (column.charset === "ascii" && /[^\x00-\x7f]/.test(holderKey)) return undefined;
  const max = column.maxLength ?? holderKey.length + 1;
  const value = `~${holderKey}`;
  return value.length <= max ? value : undefined;
}

function checkBlocks(table: TableDefinition, column: string, value: string | number | null) {
  for (const check of table.checks ?? []) {
    if (!new RegExp(`\\b${column}\\b`).test(check.expression)) continue;
    if (typeof value !== "string") return true;
    const between = new RegExp(`^length\\(\\s*${column}\\s*\\)\\s+between\\s+(\\d+)\\s+and\\s+(\\d+)\\s*$`).exec(check.expression.trim());
    if (between) {
      const length = value.length;
      const min = Number(between[1]);
      const max = Number(between[2]);
      if (length >= min && length <= max) continue;
    }
    return true;
  }
  return false;
}

type IndexPredicate =
  | { kind: "null"; column: string; isNull: boolean }
  | { kind: "eq"; column: string; value: string | number };

function indexPredicates(where: string | undefined): IndexPredicate[] | undefined {
  if (!where) return [];
  const predicates: IndexPredicate[] = [];
  for (const part of where.split(/\s+and\s+/i)) {
    const text = part.trim();
    const absent = /^([a-z][a-z0-9_]*)\s+is\s+(not\s+)?null$/i.exec(text);
    if (absent?.[1]) {
      predicates.push({ kind: "null", column: absent[1], isNull: absent[2] === undefined });
      continue;
    }
    const equal = /^([a-z][a-z0-9_]*)\s*=\s*(?:(\d+)|'([^']*)')$/i.exec(text);
    if (equal?.[1] && (equal[2] !== undefined || equal[3] !== undefined)) {
      predicates.push({
        kind: "eq",
        column: equal[1],
        value: equal[2] !== undefined ? Number(equal[2]) : equal[3] ?? "",
      });
      continue;
    }
    return undefined;
  }
  return predicates;
}

function occupiesUniqueSlot(row: SyncRow, predicates: readonly IndexPredicate[], indexColumns: readonly string[]) {
  if (!matchesPredicates(row, predicates)) return false;
  return indexColumns.every((column) => {
    if (row[column] != null) return true;
    return predicates.some((predicate) => predicate.kind === "null" && predicate.column === column && predicate.isNull);
  });
}

function matchesPredicates(row: SyncRow, predicates: readonly IndexPredicate[]) {
  return predicates.every((predicate) => {
    if (predicate.kind === "null") return (row[predicate.column] == null) === predicate.isNull;
    const current = row[predicate.column];
    return typeof predicate.value === "number" ? Number(current) === predicate.value : String(current ?? "") === predicate.value;
  });
}

function valueOutside(column: TableDefinition["columns"][number], required: string | number) {
  if (column.type === "integer" || column.type === "real") return required === 0 ? 1 : 0;
  if (column.type !== "text" || typeof required !== "string") return undefined;
  const value = temporaryText(column, required === "~park" ? "held" : "park");
  return value === required ? temporaryText(column, "held") : value;
}

function pkValues(row: SyncRow, primaryKey: readonly string[]): SyncRow {
  const values: Record<string, unknown> = {};
  for (const column of primaryKey) values[column] = row[column] ?? null;
  return values;
}

export function primaryKeyColumns(table: TableDefinition) {
  const inline = table.columns.filter((column) => column.primaryKey).map((column) => column.name);
  if (inline.length) return inline;
  if (table.primaryKey?.length) return [...table.primaryKey];
  throw new Error(`Table has no primary key: ${table.name}`);
}

export function sqlName(name: string) {
  if (!/^[a-z][a-z0-9_]*(?:-[a-z0-9_]+)*$/.test(name)) throw new Error(`Invalid identifier: ${name}`);
  return `"${name}"`;
}

export function keysetComparison(columns: readonly string[]) {
  if (!columns.length) throw new Error("Keyset pagination requires a primary key");
  const clauses: string[] = [];
  for (let index = 0; index < columns.length; index += 1) {
    const equals = columns.slice(0, index).map((column) => `${sqlName(column)} = ?`);
    const greater = `${sqlName(columns[index]!)} > ?`;
    clauses.push(equals.length ? `(${[...equals, greater].join(" AND ")})` : greater);
  }
  return clauses.join(" OR ");
}

export function keysetBind(row: SyncRow, columns: readonly string[]) {
  const values: unknown[] = [];
  for (let index = 0; index < columns.length; index += 1) {
    for (let earlier = 0; earlier < index; earlier += 1) {
      const name = columns[earlier];
      values.push(name ? row[name] ?? null : null);
    }
    const name = columns[index];
    values.push(name ? row[name] ?? null : null);
  }
  return values;
}

export function sameMigrationRecords(
  source: readonly { version: string; checksum: string }[],
  target: readonly { version: string; checksum: string }[],
) {
  return source.length === target.length
    && source.every((record, index) =>
      record.version === target[index]?.version && record.checksum === target[index]?.checksum);
}

function selfForeignKeys(table: TableDefinition): SelfForeignKey[] {
  const nullable = new Set(table.columns.filter((column) => !column.notNull).map((column) => column.name));
  return (table.foreignKeys ?? [])
    .filter((foreignKey) => foreignKey.references.table === table.name)
    .map((foreignKey) => ({
      columns: foreignKey.columns,
      references: foreignKey.references.columns,
      nullableColumns: foreignKey.columns.filter((column) => nullable.has(column)),
    }));
}

function topological(tables: readonly TableDefinition[], include: (name: string) => boolean) {
  const names = tables.map((table) => table.name).filter(include);
  const position = new Map(names.map((name, index) => [name, index]));
  const dependencies = new Map<string, Set<string>>(names.map((name) => [name, new Set()]));
  for (const table of tables) {
    if (!position.has(table.name)) continue;
    for (const foreignKey of table.foreignKeys ?? []) {
      if (foreignKey.references.table === table.name) continue;
      if (!position.has(foreignKey.references.table)) continue;
      dependencies.get(table.name)?.add(foreignKey.references.table);
    }
  }
  const dependents = new Map<string, string[]>(names.map((name) => [name, []]));
  for (const [name, set] of dependencies) {
    for (const dependency of set) dependents.get(dependency)?.push(name);
  }
  const indegree = new Map([...dependencies].map(([name, set]) => [name, set.size]));
  const ready = names.filter((name) => indegree.get(name) === 0);
  const ordered: string[] = [];
  while (ready.length) {
    ready.sort((left, right) => (position.get(left) ?? 0) - (position.get(right) ?? 0));
    const next = ready.shift();
    if (!next) break;
    ordered.push(next);
    for (const child of dependents.get(next) ?? []) {
      const left = (indegree.get(child) ?? 0) - 1;
      indegree.set(child, left);
      if (left === 0) ready.push(child);
    }
  }
  if (ordered.length !== names.length) {
    const stuck = names.filter((name) => !ordered.includes(name));
    throw new Error(`Table foreign keys contain a cycle: ${stuck.join(", ")}`);
  }
  return ordered;
}

function valuesEqual(left: unknown, right: unknown, type: ColumnType) {
  if (left == null && right == null) return true;
  if (left == null || right == null) return false;
  if (type === "integer" || type === "real") {
    const leftNumber = Number(left);
    const rightNumber = Number(right);
    return Number.isFinite(leftNumber) && leftNumber === rightNumber;
  }
  return String(left) === String(right);
}

function rowIsReady(
  row: SyncRow,
  foreignKeys: readonly SelfForeignKey[],
  inserted: readonly Set<string>[],
  table: string,
) {
  return foreignKeys.every((foreignKey, index) => {
    const values = foreignKey.columns.map((column) => row[column]);
    if (values.some((value) => value === null || value === undefined)) return true;
    const key = values.map(valueKey).join("\u0000");
    return inserted[index]?.has(key) === true || (table === "cms_modules" && rowKey(row, foreignKey.references) === key);
  });
}

export function rowKey(row: SyncRow, columns: readonly string[]) {
  return columns.map((column) => valueKey(row[column])).join("\u0000");
}

function valueKey(value: unknown) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return `${typeof value}:${value}`;
  }
  return `json:${JSON.stringify(value)}`;
}
