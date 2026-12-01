import type { JsonValue } from "@platform/schema/index.ts";
import { isCmsResourceRef } from "../contract/resource-ref.ts";
import { cmsFieldType } from "../type-registry.ts";
import { decodeFixedValue, encodeFixedValue } from "./fixed-codec.ts";
import type { ModelField } from "./model-fields.ts";

function referenceForIds(field: ModelField) {
  return field.reference ? cmsFieldType(field.type).idListReference?.(field.reference) : undefined;
}

export function encodeEntityValue(field: ModelField, value: JsonValue) {
  const reference = referenceForIds(field);
  if (!reference || value === null) return encodeFixedValue(field, value);
  if (!Array.isArray(value)) throw new Error(`Invalid CMS reference list: ${field.key}`);
  return JSON.stringify(value.map(item => {
    if (!isCmsResourceRef(item) || item.reference !== reference) throw new Error(`Invalid CMS reference: ${field.key}`);
    return item.id;
  }));
}

export function decodeEntityValue(field: ModelField, value: unknown): JsonValue {
  const reference = referenceForIds(field);
  if (!reference || value == null) return decodeFixedValue(field, value);
  const ids: unknown = JSON.parse(String(value));
  if (!Array.isArray(ids)) throw new Error(`Invalid CMS reference list: ${field.key}`);
  return ids.map(id => {
    if (typeof id !== "string" || !id.length) throw new Error(`Invalid CMS reference ID: ${field.key}`);
    return { reference, id };
  });
}
