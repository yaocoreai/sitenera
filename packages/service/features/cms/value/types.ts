import { ownFieldValue } from "./field-value.ts";
import { cmsFieldKeyPattern, cmsTreeReservedFieldKeys, parseCmsColumnForm } from "@service/features/cms/contract/field-key.ts";
import { isCmsTableValue } from "@service/features/cms/contract/table-value.ts";
import { cmsLocalizableValueTypeNames, isCmsLocalizableValueType } from "@service/features/cms/contract/localizable-types.ts";
import { isCmsPriceAmount, roundCmsPriceAmount } from "@service/features/cms/contract/price.ts";
import { cmsSelectOptionKey, readCmsSelectOption } from "@service/features/cms/contract/select-option.ts";
import { isCmsValueTypeName } from "@service/features/cms/contract/value-type.ts";
import { hasCmsInstalledValue } from "../type-registry.ts";
import { cmsValueBehavior } from "./behavior.ts";
import { validatePointDefaults } from "../contract/point.ts";

export { cmsLocalizableValueTypeNames, isCmsLocalizableValueType };

export type ValueTypeName = string;
export type ValueTypePresentation = Readonly<{ control?: string; sortable?: boolean; stableId?: boolean }>;
export type ValueTypeOption = Readonly<{ label: string; value: string | number }>;
export type TableColumnDefinition = string;
export type TableColumns = readonly [string, ...string[]];
export type ValueTypeNode = Readonly<{
  type: ValueTypeName;
  fields?: readonly ValueTypeFieldDefinition[];
  items?: ValueTypeNode;
  columns?: readonly TableColumnDefinition[];
  columnForm?: string;
  reference?: string;
  options?: readonly ValueTypeOption[];
  minItems?: number;
  maxItems?: number;
  maxDepth?: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  area?: string;
  locale?: boolean;
  presentation?: ValueTypePresentation;
}>;
export type ValueTypeFieldDefinition = ValueTypeNode & Readonly<{ key: string; label?: string; description?: string; required?: boolean; default?: unknown }>;

export const fieldKeyPattern = cmsFieldKeyPattern;
export const treeReservedFieldKeys = cmsTreeReservedFieldKeys;

export const roundPriceAmount = roundCmsPriceAmount;
export const isPriceAmount = isCmsPriceAmount;
export { readCmsSelectOption };

export function isValueTypeName(value: unknown): value is string {
  return typeof value === "string" && (isCmsValueTypeName(value) || hasCmsInstalledValue(value));
}

export function validateValueTypeNode(node: ValueTypeNode, path: string, root = false): void {
  validateValueTypeShape(node, path, root);
  validateLocalizedArrayIdentity(node, path);
}

export function validateValueTypeShape(node: ValueTypeNode, path: string, root = false): void {
  if (!isValueTypeName(node.type)) throw new Error(`Invalid value type: ${path}`);
  const behavior = cmsValueBehavior(node.type);
  if (!behavior) throw new Error(`Invalid value type: ${path}`);
  if (node.locale !== undefined && typeof node.locale !== "boolean") throw new Error(`Invalid value type locale flag: ${path}`);
  if (node.locale && !isCmsLocalizableValueType(node.type)) throw new Error(`Value type cannot be localized: ${path}`);
  validatePresentation(node, behavior.itemSchema, path);
  if (root && !behavior.structuredRoot) throw new Error(`Structured value type root must be object, array, or tree: ${path}`);
  behavior.schema(node, path);
  if ("default" in node) validatePointDefaults(node, node.default, path);
  validateNodeDefaults(node, path);
}

function validatePresentation(node: ValueTypeNode, itemSchema: boolean, path: string) {
  const presentation = node.presentation;
  if (!presentation) return;
  if (Object.keys(presentation).some((key) => !["control", "sortable", "stableId"].includes(key))) throw new Error(`Invalid value type presentation: ${path}`);
  if (presentation.control !== undefined && (!presentation.control.trim())) throw new Error(`Invalid value type presentation control: ${path}`);
  if (presentation.sortable !== undefined && typeof presentation.sortable !== "boolean") throw new Error(`Invalid value type presentation sortable: ${path}`);
  if (presentation.stableId !== undefined && (!itemSchema || typeof presentation.stableId !== "boolean")) throw new Error(`Invalid value type presentation stableId: ${path}`);
}

export function validateTableValue(columns: readonly TableColumnDefinition[], value: unknown): boolean {
  return isCmsTableValue(value, columns.length);
}

export function resolveTableColumns(
  definition: Pick<ValueTypeNode, "columns" | "columnForm">,
  scope: unknown,
): readonly string[] {
  const source = parseCmsColumnForm(definition.columnForm);
  if (!source) return definition.columns ?? [];
  if (!isRecord(scope)) return [];
  const value = ownFieldValue(scope, source.field);
  if (!source.key) {
    if (typeof value === "string") return [value];
    return Array.isArray(value) && value.every((item) => typeof item === "string")
      ? value
      : [];
  }
  return Array.isArray(value) && value.every((item) => isRecord(item) && typeof item[source.key!] === "string")
    ? value.map((item) => (item as Readonly<Record<string, string>>)[source.key!]!)
    : [];
}

export function validateValueTypeValue(node: ValueTypeNode, value: unknown, scope?: unknown): boolean {
  const field = node as ValueTypeNode & Readonly<{ key?: unknown; required?: unknown }>;
  if (value === null && typeof field.key === "string" && field.required !== true) return true;
  if (node.type.startsWith("custom.")) return false;
  const behavior = cmsValueBehavior(node.type);
  if (!behavior) return false;
  return behavior.validate(value, node, scope);
}

function validateNodeDefaults(node: ValueTypeNode, path: string) {
  const scope = cmsValueBehavior(node.type)?.siblingDefaults
    ? Object.fromEntries((node.fields ?? []).flatMap((field) => field.default === undefined ? [] : [[field.key, field.default]]))
    : undefined;
  for (const field of node.fields ?? []) {
    if (field.default !== undefined && !validateValueTypeValue(field, field.default, scope)) throw new Error(`Invalid value type field default: ${path}.${field.key}`);
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateTreeMaxDepth(maxDepth: number | undefined, path: string) {
  if (maxDepth !== undefined && (!Number.isSafeInteger(maxDepth) || maxDepth < 1))
    throw new Error(`Invalid tree maxDepth: ${path}`);
}

export function validateTreeValue(node: ValueTypeNode, value: unknown): boolean {
  if (!Array.isArray(value) || value.length < (node.minItems ?? 0) || value.length > (node.maxItems ?? Number.POSITIVE_INFINITY)) return false;
  const fields = new Map((node.fields ?? []).map((field) => [field.key, field]));
  const maxDepth = node.maxDepth;
  const visit = (nodes: unknown, depth: number): boolean => {
    if (!Array.isArray(nodes)) return false;
    if (maxDepth !== undefined && depth > maxDepth) return nodes.length === 0;
    return nodes.every((item, index) => {
      if (!isRecord(item) || item.id !== String(index + 1) || !Array.isArray(item.children)) return false;
      if (Object.keys(item).some((key) => key !== "id" && key !== "children" && !fields.has(key))) return false;
      const fieldsMatch = [...fields.values()].every((field) => {
        const fieldValue = ownFieldValue(item, field.key);
        return fieldValue === undefined ? field.required !== true : validateValueTypeValue(field, fieldValue, item);
      });
      return fieldsMatch && visit(item.children, depth + 1);
    });
  };
  return visit(value, 1);
}

export function validateTableColumns(columns: readonly TableColumnDefinition[] | undefined, path: string) {
  if (columns !== undefined && (!columns.length || columns.some((column) => typeof column !== "string" || !column.trim()))) throw new Error(`Invalid table columns: ${path}`);
}

export function validateColumnForm(columnForm: string | undefined, path: string) {
  if (columnForm !== undefined && !parseCmsColumnForm(columnForm)) throw new Error(`Invalid table columnForm: ${path}`);
}

export function validateOptions(options: readonly ValueTypeOption[] | undefined, path: string) {
  if (!options?.length) throw new Error(`Select value type requires options: ${path}`);
  const values = new Set<string>();
  for (const option of options) {
    const parsed = readCmsSelectOption(option);
    if (!parsed) {
      const label = option && typeof option === "object" && !Array.isArray(option) ? (option as { label?: unknown }).label : undefined;
      if (typeof label === "string" && label.trim()) throw new Error(`Select option requires a string or number value: ${path}`);
      throw new Error(`Select option requires label: ${path}`);
    }
    const key = cmsSelectOptionKey(parsed.value);
    if (values.has(key)) throw new Error(`Duplicate select option value: ${path}`);
    values.add(key);
  }
}

export function validateItemLimits(node: ValueTypeNode, path: string) {
  for (const [name, value] of [["minItems", node.minItems], ["maxItems", node.maxItems]] as const)
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new Error(`Invalid ${name}: ${path}`);
  if (node.minItems !== undefined && node.maxItems !== undefined && node.minItems > node.maxItems) throw new Error(`minItems exceeds maxItems: ${path}`);
}

function validateLocalizedArrayIdentity(node: ValueTypeNode, path: string): boolean {
  let childLocalized = Boolean(node.items && validateLocalizedArrayIdentity(node.items, `${path}.items`));
  for (const field of node.fields ?? []) {
    if (validateLocalizedArrayIdentity(field, `${path}.${field.key}`)) childLocalized = true;
  }
  if (cmsValueBehavior(node.type)?.itemSchema && childLocalized) {
    if (!node.presentation?.stableId) throw new Error(`Array with localized fields requires stable ids: ${path}`);
    if (node.items?.type !== "object") throw new Error(`Array with localized fields requires object items: ${path}`);
    validateStableIdField(node.items, path);
  }
  return node.locale === true || childLocalized;
}

export function validateStableIdField(items: ValueTypeNode, path: string) {
  const id = items.fields?.find((field) => field.key === "id");
  if (!id || id.type !== "text" || id.required !== true) throw new Error(`Stable-id array requires a required text id field: ${path}`);
}
