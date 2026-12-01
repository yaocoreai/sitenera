import type { JsonValue } from "@platform/schema/index.ts";
import { canonicalOwnerTranslation, mergeTranslatableValue, projectTranslatableValue, readFieldSchema } from "../field/owner-translation.ts";
import { hasTranslationText } from "../field/rich-translation.ts";
import { CmsValidationError } from "../shared.ts";
import { validateValueTypeValue, type ValueTypeFieldDefinition } from "../value/types.ts";
import { encodeFixedValue } from "./fixed-codec.ts";
import type { ModelFields } from "./model-fields.ts";

export function fixedTranslationSource(schema: ModelFields, fields: Readonly<Record<string, unknown>>): Record<string, JsonValue> {
  const source = projectFixedTranslationSource(schema, fields);
  if (!Object.values(source).some(hasTranslationText)) return {};
  return canonicalOwnerTranslation(source) as Record<string, JsonValue>;
}

export function projectFixedTranslationSource(schema: ModelFields, fields: Readonly<Record<string, unknown>>): Record<string, JsonValue> {
  const source: Record<string, JsonValue> = {};
  for (const field of schema.fields) {
    if (!field.locale || !Object.hasOwn(fields, field.key) || fields[field.key] == null) continue;
    const value = projectTranslatableValue(field.type, readFieldSchema(field.type, field.definition), fields[field.key]);
    if (value !== undefined) source[field.key] = value;
  }
  return source;
}

export function fixedTranslationColumns(schema: ModelFields, fields: Readonly<Record<string, unknown>>, translated: Readonly<Record<string, JsonValue>>): Record<string, string | number | null> {
  const columns: Record<string, string | number | null> = {};
  for (const field of schema.fields) {
    if (!field.locale || !Object.hasOwn(fields, field.key) || fields[field.key] == null || !Object.hasOwn(translated, field.key)) continue;
    const value = mergeTranslatableValue(field.type, readFieldSchema(field.type, field.definition), fields[field.key], translated[field.key]);
    if (!validateValueTypeValue(field.definition as ValueTypeFieldDefinition, value, fields)) throw new CmsValidationError(`Invalid translated CMS field value: ${field.key}`);
    columns[field.key] = encodeFixedValue(field, value);
  }
  return columns;
}
