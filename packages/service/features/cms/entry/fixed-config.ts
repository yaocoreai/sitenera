import { orm } from "@platform/database/builder.ts";
import { compileModelFields, type ModelFields } from "./model-fields.ts";
import { moduleKeyPattern } from "../contract/manifest-rules.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { compileFixedSchemas, type ManifestModule, type FixedModuleSchema } from "./fixed-schema.ts";

export async function readFixedModuleSchema(database: Database, moduleKey: string): Promise<FixedModuleSchema | undefined> {
  if (!moduleKeyPattern.test(moduleKey)) throw new Error("Invalid fixed CMS module key");
  const db = orm(database);
  const row = await db
    .table("cms_modules")
    .select("fixed_schema_json")
    .where("key", moduleKey)
    .first<{ fixed_schema_json: string }>();
  if (!row || !row.fixed_schema_json || row.fixed_schema_json === "{}") return undefined;
  return parseFixedModuleSchema(row.fixed_schema_json, moduleKey);
}

export function parseFixedModuleSchema(json: string, moduleKey: string): FixedModuleSchema {
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Error(`Invalid fixed CMS module configuration: ${moduleKey}`); }
  if (isModuleDefinition(value, moduleKey)) return compileFixedSchemas([value])[0]!;
  throw new Error(`Invalid CMS model definition: ${moduleKey}`);
}

function isModuleDefinition(value: unknown, key: string): value is Required<ManifestModule> {
  return !!value && typeof value === "object" && "key" in value && value.key === key
    && "moduleProperties" in value && Array.isArray(value.moduleProperties)
    && "entryProperties" in value && Array.isArray(value.entryProperties);
}

export function parseModelFields(json: string, key: string, owner: "module" | "entry"): ModelFields {
  const value: unknown = JSON.parse(json);
  if (isModuleDefinition(value, key)) return compileModelFields(key, owner === "entry" ? value.entryProperties : value.moduleProperties);
  throw new Error(`Invalid CMS model definition: ${key}`);
}

