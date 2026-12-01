import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Database } from "@platform/capability/contracts.ts";
import { prepareCompiledQuery } from "@platform/database/query.ts";
import { migrationPlan } from "./migration.ts";
import { splitSql, withDatabaseCommandLock } from "./run.ts";

export async function executeDatabaseFile(database: Database, path: string) {
  const extension = extname(path).toLowerCase();
  const steps = extension === ".sql"
    ? splitSql(await readFile(path, "utf8"), path)
    : extension === ".ts"
      ? migrationPlan((await import(pathToFileURL(resolve(path)).href)).default, sql => splitSql(sql, path))
      : (() => { throw new Error("Database command file must be .ts or .sql"); })();
  if (!steps.length) throw new Error("Database command file has no statements");
  const results = await withDatabaseCommandLock(database, () => database.batch(steps.map(step =>
    typeof step === "string" ? database.prepare(step) : prepareCompiledQuery(database, step))));
  return { statements: results.length, rowsWritten: results.reduce((sum, result) => sum + (result.rowsWritten ?? 0), 0) };
}
