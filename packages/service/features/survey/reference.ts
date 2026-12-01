import { fromExpression } from "@platform/database/clauses.ts";
import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { surveyDefinitionSource } from "./rows.ts";

export async function listSurveyReferences(database: Database, ids: readonly string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return [] as { id: string }[];
  const db = orm(database);
  const rows = await db
    .table(fromExpression(`(${surveyDefinitionSource}) form`))
    .selectRaw("id")
    .whereRaw(`id in (${unique.map(() => "?").join(",")})`)
    .statement(...unique)
    .all<{ id: string }>();
  return rows.results;
}
