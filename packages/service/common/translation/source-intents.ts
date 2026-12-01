import { orm } from "@platform/database/builder.ts";
import { expr, Expression } from "@platform/database/expression.ts";
import { log } from "@platform/log/index.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { Translation, TranslationCopy, TranslationSourceDetail } from "./contracts.ts";
import { translationRecordMatchesSource } from "./source-cache.ts";

const table = "translation_source_intents";

function sourceIntentAllowsTranslation(binaryText: (column: string) => string) {
  return [
    `not exists (select 1 from ${table} intent`,
    `where intent.key = ${binaryText("s.key")} and intent.group_key = ${binaryText("s.group_key")}`,
    "and (intent.state in ('clearing', 'empty', 'retiring') or (intent.state = 'pending' and not (",
    `(intent.source_json is not null and intent.source_json = ${binaryText("s.source_json")})`,
    "or (intent.source_json is null and intent.source_checksum is not null and intent.source_checksum = s.checksum)",
    "))))",
  ].join(" ");
}

export const sourceIntentAllowsTranslationSql = sourceIntentAllowsTranslation((column) => `${column} collate binary`);
export const sourceIntentAllowsTranslationPredicate = new Expression((context) =>
  sourceIntentAllowsTranslation((column) => expr.binaryText(expr.col(column)).render(context)),
);

type SourceState = {
  key: string;
  state: "pending" | "clearing" | "empty" | "ready" | "retiring";
  source_checksum: string | null;
};

export type TranslationSourceOwner = Readonly<{ type: string; id: string }>;
type SourceRow = SourceState & {
  token: string;
  content_revision: number;
  owner_type: string | null;
  owner_id: string | null;
  source_json: string | null;
  copy_key: string | null;
};

type SqlCondition = Readonly<{ sql: string; values: readonly unknown[] }>;

const revisionIsCurrent = `${table}.group_key=excluded.group_key and ${table}.content_revision<=excluded.content_revision`;

function replaceIntent(updates: Readonly<Record<string, string>>) {
  const fields = Object.entries({ ...updates, content_revision: "excluded.content_revision" });
  return "(key) do update set " + fields.map(([field, value]) =>
    `${field}=case when ${revisionIsCurrent} then ${value} else ${table}.${field} end`,
  ).join(",");
}

function hasNonblankTranslationText(value: JsonValue): boolean {
  if (typeof value === "string") return Boolean(value.trim());
  return value != null && typeof value === "object" && Object.values(value).some(hasNonblankTranslationText);
}

export function prepareTranslationSourceIntent(
  database: Database,
  input: Readonly<{
    groupKey: string;
    key: string;
    owner: TranslationSourceOwner;
    revision: number;
    source?: JsonValue;
    copyKey?: string;
  }>,
  options: Readonly<{
    condition?: SqlCondition;
    onlyIfMissing?: boolean;
    initiallyEmpty?: boolean;
    unchangedSourceChecksum?: string;
  }> = {},
) {
  const { groupKey, key, owner, revision, source, copyKey } = input;
  const empty = source !== undefined && !hasNonblankTranslationText(source);
  const state = empty ? (options.initiallyEmpty ? "empty" : "clearing") : "pending";
  const sourceJson = source === undefined || empty ? null : JSON.stringify(source);
  const unchanged = options.unchangedSourceChecksum === undefined ? ""
    : `and not exists (select 1 from ${table} current_source where current_source.key=? and
      ((current_source.state='ready' and current_source.source_checksum=?) or
        (current_source.state='pending' and current_source.source_json collate binary=?) or
        (?='clearing' and current_source.state in ('empty','clearing'))))`;
  const condition = options.condition?.sql ?? "1=1";
  return orm(database).table(table).insertUsing(
    ["key", "group_key", "token", "content_revision", "owner_type", "owner_id", "source_json", "copy_key", "state", "attempted_at"],
    `select ?, ?, ?, ?, ?, ?, ?, ?, ?, ? where (${condition}) ${unchanged}`,
  ).onConflictRaw(options.onlyIfMissing
    ? "(key) do nothing"
    : replaceIntent({
      token: "excluded.token", owner_type: "excluded.owner_type", owner_id: "excluded.owner_id",
      source_json: "excluded.source_json", copy_key: "excluded.copy_key", state: "excluded.state",
      attempted_at: "excluded.attempted_at", source_checksum: "null",
    }),
  ).statement(key, groupKey, crypto.randomUUID(), revision, owner.type, owner.id, sourceJson, copyKey ?? null, state, new Date().toISOString(),
    ...(options.condition?.values ?? []), ...(unchanged ? [key, options.unchangedSourceChecksum, sourceJson, state] : []));
}

const retirementColumns = ["key", "group_key", "token", "content_revision", "state", "attempted_at"] as const;
const retireSource = replaceIntent({
  token: "excluded.token", state: "excluded.state", owner_type: "null", owner_id: "null",
  source_json: "null", copy_key: "null", source_checksum: "null", attempted_at: "excluded.attempted_at",
});

export function prepareTranslationSourceRetirement(database: Database, groupKey: string, key: string, revision: number, condition?: SqlCondition) {
  const row = orm(database).table(table);
  const values = [key, groupKey, crypto.randomUUID(), revision, "retiring", new Date().toISOString()];
  const statement = condition
    ? row.insertUsing(retirementColumns, `select ?, ?, ?, ?, ?, ? where ${condition.sql}`, ...values, ...condition.values)
    : row.insertValues(retirementColumns, "(?, ?, ?, ?, ?, ?)", ...values);
  return statement.onConflictRaw(retireSource).statement();
}

export function prepareTranslationSourceRetirements(database: Database, groupKey: string, selection: SqlCondition) {
  return orm(database).table(table)
    .insertUsing(retirementColumns,
      `select owners.intent_key, ?, ?, owners.intent_revision, ?, ? from (${selection.sql}) owners where 1=1`,
      groupKey, crypto.randomUUID(), "retiring", new Date().toISOString(), ...selection.values)
    .onConflictRaw(retireSource).statement();
}

export function translationSourceIntentExists(database: Database, key: string) {
  return orm(database).table(table).whereBinary("key", key).project(expr.number(1)).exists();
}

export async function readTranslationSourceIntents(database: Database, keys: readonly string[]) {
  const states = new Map<string, SourceState>();
  for (let offset = 0; offset < keys.length; offset += 80) {
    const rows = await orm(database).table(table).whereIn("key", keys.slice(offset, offset + 80))
      .select("key", "state", "source_checksum").getResult<SourceState>();
    for (const row of rows.results) states.set(row.key, row);
  }
  return states;
}

export async function reconcileTranslationSourceIntents(
  database: Database,
  translation: Translation,
  options: Readonly<{
    groupKey: string;
    context?: string;
    limit?: number;
    resolve?: (owner: TranslationSourceOwner, revision: number) => Promise<JsonValue | undefined>;
    hasText?: (value: JsonValue) => boolean;
    ownerCondition?: (owner: TranslationSourceOwner) => SqlCondition;
  }>,
) {
  const db = orm(database);
  const pending = await db.table(table).selectRaw("*")
    .whereRaw("group_key=? collate binary and state in (?, ?, ?)", options.groupKey, "pending", "clearing", "retiring")
    .orderByRaw("attempted_at,key").limitRaw("?", options.limit ?? 20).getResult<SourceRow>();
  let failed = 0;
  for (const row of pending.results) {
    const intent = db.table(table).whereBinary("key", row.key).where("state", row.state);
    try {
      const token = crypto.randomUUID();
      const attempted = await intent.where("token", row.token).update({ token, attempted_at: new Date().toISOString() }).run();
      if (!attempted.rowsWritten) continue;
      const active = () => intent.where("token", token);
      const tokenGuard = active().update({ token: expr.col("token") }).statement();
      const owner = row.owner_type && row.owner_id ? { type: row.owner_type, id: row.owner_id } : undefined;
      const condition = owner && options.ownerCondition?.(owner);
      const exists = !condition || await db.table().selectRaw("1 as present").whereRaw(condition.sql, ...condition.values).first();
      if (exists && row.state === "pending" && row.source_json === null && (!owner || !options.resolve)) {
        throw new Error("Translation source resolver is unavailable");
      }
      const source = row.state === "retiring" || !exists ? undefined
        : row.state === "clearing" ? {}
        : row.source_json !== null ? JSON.parse(row.source_json) as JsonValue
        : owner ? await options.resolve?.(owner, Number(row.content_revision)) : undefined;
      if (source === undefined) {
        await translation.clear({ key: row.key }, { guard: tokenGuard });
        await active().delete().run();
        continue;
      }
      const guard = condition ? active().updateRaw("token=token")
        .whereRaw(condition.sql, ...condition.values).statement() : tokenGuard;
      if (!(options.hasText ?? hasNonblankTranslationText)(source)) {
        if (await translation.readSource(row.key) && !await translation.submitGuarded(
          options.groupKey, row.key, {}, guard, undefined, { enqueue: false },
        )) continue;
        await active().update({ state: "empty", source_json: null, copy_key: null }).run();
        continue;
      }
      if (row.source_json === null) {
        const source_checksum = await translationSourceChecksum(JSON.stringify(source));
        const projected = await active().update({ source_checksum }).run();
        if (!projected.rowsWritten) continue;
      }
      const copy = row.copy_key ? await readTranslationCopySource(translation, row.copy_key, source) : undefined;
      const submitted = await translation.submitGuarded(options.groupKey, row.key, source, guard, copy?.copies, { context: options.context });
      if (!submitted) continue;
      await active().update({ state: "ready", source_checksum: submitted.checksum, source_json: null, copy_key: null }).run();
    } catch (error) {
      failed += 1;
      log.warn({ module: "translation", feature: "source-intent", message: `Source synchronization pending for ${row.key}`, error });
    }
  }
  return { failed };
}

export async function readTranslationCopySource(translation: Translation, key: string, expectedSource?: JsonValue) {
  const source = await translation.readSource(key);
  if (!source) return;
  if (expectedSource !== undefined && JSON.stringify(source.source) !== JSON.stringify(expectedSource)) return;
  const head = await translationSourceHeadFromDetail(source);
  const copies: TranslationCopy[] = [];
  for (let page = 1; ; page += 1) {
    const listed = await translation.list({ key, page, pageSize: 100 });
    for (const record of listed.items) {
      if (record.origin === "translated" && translationRecordMatchesSource(record, head)) {
        copies.push({ locale: record.locale, value: record.value });
      }
    }
    if (listed.items.length < 100) return { source, copies };
  }
}

export async function translationSourceHeadFromDetail(source: Pick<TranslationSourceDetail, "source" | "version">) {
  return { version: source.version, checksum: await translationSourceChecksum(JSON.stringify(source.source)) };
}

export async function translationSourceChecksum(raw: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
