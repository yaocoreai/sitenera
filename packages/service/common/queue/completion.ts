import { db } from "@platform/database/builder.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";

export const completionChunkSize = 48;

export type CompletionCountSource = Readonly<{
  scope: "job" | "event" | "schedule";
  table: string;
  keyColumn: string;
  marker: "error_message" | "delivery_plan";
}>;

function completionQueries(
  source: CompletionCountSource,
  idPlaceholders = "?",
) {
  const { table, keyColumn, marker } = source;
  return [
    db
      .table("queue_completion_counts")
      .updateRaw(
        `total=total+(select count(*) from ${table} where id in (${idPlaceholders}) and ${marker}=? and ${keyColumn}=queue_completion_counts.scope_key),updated_at=?`,
      )
      .whereRaw(
        `scope=? and scope_key in (select scope_key from (select ${keyColumn} as scope_key from ${table} where id in (${idPlaceholders}) and ${marker}=?) as claimed)`,
      ),
    db
      .table("queue_completion_counts")
      .insertUsing(
        ["scope", "scope_key", "total", "updated_at"],
        `select ?,claimed.scope_key,claimed.total,? from (select ${keyColumn} as scope_key,count(*) as total from ${table} where id in (${idPlaceholders}) and ${marker}=? group by ${keyColumn}) as claimed where not exists (select 1 from (select scope_key from queue_completion_counts where scope=?) as existing where existing.scope_key=claimed.scope_key)`,
      ),
  ] as const;
}

export function completionCountSql(source: CompletionCountSource) {
  return completionQueries(source).map(query => query.compile().sql);
}

export function prepareCompletionCountStatements(
  database: Database,
  source: CompletionCountSource,
  ids: readonly string[],
  token: string,
  now: string,
): DatabaseStatement[] {
  const placeholders = Array.from({ length: ids.length }, () => "?").join(",");
  const [update, insert] = completionQueries(source, placeholders);
  return [
    update.on(database).statement(...ids, token, now, source.scope, ...ids, token),
    insert.on(database).statement(source.scope, now, ...ids, token, source.scope),
  ];
}
