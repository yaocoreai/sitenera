import { WriteCommand } from "@platform/database/builder.ts";
import { compileQuery } from "@platform/database/query.ts";
import { SchemaCommand } from "@platform/database/schema.ts";

export type Migration = readonly (SchemaCommand | WriteCommand)[];

export function migrationPlan(input: unknown, split: (sql: string) => string[]) {
  if (!Array.isArray(input)) throw new TypeError("TypeScript migration must default-export an array of commands");
  const steps: (string | WriteCommand["query"])[] = [];
  for (const command of input) {
    if (command instanceof SchemaCommand) steps.push(...split(command.sql));
    else if (command instanceof WriteCommand) {
      const { values } = compileQuery(command.query, "sqlite");
      for (const value of values) {
        if (value !== null && typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value)) && !(value instanceof Uint8Array)) {
          throw new TypeError("Migration parameters must be text, finite numbers, bytes or null");
        }
      }
      steps.push(command.query);
    } else throw new TypeError("Unsupported TypeScript migration command");
  }
  if (!steps.length) throw new Error("TypeScript migration has no statements");
  return steps;
}
