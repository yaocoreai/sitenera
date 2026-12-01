import { isCmsValueOwner, type CmsValueOwner } from "../contract/field-owner.ts";
import { ownFieldValue } from "../value/field-value.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { isCmsLocalizableValueType } from "@service/features/cms/contract/localizable-types.ts";
import { cmsValueTypeTranslation, type CmsTranslationProjection } from "@service/features/cms/contract/translation-projection.ts";
import { cmsValueBehavior } from "../value/behavior.ts";
import { cmsFieldType, hasCmsInstalledValue } from "../type-registry.ts";
import type { ValueTypeNode } from "../value/index.ts";

export function isLocalizableFieldType(type: string) {
  return hasCmsInstalledValue(type) && cmsFieldType(type).localizable;
}

const fieldTranslationPrefix = "cms.field.owner.";

export function ownerTranslationPrefix(ownerType: CmsValueOwner) {
  return `${fieldTranslationPrefix}${ownerType}.`;
}

export function ownerTranslationKey(ownerType: CmsValueOwner, ownerId: string) {
  return ownerTranslationPrefix(ownerType) + ownerId;
}

export function parseOwnerTranslationKey(key: string) {
  if (!key.startsWith(fieldTranslationPrefix)) return undefined;
  const rest = key.slice(fieldTranslationPrefix.length);
  const split = rest.indexOf(".");
  if (split <= 0 || split === rest.length - 1) return undefined;
  const ownerType = rest.slice(0, split);
  return isCmsValueOwner(ownerType) ? { ownerType, ownerId: rest.slice(split + 1) } : undefined;
}

export function projectTranslatableValue(type: string, schema: ValueTypeNode | undefined, value: unknown): JsonValue | undefined {
  if (!isLocalizableFieldType(type) || value === undefined || value === null) return undefined;
  return localeBehavior(type)?.project(value, schema);
}

export function mergeTranslatableValue(type: string, schema: ValueTypeNode | undefined, source: unknown, translated: unknown): JsonValue {
  if (translated == null || (typeof translated === "string" && !translated.trim())) return (source ?? null) as JsonValue;
  return localeBehavior(type)?.merge(source, translated, schema) ?? (source as JsonValue);
}

function projectDocument(value: unknown): JsonValue | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.content === "string") return { content: value.content };
  if (value.content !== undefined && typeof value.content === "object") return { content: value.content as JsonValue };
  return undefined;
}

function mergeDocument(source: unknown, translated: unknown): JsonValue {
  if (!isRecord(source)) return (source ?? null) as JsonValue;
  const translatedRecord = isRecord(translated) ? translated : {};
  const content = translatedRecord.content;
  const empty = content == null || (typeof content === "string" && !content.trim()) || (Array.isArray(content) && !content.length);
  return {
    ...source,
    content: empty ? source.content : content,
  } as JsonValue;
}

function included(field: ValueTypeNode) {
  return isLocalizableFieldType(field.type) && field.locale !== false;
}

function projectObject(schema: ValueTypeNode | undefined, value: unknown): JsonValue | undefined {
  if (!schema?.fields || !isRecord(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  let any = false;
  for (const field of schema.fields) {
    if (!included(field) || !Object.hasOwn(value, field.key)) continue;
    const projected = projectTranslatableValue(field.type, field, value[field.key]);
    if (projected === undefined) continue;
    result[field.key] = projected;
    any = true;
  }
  return any ? result : undefined;
}

function projectArray(schema: ValueTypeNode | undefined, value: unknown): JsonValue | undefined {
  if (!schema?.items || !Array.isArray(value)) return undefined;
  if (!included(schema.items)) return undefined;
  let any = false;
  const items = value.map((item) => {
    const projected = projectTranslatableValue(schema.items!.type, schema.items, item);
    if (projected === undefined) return emptyProjected(schema.items!.type);
    any = true;
    return projected;
  });
  return any ? items : undefined;
}

function emptyProjected(type: string): JsonValue {
  return localeBehavior(type)?.empty() ?? null;
}

function projectTree(schema: ValueTypeNode | undefined, value: unknown): JsonValue | undefined {
  if (!schema || !Array.isArray(value)) return undefined;
  const nodes = value.map((node) => projectTreeNode(schema, node));
  if (nodes.some((node) => !node)) return undefined;
  if (!nodes.some((node) => node?.any)) return undefined;
  return nodes.map((node) => node!.value);
}

function projectTreeNode(schema: ValueTypeNode, value: unknown): { value: JsonValue; any: boolean } | undefined {
  if (!isRecord(value) || !Array.isArray(value.children)) return undefined;
  const result: Record<string, JsonValue> = {};
  let any = false;
  for (const field of schema.fields ?? []) {
    if (!included(field) || !Object.hasOwn(value, field.key)) continue;
    const projected = projectTranslatableValue(field.type, field, value[field.key]);
    if (projected === undefined) continue;
    result[field.key] = projected;
    any = true;
  }
  const children = (value.children as unknown[]).map((child) => projectTreeNode(schema, child));
  if (children.some((child) => !child)) return undefined;
  if (children.some((child) => child?.any)) any = true;
  result.children = children.map((child) => child!.value);
  return { value: result, any };
}

function mergeObject(schema: ValueTypeNode | undefined, source: unknown, translated: unknown): JsonValue {
  if (!isRecord(source)) return (source ?? null) as JsonValue;
  const translatedRecord = isRecord(translated) ? translated : {};
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(source)) result[key] = item as JsonValue;
  for (const field of schema?.fields ?? []) {
    if (!included(field)) continue;
    if (!Object.hasOwn(translatedRecord, field.key) && !Object.hasOwn(source, field.key)) continue;
    result[field.key] = mergeTranslatableValue(field.type, field, ownFieldValue(source, field.key), ownFieldValue(translatedRecord, field.key));
  }
  return result;
}

function mergeArray(schema: ValueTypeNode | undefined, source: unknown, translated: unknown): JsonValue {
  if (!Array.isArray(source) || !schema?.items) return (source ?? null) as JsonValue;
  const translatedItems = Array.isArray(translated) ? translated : [];
  return source.map((item, index) => mergeTranslatableValue(schema.items!.type, schema.items, item, translatedItems[index]));
}

function mergeTree(schema: ValueTypeNode | undefined, source: unknown, translated: unknown): JsonValue {
  if (!Array.isArray(source) || !schema) return (source ?? null) as JsonValue;
  const translatedNodes = Array.isArray(translated) ? translated : [];
  return source.map((node, index) => mergeTreeNode(schema, node, translatedNodes[index]));
}

function mergeTreeNode(schema: ValueTypeNode, source: unknown, translated: unknown): JsonValue {
  if (!isRecord(source)) return (source ?? null) as JsonValue;
  const translatedRecord = isRecord(translated) ? translated : {};
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(source)) {
    if (key === "children") continue;
    result[key] = item as JsonValue;
  }
  for (const field of schema.fields ?? []) {
    if (!included(field) || !Object.hasOwn(translatedRecord, field.key)) continue;
    result[field.key] = mergeTranslatableValue(field.type, field, ownFieldValue(source, field.key), ownFieldValue(translatedRecord, field.key));
  }
  const sourceChildren = Array.isArray(source.children) ? source.children : [];
  const translatedChildren = Array.isArray(translatedRecord.children) ? translatedRecord.children : [];
  result.children = sourceChildren.map((child, index) => mergeTreeNode(schema, child, translatedChildren[index]));
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

type LocaleBehavior = Readonly<{
  project(value: unknown, schema: ValueTypeNode | undefined): JsonValue | undefined;
  merge(source: unknown, translated: unknown, schema: ValueTypeNode | undefined): JsonValue;
  empty(): JsonValue;
}>;

const identityLocale: LocaleBehavior = {
  project: (value) => value as JsonValue,
  merge: (source, translated) => (translated === undefined ? source : translated) as JsonValue,
  empty: () => null,
};

const localeHandlers = {
  string: identityLocale,
  document: { project: projectDocument, merge: mergeDocument, empty: () => null },
  fields: {
    project: (value, schema) => projectObject(schema, value),
    merge: (source, translated, schema) => mergeObject(schema, source, translated),
    empty: () => ({}),
  },
  array: {
    project: (value, schema) => projectArray(schema, value),
    merge: (source, translated, schema) => mergeArray(schema, source, translated),
    empty: () => [],
  },
  tree: {
    project: (value, schema) => projectTree(schema, value),
    merge: (source, translated, schema) => mergeTree(schema, source, translated),
    empty: () => ({}),
  },
  json: { ...identityLocale, empty: () => [] },
} satisfies Partial<Record<CmsTranslationProjection, LocaleBehavior>>;

function localeBehavior(type: string): LocaleBehavior | undefined {
  if (!isCmsLocalizableValueType(type)) return undefined;
  switch (cmsValueTypeTranslation(type)) {
    case "string": return localeHandlers.string;
    case "document": return localeHandlers.document;
    case "fields": return localeHandlers.fields;
    case "array": return localeHandlers.array;
    case "tree": return localeHandlers.tree;
    case "json": return localeHandlers.json;
    default: return undefined;
  }
}

export function readFieldSchema(type: string, validation: unknown): ValueTypeNode | undefined {
  if (!cmsValueBehavior(type)?.hasSchema) return undefined;
  if (!validation || typeof validation !== "object" || Array.isArray(validation)) return undefined;
  return validation as ValueTypeNode;
}

export function fieldPlainText(type: string, value: unknown) {
  if (!hasCmsInstalledValue(type)) return "";
  return cmsFieldType(type).plainText?.(value) ?? "";
}

export function ownerFieldSearchText(ownerType: string, searchable: boolean, type: string, value: unknown) {
  if (!searchable || ownerType !== "siteModuleEntry") return undefined;
  const plain = fieldPlainText(type, value);
  return plain.trim() ? plain : undefined;
}

export function canonicalOwnerTranslation(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonicalOwnerTranslation);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, item]) => [key, canonicalOwnerTranslation(item)]));
  return value;
}
