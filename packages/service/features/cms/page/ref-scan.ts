import type { JsonValue } from "@platform/schema/index.ts";
import { cmsValueBehavior, type CmsEmbed } from "../value/behavior.ts";

export type CmsRefKey = Readonly<{ reference: string; id: string }>;

export function collectRefs(values: readonly unknown[], matches: (reference: string) => boolean) {
  const found = new Map<string, CmsRefKey>();
  for (const value of values) visit(value, matches, found);
  return [...found.values()];
}

type FieldRefCollector = (
  value: unknown,
  fieldType: string,
  embeds: ReadonlySet<string>,
  matches: (reference: string) => boolean,
) => CmsRefKey[];

const knownFieldRefCollectors = {
  none: () => [],
  column: (value, _fieldType, _embeds, matches) => collectRefs([value], matches),
  inline: (value, _fieldType, _embeds, matches) => collectRefs([value], matches),
  editor: (value, fieldType, embeds, matches) => collectTypedValueRefs(value, fieldType, embeds, matches),
  structured: (value, fieldType, embeds, matches) => collectTypedValueRefs(value, fieldType, embeds, matches),
} satisfies Record<CmsEmbed, FieldRefCollector>;

const typedRefCollectors = {
  none: () => [],
  column: () => [],
  inline: () => [],
  editor: (value: unknown, matches: (reference: string) => boolean) => editorRefs(value, matches),
  structured: (value: unknown, matches: (reference: string) => boolean) => collectRefs([value], matches),
} satisfies Record<CmsEmbed, (value: unknown, matches: (reference: string) => boolean) => CmsRefKey[]>;

export function collectTypedValueRefs(
  value: unknown,
  fieldType: string,
  embeds: ReadonlySet<string>,
  matches: (reference: string) => boolean,
) {
  const behavior = cmsValueBehavior(fieldType);
  if (!behavior || !embeds.has(fieldType)) return [];
  return typedRefCollectors[behavior.embed](value, matches);
}

export function collectKnownFieldRefs(
  value: unknown,
  fieldType: string,
  embeds: ReadonlySet<string>,
  matches: (reference: string) => boolean,
) {
  const behavior = cmsValueBehavior(fieldType);
  if (!behavior) return [];
  return knownFieldRefCollectors[behavior.embed](value, fieldType, embeds, matches);
}

export function parseStoredJson(value: string | null | undefined): JsonValue {
  if (typeof value !== "string" || !value) return null;
  try {
    return JSON.parse(value) as JsonValue;
  } catch {
    return null;
  }
}

function editorRefs(value: unknown, matches: (reference: string) => boolean) {
  const found = new Map<string, CmsRefKey>();
  collectEditor(value, matches, found);
  return [...found.values()];
}

function visit(value: unknown, matches: (reference: string) => boolean, found: Map<string, CmsRefKey>) {
  if (!value || typeof value !== "object") return;
  if (isEditor(value)) {
    collectEditor(value, matches, found);
    return;
  }
  if (take(value, matches, found)) return;
  if (Array.isArray(value)) {
    for (const item of value) visit(item, matches, found);
    return;
  }
  const record = value as Record<string, unknown>;
  const selector = typeof record.re === "string" ? record.re.trim() : "";
  const skipCustom = selector !== "" && selector !== "custom";
  for (const [key, item] of Object.entries(record)) {
    if (skipCustom && key === "custom") continue;
    visit(item, matches, found);
  }
}

function isEditor(value: unknown): value is { content: unknown; references: unknown[] } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return "content" in record && Array.isArray(record.references);
}

function collectEditor(value: unknown, matches: (reference: string) => boolean, found: Map<string, CmsRefKey>) {
  if (!isEditor(value)) return;
  for (const item of value.references) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (row.type === "link") {
      take(row.value, matches, found);
      continue;
    }
    take(row, matches, found);
  }
}

function take(value: unknown, matches: (reference: string) => boolean, found: Map<string, CmsRefKey>) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.reference !== "string" || typeof record.id !== "string" || !record.id) return false;
  if (matches(record.reference)) found.set(`${record.reference}\0${record.id}`, { reference: record.reference, id: record.id });
  return true;
}
