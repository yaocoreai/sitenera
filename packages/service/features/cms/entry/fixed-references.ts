import type { Database } from "@platform/capability/contracts.ts";
import { validateProjectedReferences } from "../field/reference-validation.ts";
import { collectValueReferences } from "../field/structured-references.ts";
import type { ValueTypeNode } from "../value/types.ts";
import type { ModelFields } from "./model-fields.ts";

export function collectFixedInputReferences(schema: ModelFields, values: Readonly<Record<string, unknown>>) {
  return schema.fields.flatMap((field) => Object.hasOwn(values, field.key) && values[field.key] !== null
    ? collectValueReferences(field.definition as ValueTypeNode, values[field.key]).map((reference) => ({
      ...reference,
      fieldKey: field.key,
      path: `$[${JSON.stringify(field.key)}]${reference.path.slice(1)}`,
    }))
    : []);
}

export async function validateFixedInputReferences(database: Database, siteId: string, schema: ModelFields, values: Readonly<Record<string, unknown>>) {
  const references = collectFixedInputReferences(schema, values);
  await validateProjectedReferences(database, siteId, references);
  return references;
}
