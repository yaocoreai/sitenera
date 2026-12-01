import { ownFieldValue } from "../value/field-value.ts";
import { ownerFieldSearchText, projectTranslatableValue, readFieldSchema } from "../field/owner-translation.ts";
import { cmsFieldType } from "../type-registry.ts";
import { decodeFixedValue } from "./fixed-codec.ts";
import type { ModelField, ModelFields } from "./model-fields.ts";

export type FixedSearchField = Readonly<{ fieldKey: string; locale: string; searchText: string; visibility: "public" | "private" }>;

export function isModelFieldSearchable(field: ModelField): boolean {
  const provider = cmsFieldType(field.type);
  const enabled = typeof field.definition.searchable === "boolean" ? field.definition.searchable : provider.searchable;
  return Boolean(provider.plainText) && enabled;
}

export function projectFixedSearchFields(schema: ModelFields, ownerType: "siteModule" | "siteModuleEntry", values: Readonly<Record<string, unknown>>, locale: string, options: Readonly<{ translated?: boolean; decode?: typeof decodeFixedValue }> = {}): FixedSearchField[] {
  const result: FixedSearchField[] = [];
  for (const field of schema.fields) {
    const raw = ownFieldValue(values, field.key);
    if (raw === undefined || raw === null) continue;
    if (!isModelFieldSearchable(field)) continue;
    const decoded = (options.decode ?? decodeFixedValue)(field, raw);
    const projected = options.translated ? projectTranslatableValue(field.type, readFieldSchema(field.type, field.definition), decoded) : decoded;
    const text = ownerFieldSearchText(ownerType, true, field.type, projected);
    const searchText = text ? normalizeSearchText(text) : "";
    if (searchText) result.push({ fieldKey: field.key, locale, searchText, visibility: field.definition.visibility === "private" ? "private" : "public" });
  }
  return result;
}

export function normalizeSearchText(value: string) {
  return value.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 8000);
}
