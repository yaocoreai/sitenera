import { listAllSiteModules } from "@admin/features/cms/modules/lib/site-modules";
import { cmsDefinitionOwners, cmsDefinitionTargets, type CmsDefinitionOwner, type CmsDefinitionTarget } from '../../contract/field-owner.ts';
import { cmsResourceDeclaresReference, cmsResourceFacts, type CmsFixedResourceName, type CmsResourceName } from '../../contract/resource-name.ts';
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsJsonValueType, type CmsStringValueType } from '../../contract/translation-projection.ts';
import { cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsModuleValueTypeName, type CmsResourceValueTypeName } from '../../contract/value-resource.ts';
import type { CmsBranchValueType } from '../../contract/value-walk.ts';
import { isParagraphSetting } from '../../contract/setting-content.ts';
import { cmsSettingTypes, type CmsSettingType, type SettingField, type ValueTypeField, type ValueTypeNode } from './settings';
import { listAllFieldDefinitions } from "../../field/lib/field-list";
import { msg } from "@admin/common/i18n";

function knownSettingType(type: string | undefined): CmsSettingType | undefined {
  return type && (cmsSettingTypes as readonly string[]).includes(type) ? type as CmsSettingType : undefined;
}

type BindingShape = "object" | "array" | "reference" | "table" | "type";

const walkBindingShape = {
  object: "object",
  array: "array",
  tree: "type",
} satisfies Record<CmsBranchValueType, BindingShape>;

const moduleBindingShape = {
  module: "reference",
  modules: "type",
} satisfies Record<CmsModuleValueTypeName, BindingShape>;

const resourceBindingShape = {
  asset: "type",
} satisfies Record<CmsFixedResourceName, BindingShape>;

type DeclaringResource = {
  [Name in CmsResourceName]: (typeof cmsResourceFacts)[Name]["declaresReference"] extends true ? Name : never
}[CmsResourceName];
type ModuleIsOnlyDeclaringResource = [DeclaringResource] extends ["module"]
  ? ["module"] extends [DeclaringResource] ? true : never
  : never;
const moduleIsOnlyDeclaringResource: ModuleIsOnlyDeclaringResource = true;
void moduleIsOnlyDeclaringResource;

type BindingScalar = Exclude<CmsSettingType, CmsBranchValueType | CmsResourceValueTypeName>;

const scalarBindingShape = {
  table: "table",
  text: "type",
  textarea: "type",
  markdown: "type",
  rich: "type",
  html: "type",
  code: "type",
  number: "type",
  slider: "type",
  point: "type",
  points: "type",
  switch: "type",
  select: "type",
  color: "type",
  date: "type",
  time: "type",
  datetime: "type",
  json: "type",
  price: "type",
  link: "type",
  links: "type",
  paragraph: "type",
} satisfies Record<BindingScalar, BindingShape>;

const bindingShape = {} as Record<CmsSettingType, BindingShape>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  const walk = shape?.walk;
  if (walk && walk !== "none") bindingShape[type] = walkBindingShape[walk];
  else if (shape?.resource && cmsResourceDeclaresReference(shape.resource)) bindingShape[type] = moduleBindingShape[type as CmsModuleValueTypeName];
  else if (shape?.resource) bindingShape[type] = resourceBindingShape[shape.resource as CmsFixedResourceName];
  else bindingShape[type] = scalarBindingShape[type as BindingScalar];
}

function shapeOf(type: string | undefined): BindingShape {
  const known = knownSettingType(type);
  return known ? bindingShape[known] : "type";
}

const structuredBindingShape = {
  object: true,
  array: true,
  reference: false,
  table: false,
  type: false,
} satisfies Record<BindingShape, boolean>;

function structuredShape(shape: BindingShape) {
  return structuredBindingShape[shape];
}

export type SettingBindingDescriptor = Readonly<{
  path: string;
  label: string;
  type: string;
  reference?: string;
  columns?: unknown;
  columnForm?: string;
  schemaSignature?: string;
  schema?: ValueTypeNode;
}>;

export function collectSettingBindingTargets(fields: readonly SettingField[], values: Readonly<Record<string, unknown>>) {
  const output: SettingBindingDescriptor[] = [];
  for (const field of fields) {
    if (isParagraphSetting(field)) continue;
    visit(field, values[field.id], field.id, field.label, output);
  }
  return output;
}

const ordinalItemId = /^[1-9]\d*$/;

/** Label for a rendered setting path, including array items that are not stored yet. */
export function settingBindingLabel(fields: readonly SettingField[], path: string) {
  const field = longestField(fields, path);
  if (!field) return undefined;
  if (path === field.id) return field.label;
  return labelUnder(field, path.slice(field.id.length + 1), field.label);
}

function longestField(fields: readonly SettingField[], path: string) {
  let found: SettingField | undefined;
  for (const field of fields) {
    if (isParagraphSetting(field)) continue;
    if (path !== field.id && !path.startsWith(`${field.id}.`)) continue;
    if (!found || field.id.length > found.id.length) found = field;
  }
  return found;
}

function objectBindingLabel(field: SettingField, rest: string, label: string) {
  const child = longestField(field.fields ?? [], rest);
  if (!child) return undefined;
  const childLabel = `${label} / ${child.label}`;
  if (rest === child.id) return childLabel;
  return labelUnder(child, rest.slice(child.id.length + 1), childLabel);
}

function treeBindingLabel(field: SettingField, rest: string, label: string) {
  const dot = rest.indexOf(".");
  if (dot <= 0) return undefined;
  const itemId = rest.slice(0, dot);
  if (!ordinalItemId.test(itemId)) return undefined;
  const childRest = rest.slice(dot + 1);
  const itemLabel = `${label} / ${itemId}`;
  if (childRest === "children" || childRest.startsWith("children.")) {
    const nested = childRest === "children" ? "" : childRest.slice("children.".length);
    return nested ? labelUnder(field, nested, itemLabel) : undefined;
  }
  const child = longestField((field.fields ?? []).filter((item) => item.id !== "id"), childRest);
  if (!child) return undefined;
  const childLabel = `${itemLabel} / ${child.label}`;
  if (childRest === child.id) return childLabel;
  return labelUnder(child, childRest.slice(child.id.length + 1), childLabel);
}

function arrayBindingLabel(field: SettingField, rest: string, label: string) {
  if (!field.items?.fields) return undefined;
  const dot = rest.indexOf(".");
  if (dot <= 0) return undefined;
  const itemId = rest.slice(0, dot);
  if (!ordinalItemId.test(itemId)) return undefined;
  const childRest = rest.slice(dot + 1);
  const child = longestField(field.items.fields.filter((item) => item.id !== "id"), childRest);
  if (!child) return undefined;
  const childLabel = `${label} / ${itemId} / ${child.label}`;
  if (childRest === child.id) return childLabel;
  return labelUnder(child, childRest.slice(child.id.length + 1), childLabel);
}

const walkBindingLabels = {
  object: objectBindingLabel,
  tree: treeBindingLabel,
  array: arrayBindingLabel,
} satisfies Record<CmsBranchValueType, (field: SettingField, rest: string, label: string) => string | undefined>;

type BindingLabel = (field: SettingField, rest: string, label: string) => string | undefined;
const absentBindingLabel: BindingLabel = () => undefined;

type PlainBindingScalar = Exclude<CmsSettingType, "paragraph" | CmsBranchValueType | CmsStringValueType | CmsDocumentValueType | CmsJsonValueType | CmsLinkValueTypeName | CmsResourceValueTypeName>;

const scalarBindingLabels = {
  code: absentBindingLabel,
  number: absentBindingLabel,
  slider: absentBindingLabel,
  point: absentBindingLabel,
  points: absentBindingLabel,
  switch: absentBindingLabel,
  date: absentBindingLabel,
  time: absentBindingLabel,
  datetime: absentBindingLabel,
  color: absentBindingLabel,
  select: absentBindingLabel,
  price: absentBindingLabel,
} satisfies Record<PlainBindingScalar, BindingLabel>;

const resourceBindingLabels = {
  asset: absentBindingLabel,
  module: absentBindingLabel,
} satisfies Record<CmsResourceName, BindingLabel>;

const bindingLabels = {} as Record<CmsSettingType, BindingLabel>;
for (const type of cmsSettingTypes) {
  if (type === "paragraph") bindingLabels[type] = absentBindingLabel;
  else {
    const shape = cmsValueTypeShape(type);
    if (shape.walk !== "none") bindingLabels[type] = walkBindingLabels[shape.walk];
    else if (isCmsValueProjection(type, "string") || isCmsDocumentValueType(type) || isCmsValueProjection(type, "json") || isCmsLinkValueType(type)) bindingLabels[type] = absentBindingLabel;
    else if (shape.resource) bindingLabels[type] = resourceBindingLabels[shape.resource];
    else bindingLabels[type] = scalarBindingLabels[type as PlainBindingScalar];
  }
}

function labelUnder(field: SettingField, rest: string, label: string): string | undefined {
  return bindingLabels[field.type](field, rest, label);
}

function visit(node: SettingField | ValueTypeNode, value: unknown, path: string, label: string, output: SettingBindingDescriptor[]) {
  if (isParagraphSetting(node)) return;
  const schema = toBindingSchema(node);
  output.push({
    path,
    label,
    type: node.type,
    ...('reference' in node && node.reference ? { reference: node.reference } : {}),
    ...('columns' in node && node.columns ? { columns: node.columns } : {}),
    ...('columnForm' in node && node.columnForm ? { columnForm: node.columnForm } : {}),
    ...(schema ? { schema, schemaSignature: settingBindingSchemaSignature(schema) } : {}),
  });
  visitChildren(node, value, path, label, output);
}

type BindingChildVisitor = (node: SettingField | ValueTypeNode, value: unknown, path: string, label: string, output: SettingBindingDescriptor[]) => void;

function visitObjectChildren(node: SettingField | ValueTypeNode, value: unknown, path: string, label: string, output: SettingBindingDescriptor[]) {
  const record = asRecord(value) ?? {};
  for (const child of node.fields ?? []) {
    const key = 'id' in child ? child.id : child.key;
    visit(child, record[key], `${path}.${key}`, `${label} / ${'label' in child && child.label ? child.label : key}`, output);
  }
}

function visitTreeChildren(node: SettingField | ValueTypeNode, value: unknown, path: string, label: string, output: SettingBindingDescriptor[]) {
  if (!Array.isArray(value)) return;
  const fields = node.fields ?? [];
  value.forEach((item, index) => {
    const record = asRecord(item);
    if (!record) return;
    const itemId = String(index + 1);
    const itemPath = `${path}.${itemId}`;
    const itemLabel = `${label} / ${itemId}`;
    for (const child of fields) {
      if (isParagraphSetting(child)) continue;
      const key = 'id' in child ? child.id : child.key;
      if (key === 'id') continue;
      const childLabel = 'label' in child && child.label ? child.label : key;
      visit(child, record[key], `${itemPath}.${key}`, `${itemLabel} / ${childLabel}`, output);
    }
    visitChildren(node, record.children, `${itemPath}.children`, itemLabel, output);
  });
}

function visitArrayChildren(node: SettingField | ValueTypeNode, value: unknown, path: string, label: string, output: SettingBindingDescriptor[]) {
  const itemDefinition = bindingObjectItems(node.items);
  if (!itemDefinition) return;
  const stable = 'id' in node || node.presentation?.stableId === true;
  if (!stable || !Array.isArray(value)) return;
  for (const itemValue of value) {
    const record = asRecord(itemValue);
    if (!record || typeof record.id !== 'string' || !record.id) continue;
    for (const child of itemDefinition.fields ?? []) {
      const key = 'id' in child ? child.id : child.key;
      if (key === 'id') continue;
      visit(child, record[key], `${path}.${record.id}.${key}`, `${label} / ${record.id} / ${'label' in child && child.label ? child.label : key}`, output);
    }
  }
}

const walkBindingChildren = {
  object: visitObjectChildren,
  tree: visitTreeChildren,
  array: visitArrayChildren,
} satisfies Record<CmsBranchValueType, BindingChildVisitor>;

const absentBindingChildren: BindingChildVisitor = () => {};

const scalarBindingChildren = {
  code: absentBindingChildren,
  number: absentBindingChildren,
  slider: absentBindingChildren,
  point: absentBindingChildren,
  points: absentBindingChildren,
  switch: absentBindingChildren,
  date: absentBindingChildren,
  time: absentBindingChildren,
  datetime: absentBindingChildren,
  color: absentBindingChildren,
  select: absentBindingChildren,
  price: absentBindingChildren,
} satisfies Record<PlainBindingScalar, BindingChildVisitor>;

const resourceBindingChildren = {
  asset: absentBindingChildren,
  module: absentBindingChildren,
} satisfies Record<CmsResourceName, BindingChildVisitor>;

const bindingChildren = {} as Record<CmsSettingType, BindingChildVisitor>;
for (const type of cmsSettingTypes) {
  if (type === "paragraph") bindingChildren[type] = absentBindingChildren;
  else {
    const shape = cmsValueTypeShape(type);
    if (shape.walk !== "none") bindingChildren[type] = walkBindingChildren[shape.walk];
    else if (isCmsValueProjection(type, "string") || isCmsDocumentValueType(type) || isCmsValueProjection(type, "json") || isCmsLinkValueType(type)) bindingChildren[type] = absentBindingChildren;
    else if (shape.resource) bindingChildren[type] = resourceBindingChildren[shape.resource];
    else bindingChildren[type] = scalarBindingChildren[type as PlainBindingScalar];
  }
}

function visitChildren(node: SettingField | ValueTypeNode, value: unknown, path: string, label: string, output: SettingBindingDescriptor[]) {
  const known = knownSettingType(node.type);
  if (known) bindingChildren[known](node, value, path, label, output);
}

type BindingObjectNode = Readonly<{ type: 'object'; fields?: readonly (SettingField | ValueTypeField)[] }>;

function bindingObjectItems(node: ValueTypeNode | SettingField['items'] | undefined): BindingObjectNode | undefined {
  if (!node || shapeOf(node.type) !== "object") return undefined;
  return { type: 'object', fields: node.fields };
}

export function settingBindingTypesAreCompatible(target: SettingBindingDescriptor, source: SettingBindingDescriptor) {
  const targetShape = shapeOf(target.type);
  const sourceShape = shapeOf(source.type);
  if (structuredShape(targetShape) && structuredShape(sourceShape)) {
    return Boolean(target.schemaSignature && source.schemaSignature) && target.type === source.type && target.schemaSignature === source.schemaSignature;
  }
  if (targetShape === "reference") return sourceShape === "reference" && target.reference === source.reference;
  if (targetShape === "table") return sourceShape === "table" && stableJson([target.columns, target.columnForm]) === stableJson([source.columns, source.columnForm]);
  return target.type === source.type;
}

export function isBindingSchemaType(type: string) {
  return structuredShape(shapeOf(type));
}

export function canCreateSettingBindingMetaField(target: SettingBindingDescriptor) {
  return isBindingSchemaType(target.type) && Boolean(target.schema);
}

export function settingBindingMetaFieldKey(target: Pick<SettingBindingDescriptor, 'path' | 'label'>) {
  const last = target.path.split('.').at(-1) || target.label;
  const camel = last
    .replace(/[^A-Za-z0-9]+(.)/g, (_, character: string) => character.toUpperCase())
    .replace(/[^A-Za-z0-9]/g, '');
  const key = `${camel.charAt(0).toLowerCase()}${camel.slice(1)}`;
  return /^[a-z][A-Za-z0-9]*$/.test(key) ? key : 'structuredField';
}

export function settingBindingSchemaSignature(schema: ValueTypeNode) {
  const prepared = prepareCreatableSchema(schema);
  const { presentation: _presentation, ...rest } = prepared;
  return stableJson(rest);
}

export function settingBindingStoredSchemaSignature(schema: unknown) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return '';
  const { presentation: _presentation, locale: _locale, ...rest } = schema as ValueTypeNode & { locale?: boolean };
  return stableJson(rest);
}

export function prepareCreatableSchema(schema: ValueTypeNode): ValueTypeNode {
  if (!structuredShape(shapeOf(schema.type))) {
    throw new Error(msg('Binding schema must be object or array'));
  }
  return ensureLocalizedArrayIdentity(schema);
}

function toBindingSchema(node: SettingField | ValueTypeNode): ValueTypeNode | undefined {
  if (!structuredShape(shapeOf(node.type))) return undefined;
  return toValueTypeNode(node);
}

function toValueTypeNode(node: SettingField | ValueTypeNode): ValueTypeNode {
  const type = node.type;
  const fields = node.fields?.map(toValueTypeField);
  const items = node.items ? toValueTypeNode(node.items as SettingField | ValueTypeNode) : undefined;
  return omitUndefined({
    type,
    ...(node.locale ? { locale: true } : {}),
    ...(fields?.length ? { fields } : {}),
    ...(items ? { items } : {}),
    ...('columns' in node && node.columns ? { columns: node.columns } : {}),
    ...('columnForm' in node && typeof node.columnForm === 'string' ? { columnForm: node.columnForm } : {}),
    ...('reference' in node && node.reference ? { reference: node.reference } : {}),
    ...('options' in node && Array.isArray(node.options) ? { options: node.options } : {}),
    ...('minItems' in node && node.minItems !== undefined ? { minItems: node.minItems } : {}),
    ...('maxItems' in node && node.maxItems !== undefined ? { maxItems: node.maxItems } : {}),
    ...('min' in node && typeof node.min === "number" ? { min: node.min } : {}),
    ...('max' in node && typeof node.max === "number" ? { max: node.max } : {}),
    ...('step' in node && typeof node.step === "number" ? { step: node.step } : {}),
    ...(node.area ? { area: node.area } : {}),
    ...('unit' in node && typeof node.unit === "string" && node.unit.trim() ? { unit: node.unit } : {}),
    ...('presentation' in node && node.presentation ? { presentation: node.presentation } : {}),
  });
}

function toValueTypeField(field: SettingField | ValueTypeField): ValueTypeField {
  const key = 'id' in field ? field.id : field.key;
  return omitUndefined({
    ...toValueTypeNode(field),
    key,
    ...('label' in field && field.label ? { label: field.label } : {}),
    ...('description' in field && field.description ? { description: field.description } : {}),
    ...('required' in field && field.required ? { required: true } : {}),
    ...('default' in field && field.default !== undefined ? { default: field.default } : {}),
  }) as ValueTypeField;
}

function ensureLocalizedArrayIdentity(node: ValueTypeNode): ValueTypeNode {
  const fields = node.fields?.map((field) => ({ ...field, ...ensureLocalizedArrayIdentity(field), key: field.key }));
  const items = node.items ? ensureLocalizedArrayIdentity(node.items) : undefined;
  const next = omitUndefined({ ...node, ...(fields ? { fields } : {}), ...(items ? { items } : {}) });
  const objectItems = next.items;
  if (shapeOf(next.type) !== "array" || !nodeIsLocalized(next) || !objectItems || shapeOf(objectItems.type) !== "object") return next;
  const hasId = objectItems.fields?.some((field) => field.key === 'id' && field.type === 'text' && field.required === true);
  return {
    ...next,
    presentation: { ...next.presentation, stableId: true },
    items: {
      ...objectItems,
      fields: hasId ? objectItems.fields : [{ key: 'id', label: msg('ID'), type: 'text', required: true }, ...(objectItems.fields ?? [])],
    },
  };
}

function nodeIsLocalized(node: ValueTypeNode): boolean {
  return node.locale === true
    || Boolean(node.fields?.some((field) => nodeIsLocalized(field)))
    || Boolean(node.items && nodeIsLocalized(node.items));
}

function omitUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

export const createSettingBindingExpression = (sourcePath: string) => `{{ ${sourcePath} | default: setting.value }}`;

// RenderPayload paths that exist independently of Meta Definitions. Setting bindings resolve
// against the same Theme render context as runtime, so these are always copyable.
export const SETTING_BINDING_BUILTIN_VARIABLES = [
  'domain.host',
  'locale',
  'route.path',
  'module.key',
  'entry.id',
  'parentModule.key',
  'parentEntry.id',
  'page.instanceKey',
] as const;

const bindingSourceScopeNames = ["site", "module", "entry"] as const;
type BindingSourceScope = (typeof bindingSourceScopeNames)[number];
type BindingOwner = CmsDefinitionOwner;
type BindingTarget = CmsDefinitionTarget;

const bindingScopeNeedsModule = {
  site: false,
  module: true,
  entry: true,
} satisfies Record<BindingSourceScope, boolean>;

const bindingSourceScopes = {
  site: { site: "site", siteModule: undefined, siteModuleEntry: undefined },
  siteModule: { site: undefined, siteModule: "module", siteModuleEntry: "entry" },
} satisfies Record<BindingOwner, Record<BindingTarget, BindingSourceScope | undefined>>;

function isBindingOwner(value: string): value is BindingOwner {
  return (cmsDefinitionOwners as readonly string[]).includes(value);
}

function isBindingTarget(value: string): value is BindingTarget {
  return (cmsDefinitionTargets as readonly string[]).includes(value);
}

export function settingBindingSourceScope(ownerType: string, targetType: string, ownerId: string, moduleId?: string) {
  if (!isBindingOwner(ownerType) || !isBindingTarget(targetType)) return undefined;
  const scope = bindingSourceScopes[ownerType][targetType];
  if (!scope || !bindingScopeNeedsModule[scope]) return scope;
  return moduleId && ownerId === moduleId ? scope : undefined;
}

export async function loadSettingBindingSources(siteId: string, moduleId?: string, options?: { publicModuleOnly?: boolean }) {
  const [definitions, modules] = await Promise.all([
    listAllFieldDefinitions({
      siteId,
      status: 'active',
      ...(options?.publicModuleOnly ? { ownerType: "siteModule", ownerId: moduleId } : {}),
    }),
    listAllSiteModules(siteId),
  ]);
  const moduleKeys = new Map(modules.map((item) => [item.id, item.key]));
  const output: SettingBindingDescriptor[] = [];
  for (const definition of definitions) {
    const scope = settingBindingSourceScope(definition.ownerType, definition.targetType, definition.ownerId, moduleId);
    if (!scope || (options?.publicModuleOnly && (scope === "site" || definition.visibility === "private"))) continue;
    const schema = definition.validation && typeof definition.validation === 'object' && !Array.isArray(definition.validation)
      ? definition.validation as ValueTypeNode
      : undefined;
    const reference = definition.referenceModuleId ? moduleKeys.get(definition.referenceModuleId) : undefined;
    if (definition.referenceModuleId && !reference) continue;
    const descriptor: SettingBindingDescriptor = {
      path: `${scope}.fields.${definition.key}`,
      label: `${scope} / ${definition.label}`,
      type: definition.type,
      ...(reference ? { reference } : {}),
      ...(shapeOf(definition.type) === "table" && schema ? { columns: schema.columns, ...(typeof schema.columnForm === 'string' ? { columnForm: schema.columnForm } : {}) } : {}),
      ...(schema && structuredShape(shapeOf(definition.type))
        ? { schema, schemaSignature: settingBindingStoredSchemaSignature(schema) }
        : {}),
    };
    output.push(descriptor);
    if (schema && shapeOf(schema.type) === "object") collectSourceChildren(schema, descriptor, output);
  }
  return output;
}

function collectSourceChildren(node: ValueTypeNode, parent: SettingBindingDescriptor, output: SettingBindingDescriptor[]) {
  if (shapeOf(node.type) !== "object") return;
  for (const field of node.fields ?? []) {
    const childSchema = structuredShape(shapeOf(field.type)) ? field : undefined;
    const descriptor = {
      path: `${parent.path}.${field.key}`,
      label: `${parent.label} / ${field.label ?? field.key}`,
      type: field.type,
      ...('reference' in field && field.reference ? { reference: field.reference } : {}),
      ...('columns' in field && field.columns ? { columns: field.columns } : {}),
      ...('columnForm' in field && field.columnForm ? { columnForm: field.columnForm } : {}),
      ...(childSchema ? { schema: childSchema, schemaSignature: settingBindingSchemaSignature(childSchema) } : {}),
    } satisfies SettingBindingDescriptor;
    output.push(descriptor);
    if (shapeOf(field.type) === "object") collectSourceChildren(field, descriptor, output);
  }
}

export function readSettingBindingSource(expression: string) {
  const match = expression.match(/^\{\{\s*([A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*)\s*(?:\|[^{}]+)?\}\}$/);
  return match?.[1] ?? '';
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stableJson(value: unknown) {
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)));
  });
}
