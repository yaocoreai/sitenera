import { createWorkersD1Database, isD1DatabaseBinding, type D1DatabaseBinding } from "./d1.ts";
import {
  createNamedDatabases,
  databaseNameFromD1Binding,
  type OpenedDatabases,
} from "./named.ts";

export async function openDatabase(
  environment: Readonly<Record<string, unknown>>,
): Promise<OpenedDatabases> {
  const binding = environment.DB;
  if (!isD1DatabaseBinding(binding)) throw new Error("DB binding is not configured");
  const extras = readNamedBindings(environment);
  return {
    database: createWorkersD1Database(binding),
    databases: createNamedDatabases(
      extras.map((item) => item.name),
      (name) => {
        const item = extras.find((entry) => entry.name === name);
        if (!item) throw new Error(`Database is not configured: ${name}`);
        return createWorkersD1Database(item.binding);
      },
    ),
  };
}

function readNamedBindings(environment: Readonly<Record<string, unknown>>) {
  const extras: { name: string; binding: D1DatabaseBinding }[] = [];
  for (const [key, value] of Object.entries(environment)) {
    if (!key.startsWith("DB_")) continue;
    const name = databaseNameFromD1Binding(key);
    if (!name) throw new Error(`D1 binding ${key} must match DB_<NAME>`);
    if (!isD1DatabaseBinding(value)) throw new Error(`D1 binding ${key} is not a database`);
    extras.push({ name, binding: value });
  }
  return extras;
}
