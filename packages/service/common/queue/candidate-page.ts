import type { Database } from "@platform/capability/contracts.ts";
import { assertBackgroundDefinitionKey } from "./definition-key.ts";

const order = "available_at,created_at,id";

export function catchupQueueScope(keys: readonly string[] | undefined, excluded: readonly string[] = []): string {
  if (keys === undefined) return excluded.length ? `not (${catchupQueueScope(excluded)})` : "1=1";
  const blocked = new Set(excluded);
  const active = keys.filter((key) => !blocked.has(key));
  if (active.length === 0) return "1=0";
  const literals = active.map((key) => {
    assertBackgroundDefinitionKey(key);
    return `'${key}'`;
  });
  return `queue_key in (${literals.join(",")})`;
}

export function chronologicalCandidates(
  database: Database,
  table: "queue_job_records" | "event_deliveries",
  columns: string,
  readyPredicate: string,
  filter: string,
  values: readonly unknown[],
  limit: number,
) {
  if (database.dialect === "mysql") {
    const states = ["recorded", "dispatch_failed", "consume_failed"];
    const branches = states.map((_, i) =>
      `select * from (select ${columns} from ${table} force index (${table}_dispatch_order_idx) where status=? and ${filter} order by ${order} limit ?) lane${i}`);
    return {
      sql: `select * from (${branches.join(" union all ")}) candidates order by ${order} limit ?`,
      values: [...states.flatMap(state => [state, ...values, limit]), limit],
    };
  }
  const index = database.dialect === "sqlite" ? ` indexed by ${table}_ready_idx` : "";
  return {
    sql: `select ${columns} from ${table}${index} where ${readyPredicate} and ${filter} order by ${order} limit ?`,
    values: [...values, limit],
  };
}
