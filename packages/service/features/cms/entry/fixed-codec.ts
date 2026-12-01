import { cmsFieldType } from "../type-registry.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import { cmsValueBehavior } from "../value/behavior.ts";
import { cmsResource } from "../value/resources.ts";
import type { ModelField } from "./model-fields.ts";

export function encodeFixedValue(field: ModelField, value: JsonValue): string | number | null {
  if (value === null) return null;
  const spec = cmsFieldType(field.type);
  const { storage, many } = spec;
  if (many || storage === "json") return JSON.stringify(canonicalizeStoredValue(field.definition, value));
  if (storage === "boolean") {
    if (typeof value !== "boolean") throw new Error(`Invalid boolean value: ${field.key}`);
    return value ? 1 : 0;
  }
  if (storage === "real") {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid numeric value: ${field.key}`);
    return value;
  }
  if (storage === "integer") {
    const scale = cmsFieldType(field.type).column.scale;
    if (!scale) throw new Error(`Invalid numeric value: ${field.key}`);
    try { return encodeScaledInteger(value, scale); }
    catch { throw new Error(`Invalid numeric value: ${field.key}`); }
  }
  if (storage === "refId") {
    if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string") throw new Error(`Invalid reference value: ${field.key}`);
    return value.id;
  }
  if (typeof value !== "string") throw new Error(`Invalid text value: ${field.key}`);
  return spec.canonical ? canonicalStoredText(field.type, value) : value;
}

export function canonicalStoredText(type: string, value: string): string {
  const behavior = cmsValueBehavior(type);
  const text = behavior?.trimText === false ? value : value.trim();
  const normalized = behavior?.normalize(text);
  return typeof normalized === "string" ? normalized : text;
}

type StoredNode = { type?: unknown; key?: unknown; fields?: unknown; items?: unknown };

function canonicalizeStoredValue(node: StoredNode, value: JsonValue): JsonValue {
  if (value === null || typeof node.type !== "string") return value;
  const spec = cmsFieldType(node.type);
  const behavior = cmsValueBehavior(node.type);
  if (spec.canonical && behavior) {
    if (spec.storage === "text" && typeof value === "string") return canonicalStoredText(node.type, value);
    return behavior.normalize(value) as JsonValue;
  }
  const walk = behavior?.walk;
  if (walk === "object" && isRecord(value)) return canonicalizeFields(node.fields, value) ?? value;
  if (walk === "array" && Array.isArray(value) && isStoredNode(node.items)) return canonicalizeList(node.items, value);
  if (walk === "tree" && Array.isArray(value)) return canonicalizeTree(node.fields, value);
  return value;
}

function canonicalizeFields(fields: unknown, value: Readonly<Record<string, JsonValue>>): Record<string, JsonValue> | undefined {
  if (!Array.isArray(fields)) return undefined;
  let changed = false;
  const next = { ...value };
  for (const field of fields) {
    if (!isStoredNode(field) || typeof field.key !== "string" || !Object.hasOwn(value, field.key)) continue;
    const current = value[field.key]!;
    const rewritten = canonicalizeStoredValue(field, current);
    if (rewritten !== current) {
      next[field.key] = rewritten;
      changed = true;
    }
  }
  return changed ? next : undefined;
}

function canonicalizeList(item: StoredNode, value: readonly JsonValue[]): JsonValue {
  let changed = false;
  const next = value.map((entry) => {
    const rewritten = canonicalizeStoredValue(item, entry);
    if (rewritten !== entry) changed = true;
    return rewritten;
  });
  return changed ? next : value;
}

function canonicalizeTree(fields: unknown, value: readonly JsonValue[]): JsonValue {
  let changed = false;
  const next = value.map((entry) => {
    if (!isRecord(entry)) return entry;
    const rewrittenFields = canonicalizeFields(fields, entry);
    const children = entry.children;
    const rewrittenChildren = Array.isArray(children) ? canonicalizeTree(fields, children) : children;
    if (!rewrittenFields && rewrittenChildren === children) return entry;
    changed = true;
    return { ...(rewrittenFields ?? entry), children: rewrittenChildren };
  });
  return changed ? next : value;
}

function isStoredNode(value: unknown): value is StoredNode & { type: string } {
  return isRecord(value) && typeof value.type === "string";
}

function isRecord(value: unknown): value is Record<string, JsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function decodeFixedValue(field: ModelField, value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  const { storage, many } = cmsFieldType(field.type);
  if (many || storage === "json") return JSON.parse(String(value)) as JsonValue;
  if (storage === "boolean") return Boolean(value);
  if (storage === "real") return Number(value);
  if (storage === "integer") {
    const scale = cmsFieldType(field.type).column.scale;
    if (!scale || typeof value !== "number") throw new Error(`Invalid numeric value: ${field.key}`);
    return decodeScaledInteger(value, scale);
  }
  if (storage === "refId") return readStoredResourceRef(field.type, String(value), field.reference);
  return String(value);
}

export function encodeScaledInteger(value: unknown, scale: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !powerOfTen(scale)) throw new Error("Invalid numeric value");
  if (decimalPlaces(value) > Math.round(Math.log10(scale))) throw new Error("Invalid numeric value");
  const minor = Math.round(value * scale);
  if (!Number.isSafeInteger(minor)) throw new Error("Invalid numeric value");
  return minor;
}

export function decodeScaledInteger(stored: number, scale: number): number {
  if (!Number.isSafeInteger(stored) || !powerOfTen(scale)) throw new Error("Invalid numeric value");
  const places = Math.round(Math.log10(scale));
  const sign = stored < 0 ? "-" : "";
  const abs = Math.abs(stored);
  return Number(`${sign}${Math.trunc(abs / scale)}.${String(abs % scale).padStart(places, "0")}`);
}

function powerOfTen(scale: number) {
  return Number.isInteger(scale) && scale >= 10 && 10 ** Math.round(Math.log10(scale)) === scale;
}

function decimalPlaces(value: number) {
  const text = Object.is(value, -0) ? "0" : value.toString();
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) return Number.POSITIVE_INFINITY;
  const fraction = match[3]?.length ?? 0;
  const exponent = match[4] ? Number(match[4]) : 0;
  return Math.max(0, fraction - exponent);
}

function readStoredResourceRef(
  type: string,
  id: string,
  moduleReference?: string | null,
): JsonValue | null {
  const behavior = cmsValueBehavior(type);
  if (!behavior?.resource || !id) return null;
  return cmsResource(behavior.resource).toRef({
    id,
    fieldType: type,
    itemType: behavior.item,
    moduleKey: moduleReference,
  });
}
