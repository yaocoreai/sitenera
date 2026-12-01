import { ownFieldValue } from "./field-value.ts";
import type { JsonValue } from "@platform/schema/index.ts";
import type { CmsValueWalk } from "@service/features/cms/contract/value-walk.ts";
import {
  fieldKeyPattern,
  resolveTableColumns,
  treeReservedFieldKeys,
  validateColumnForm,
  validateItemLimits,
  validateOptions,
  validateStableIdField,
  validateTableColumns,
  validateTreeMaxDepth,
  validateValueTypeShape,
  validateValueTypeValue,
  type ValueTypeNode,
} from "./types.ts";
import { isPointArea, isPoints, pointListCountValid, pointListLimitsValid } from "@service/features/cms/contract/point.ts";
import { cmsSliderRange, isCmsSliderUnit } from "@service/features/cms/contract/slider.ts";
import { cmsDeclaredModuleReference } from "./resource-ref.ts";
import { cmsInstalledValue } from "../type-registry.ts";

export const cmsEmbeds = ["none", "editor", "structured", "inline", "column"] as const;
export type CmsEmbed = (typeof cmsEmbeds)[number];

const cmsEmbedFacts = {
  none: { editor: false, inline: false, column: false, structured: false },
  editor: { editor: true, inline: false, column: false, structured: false },
  structured: { editor: false, inline: false, column: false, structured: true },
  inline: { editor: false, inline: true, column: false, structured: false },
  column: { editor: false, inline: false, column: true, structured: false },
} as const satisfies Record<CmsEmbed, { editor: boolean; inline: boolean; column: boolean; structured: boolean }>;

export function cmsEmbedFact(embed: CmsEmbed) {
  return cmsEmbedFacts[embed];
}

const cmsEmbedValueLists = {
  none: false,
  editor: true,
  structured: true,
  column: false,
  inline: false,
} as const satisfies Record<CmsEmbed, boolean>;

export function cmsEmbedListsValues(embed: CmsEmbed) {
  return cmsEmbedValueLists[embed];
}

export const cmsValueReleases = ["editor", "delete", "strip", "keep"] as const;
export type CmsValueRelease = (typeof cmsValueReleases)[number];

export type CmsValueBehavior = Readonly<{
  embed: CmsEmbed;
  many: boolean;
  item: string | null;
  resource: string | null;
  structuredRoot: boolean;
  itemSchema: boolean;
  hasSchema: boolean;
  optionSchema: boolean;
  siblingDefaults: boolean;
  walk: CmsValueWalk;
  storeCheck: boolean;
  trimText: boolean;
  release: CmsValueRelease;
  invalid: string;
  validate(value: unknown, node: ValueTypeNode, scope?: unknown): boolean;
  schema(node: ValueTypeNode, path: string): void;
  normalize(value: unknown): unknown;
  read(stored: JsonValue): JsonValue;
  textOf(value: unknown): string | null;
}>;

type WalkDerivedBehavior = "structuredRoot" | "itemSchema" | "siblingDefaults";
type BehaviorInput = Partial<Omit<CmsValueBehavior, "validate" | "schema" | "release" | "invalid" | WalkDerivedBehavior>> & Pick<CmsValueBehavior, "embed" | "validate" | "release" | "invalid"> & {
  schema?: CmsValueBehavior["schema"];
};

function identity(value: unknown) {
  return value;
}

function readStored(stored: JsonValue): JsonValue {
  return stored;
}

function textOfEmpty(): null {
  return null;
}

const walkBehavior = {
  none: { structuredRoot: false, itemSchema: false, siblingDefaults: false },
  object: { structuredRoot: true, itemSchema: false, siblingDefaults: true },
  array: { structuredRoot: true, itemSchema: true, siblingDefaults: false },
  tree: { structuredRoot: true, itemSchema: false, siblingDefaults: false },
} as const satisfies Record<CmsValueWalk, { readonly structuredRoot: boolean; readonly itemSchema: boolean; readonly siblingDefaults: boolean }>;

export function buildCmsValueBehavior(input: BehaviorInput): CmsValueBehavior {
  const walk = input.walk ?? "none";
  const derived = walkBehavior[walk];
  return {
    embed: input.embed,
    many: input.many ?? false,
    item: input.item ?? null,
    resource: input.resource ?? null,
    structuredRoot: derived.structuredRoot,
    itemSchema: derived.itemSchema,
    hasSchema: walk !== "none" || input.hasSchema === true,
    optionSchema: input.optionSchema ?? false,
    siblingDefaults: derived.siblingDefaults,
    walk,
    storeCheck: input.storeCheck ?? false,
    trimText: input.trimText ?? true,
    release: input.release,
    invalid: input.invalid,
    validate: input.validate,
    schema: input.schema ?? schemaLeaf,
    normalize: input.normalize ?? identity,
    read: input.read ?? readStored,
    textOf: input.textOf ?? textOfEmpty,
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function schemaLeaf(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, {});
}

export function schemaSlider(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, { range: true });
  if (!cmsSliderRange(node)) throw new Error(`Invalid slider range: ${path}`);
  if (node.unit !== undefined && !isCmsSliderUnit(node.unit)) throw new Error(`Invalid slider unit: ${path}`);
}

export function schemaPoint(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, { area: true });
  if (!isPointArea(node.area)) throw new Error(`Invalid point area: ${path}`);
  if (node.type === "points" && !pointListLimitsValid(node)) throw new Error(`Invalid points item limits: ${path}`);
}

export function validatePoints(value: unknown, node: ValueTypeNode): boolean {
  return isPoints(value) && pointListCountValid(value.length, node);
}

function rejectUnused(node: ValueTypeNode, path: string, allowed: Readonly<{ fields?: boolean; items?: boolean; columns?: boolean; columnForm?: boolean; reference?: boolean; options?: boolean; maxDepth?: boolean; range?: boolean; area?: boolean }>) {
  if (!allowed.fields && node.fields !== undefined) throw new Error(`Only object and tree value types can declare fields: ${path}`);
  if (!allowed.items && node.items !== undefined) throw new Error(`Only array value types can declare items: ${path}`);
  if (!allowed.maxDepth && node.maxDepth !== undefined) throw new Error(`Only tree value types can declare maxDepth: ${path}`);
  if (!allowed.columns && node.columns !== undefined) throw new Error(`Only table value types can declare columns: ${path}`);
  if (!allowed.columnForm && node.columnForm !== undefined) throw new Error(`Only table value types can declare columnForm: ${path}`);
  if (!allowed.reference && node.reference !== undefined) throw new Error(`Only module value types can declare reference: ${path}`);
  if (!allowed.options && node.options !== undefined) throw new Error(`Only select value types can declare options: ${path}`);
  if (!allowed.area && node.area !== undefined) throw new Error(`Only point and points value types can declare an area: ${path}`);
  if (!allowed.range && (node.min !== undefined || node.max !== undefined || node.step !== undefined || node.unit !== undefined)) throw new Error(`Only slider value types can declare a range: ${path}`);
}

export function schemaObject(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, { fields: true });
  if (!Array.isArray(node.fields)) throw new Error(`Object value type requires fields: ${path}`);
  const keys = new Set<string>();
  for (const field of node.fields) {
    if (typeof field.key !== "string" || field.key.length > 128 || !fieldKeyPattern.test(field.key) || keys.has(field.key)) throw new Error(`Invalid or duplicate value type field: ${path}.${field.key}`);
    keys.add(field.key);
    validateValueTypeShape(field, `${path}.${field.key}`);
  }
}

export function schemaTree(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, { fields: true, maxDepth: true });
  if (!Array.isArray(node.fields)) throw new Error(`Tree value type requires fields: ${path}`);
  const keys = new Set<string>();
  for (const field of node.fields) {
    if (treeReservedFieldKeys.has(field.key)) throw new Error(`Tree field key is reserved: ${path}.${field.key}`);
    if (typeof field.key !== "string" || field.key.length > 128 || !fieldKeyPattern.test(field.key) || keys.has(field.key)) throw new Error(`Invalid or duplicate value type field: ${path}.${field.key}`);
    keys.add(field.key);
    validateValueTypeShape(field, `${path}.${field.key}`);
  }
  validateItemLimits(node, path);
  validateTreeMaxDepth(node.maxDepth, path);
}

export function schemaArray(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, { items: true });
  if (!node.items) throw new Error(`Array value type requires items: ${path}`);
  validateValueTypeShape(node.items, `${path}.items`);
  validateItemLimits(node, path);
  if (node.presentation?.stableId) {
    if (node.items.type !== "object") throw new Error(`Stable-id array items must be objects: ${path}`);
    validateStableIdField(node.items, path);
  }
}

export function schemaTable(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, { columns: true, columnForm: true });
  validateTableColumns(node.columns, path);
  validateColumnForm(node.columnForm, path);
  if (!node.columns?.length && !node.columnForm) throw new Error(`Table value type requires columns or columnForm: ${path}`);
  validateItemLimits(node, path);
}

export function schemaSelect(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, { options: true });
  validateOptions(node.options, path);
}

export function schemaModule(node: ValueTypeNode, path: string) {
  rejectUnused(node, path, { reference: true });
  if (!cmsDeclaredModuleReference(node.reference?.trim() ?? "")) throw new Error(`Module value type requires reference: ${path}`);
}

export function validateObject(value: unknown, node: ValueTypeNode) {
  if (!isRecord(value)) return false;
  const fields = new Map((node.fields ?? []).map((child) => [child.key, child]));
  return Object.keys(value).every((key) => fields.has(key)) && [...fields.values()].every((child) => ownFieldValue(value, child.key) === undefined ? !child.required : validateValueTypeValue(child, value[child.key], value));
}

export function validateArray(value: unknown, node: ValueTypeNode) {
  if (!Array.isArray(value) || value.length < (node.minItems ?? 0) || value.length > (node.maxItems ?? Number.POSITIVE_INFINITY)) return false;
  if (node.presentation?.stableId) {
    if (value.some((item, index) => !isRecord(item) || item.id !== String(index + 1))) return false;
  }
  return Boolean(node.items) && value.every((item) => validateValueTypeValue(node.items!, item, item));
}

export function cmsValueBehavior(type: string): CmsValueBehavior | undefined {
  return cmsInstalledValue(type)?.behavior;
}

export function cmsValueWalks(behavior: CmsValueBehavior | undefined): boolean {
  return behavior !== undefined && behavior.walk !== "none";
}
