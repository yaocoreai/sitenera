import { createElement } from 'react';
import type { BuiltinFormFieldType, FormConditionOperator, FormFieldSchema, FormObjectSummaryValue, FormObjectValue } from '@admin/common/form/types';
import { nextFormArrayItemId } from '@admin/common/form/object/object-control-utils';
import { booleanSelectOptions } from '@admin/common/form/select/option-value';
import { cmsSettingTypes, normalizeSettingValue, type CmsSettingType, type SettingField, type ValueTypeField, type ValueTypeNode } from '../theme/data/settings';
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsStringValueType } from '../contract/translation-projection.ts';
import type { CmsResourceName } from '../contract/resource-name.ts';
import { cmsAssetKindForValueType, cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsListedValueTypeName, type CmsResourceValueTypeName } from '../contract/value-resource.ts';
import type { CmsValueTypeName } from '../contract/value-type.ts';
import type { SettingConditionOperator } from '../contract/setting-condition.ts';
import type { CmsBranchValueType, CmsValueWalk } from '../contract/value-walk.ts';
import { isParagraphSetting } from '../contract/setting-content.ts';
import { emptyHtmlDocument, emptyMarkdownDocument, emptyRichTextDocument } from './editor-document';
import { buildCmsObjectSummary, buildCmsSettingSummary, CountedSettingTitle } from './setting-summary';
import { t, msg } from "@admin/common/i18n";
import type { CmsFormTypeMapper, CmsFormTypeMapperContext, CmsFormTypeRegistry } from "./cms-form-types";
import { cmsParagraphControlName } from "./cms-form-control-keys";
import { cmsPlainControlNames, type CmsPlainControlType } from "./plain-controls";
import { center } from "./point-area";
import { formatPoint } from "./point-format";
import { cmsSliderRange, isCmsSliderUnit } from "../contract/slider.ts";
import { cmsCodeControlProps, cmsLinkControlName, cmsResourceControlNames, cmsScalarControlNames, cmsSwitchControlProps, cmsTableControlName } from "./reference-controls";


function knownSettingType(type: string | undefined): CmsSettingType | undefined {
  return type && (cmsSettingTypes as readonly string[]).includes(type) ? type as CmsSettingType : undefined;
}

type SettingNest = CmsValueWalk;

function settingWalk(type: CmsSettingType): CmsValueWalk {
  return type === "paragraph" ? "none" : cmsValueTypeShape(type).walk;
}

type ArrayItemScalar = Exclude<CmsSettingType, CmsBranchValueType | CmsStringValueType | CmsDocumentValueType | CmsLinkValueTypeName | CmsResourceValueTypeName>;

const scalarArrayItemChoice = {
  table: false,
  paragraph: false,
  code: true,
  number: true,
  slider: true,
  point: true,
  points: true,
  switch: true,
  select: true,
  color: true,
  date: true,
  time: true,
  datetime: true,
  json: true,
  price: true,
} satisfies Record<ArrayItemScalar, boolean>;

const scalarArrayItemType = {} as Record<CmsSettingType, boolean>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  scalarArrayItemType[type] = shape && shape.walk !== "none"
    ? false
    : isCmsValueProjection(type, "string") || isCmsDocumentValueType(type) || isCmsLinkValueType(type) || Boolean(shape?.resource)
      ? true
      : scalarArrayItemChoice[type as ArrayItemScalar];
}

const cloneStructuredByWalk = {
  object: true,
  array: true,
  tree: false,
} satisfies Record<CmsBranchValueType, boolean>;

const cloneStructuredDefault = {} as Record<CmsSettingType, boolean>;
for (const type of cmsSettingTypes) {
  const walk = settingWalk(type);
  cloneStructuredDefault[type] = walk === "none" ? false : cloneStructuredByWalk[walk];
}

const commonField = (field: SettingField) => ({
  name: field.id,
  label: field.label,
  description: field.description,
  required: field.required,
  visibleWhen: field.visibleWhen ? {
    ...(field.visibleWhen.all ? { all: field.visibleWhen.all.map(adaptCondition) } : {}),
    ...(field.visibleWhen.any ? { any: field.visibleWhen.any.map(adaptCondition) } : {}),
  } : undefined,
});

type CmsSettingCondition = NonNullable<NonNullable<SettingField['visibleWhen']>['all']>[number];
const formConditionOperators = {
  eq: "equals",
  neq: "notEquals",
  in: "in",
  notIn: "notIn",
  truthy: "truthy",
  falsy: "falsy",
} as const satisfies Record<SettingConditionOperator, FormConditionOperator>;
const adaptCondition = (condition: CmsSettingCondition) => ({
  field: condition.field,
  operator: formConditionOperators[condition.operator],
  ...(Object.hasOwn(condition, 'value') ? { value: condition.value } : {}),
});

/** Form-only tree. Not a Theme Setting or Meta value type. */
export type CmsFormTreeField = {
  type: 'tree';
  id: string;
  label: string;
  description?: string;
  required?: boolean;
  default: unknown;
  maxDepth?: number;
  itemLabel?: string;
  addActionLabel?: string;
  addChildActionLabel?: string;
  emptyActionLabel?: string;
  emptyStateText?: string;
  nodes: SettingField[];
  summary?: (value: FormObjectValue) => FormObjectSummaryValue | undefined;
};

export type CmsFormField = SettingField | CmsFormTreeField;

function settingField(field: CmsFormField): SettingField {
  if ("nodes" in field) throw new TypeError(`Unsupported CMS Setting type: ${field.type}`);
  return field;
}

function assetMapper(resourceType: string, multiple: boolean): CmsFormTypeMapper {
  return (field) => {
    const source = settingField(field);
    return { ...commonField(source), type: cmsResourceControlNames.asset, props: { resourceType, multiple, minItems: source.minItems, maxItems: source.maxItems, ...(source.type === "files" && source.assetTypes?.length ? { assetTypes: source.assetTypes } : {}) } };
  };
}

function assetValueMapper(type: CmsValueTypeName): CmsFormTypeMapper {
  return assetMapper(cmsAssetKindForValueType(type), cmsValueTypeShape(type).many);
}


function linkValueMapper(type: CmsLinkValueTypeName): CmsFormTypeMapper {
  return (field) => {
    const source = settingField(field);
    return { ...commonField(source), type: cmsLinkControlName, props: { multiple: cmsValueTypeShape(type).many, minItems: source.minItems, maxItems: source.maxItems } };
  };
}

function plainControl<const T extends (typeof cmsPlainControlNames)[CmsPlainControlType]>(type: T): CmsFormTypeMapper {
  return (field) => ({ ...commonField(settingField(field)), type });
}

type FormScalarType = Exclude<CmsSettingType, CmsResourceValueTypeName | CmsBranchValueType | CmsLinkValueTypeName>;

const scalarFormMappers = {
  paragraph: (field) => {
    if (!isParagraphSetting(field)) throw new TypeError(`Unsupported CMS Setting type: ${field.type}`);
    return { type: cmsParagraphControlName, key: field.id, props: { content: field.content ?? "" } };
  },
  text: (field) => {
    const source = settingField(field);
    if (source.fieldModules) return { ...commonField(source), type: "cms-theme-field", props: { modules: source.fieldModules } };
    return { ...commonField(source), type: cmsScalarControlNames.text, props: { minLength: source.minLength, maxLength: source.maxLength, pattern: source.pattern } };
  },
  textarea: (field) => {
    const source = settingField(field);
    return { ...commonField(source), type: cmsScalarControlNames.textarea, props: { minLength: source.minLength, maxLength: source.maxLength } };
  },
  markdown: plainControl(cmsPlainControlNames.markdown),
  number: (field) => {
    const source = settingField(field);
    return { ...commonField(source), type: cmsScalarControlNames.number, props: { min: source.min, max: source.max, step: source.step } };
  },
  slider: (field) => {
    const source = settingField(field);
    const range = cmsSliderRange(source);
    const unit = isCmsSliderUnit(source.unit) ? source.unit.trim() : undefined;
    return { ...commonField(source), type: cmsScalarControlNames.slider, props: { min: range?.min ?? source.min, max: range?.max ?? source.max, step: range?.step ?? source.step, ...(unit ? { unit } : {}) } };
  },
  point: (field) => {
    const source = settingField(field);
    return { ...commonField(source), type: cmsPlainControlNames.point, props: { area: source.area } };
  },
  points: (field) => {
    const source = settingField(field);
    return { ...commonField(source), type: cmsPlainControlNames.points, props: { area: source.area, minItems: source.minItems, maxItems: source.maxItems } };
  },
  switch: (field) => ({ ...commonField(settingField(field)), type: cmsScalarControlNames.switch, options: [...booleanSelectOptions], props: cmsSwitchControlProps }),
  select: (field) => {
    const source = settingField(field);
    const options = Array.isArray(source.options) ? source.options : undefined;
    const legacyOptions = Array.isArray(source.legacyOptions) ? source.legacyOptions : undefined;
    return {
      ...commonField(source),
      type: cmsScalarControlNames.select,
      options: options?.map((option) => ({ ...option, value: String(option.value) })),
      legacyOptions: legacyOptions?.map((option) => ({ ...option, value: String(option.value) })),
      props: { valueType: typeof source.default === "number" || (source.default === undefined && typeof options?.[0]?.value === "number") ? "number" : "string" },
    };
  },
  color: plainControl(cmsPlainControlNames.color),
  date: plainControl(cmsPlainControlNames.date),
  time: plainControl(cmsPlainControlNames.time),
  datetime: plainControl(cmsPlainControlNames.datetime),
  rich: plainControl(cmsPlainControlNames.rich),
  html: plainControl(cmsPlainControlNames.html),
  code: (field) => {
    const source = settingField(field);
    return { ...commonField(source), type: cmsScalarControlNames.code, props: { ...cmsCodeControlProps, languages: source.languages } };
  },
  table: (field) => {
    const source = settingField(field);
    return { ...commonField(source), type: cmsTableControlName, props: { columns: source.columns ?? [], columnForm: source.columnForm } };
  },
  json: plainControl(cmsPlainControlNames.json),
  price: plainControl(cmsPlainControlNames.price),
} satisfies Record<FormScalarType, CmsFormTypeMapper>;

type WalkControlIsBuiltin = CmsBranchValueType extends BuiltinFormFieldType ? true : never;
const walkControlIsBuiltin: WalkControlIsBuiltin = true;
void walkControlIsBuiltin;

const walkFormMappers = {
  object: (field, ctx) => {
    const source = settingField(field);
    return { ...commonField(source), type: "object", props: {
      fields: ctx.toFormFields(source.fields ?? []) as FormFieldSchema<FormObjectValue>[],
      summary: (value: FormObjectValue) => buildCmsObjectSummary(source.fields ?? [], value, source.label),
    } };
  },
  array: (field, ctx) => {
    const source = settingField(field);
    const common = commonField(source);
    if (source.itemValue) return scalarArrayField(common, source, ctx);
    if (!source.items?.fields) return { ...common, type: cmsPlainControlNames.json };
    const itemFields = source.items.fields;
    const editorFields = itemFields.filter((child) => child.id !== "id");
    const storedFields = editorFields.filter((child) => !isParagraphSetting(child));
    return { ...common, type: "array", props: {
      fields: ctx.toFormFields(editorFields) as FormFieldSchema<FormObjectValue>[],
      defaultValue: (values: Record<string, unknown> = {}) => ({
        ...(arrayItemNeedsStableId(source) ? { id: nextFormArrayItemId(readArrayItems(values[source.id])) } : {}),
        ...Object.fromEntries(storedFields.map((child) => [child.id, normalizeSettingValue(child, child.default)])),
      }),
      limit: source.maxItems,
      sortable: true,
      itemLabel: source.label,
      summary: (value: FormObjectValue, _values: Record<string, unknown>, index: number) => {
        const summary = buildCmsSettingSummary(itemFields, value, source.label);
        if (typeof summary.title === "string") return summary;
        return { ...summary, title: createElement(CountedSettingTitle, { label: source.label, count: index + 1 }) };
      },
    } };
  },
  tree: (field, ctx) => "nodes" in field ? toCmsTreeField(field, ctx) : toCmsSettingTreeField(settingField(field), ctx),
} satisfies Record<CmsBranchValueType, CmsFormTypeMapper>;

const resourceFormMappers = {
  asset: assetValueMapper,
  module: (type) => (field) => moduleMapper(field, cmsValueTypeShape(type).many),
} satisfies Record<CmsResourceName, (type: CmsResourceValueTypeName) => CmsFormTypeMapper>;

const cmsFormMappers = {} as Record<CmsSettingType, CmsFormTypeMapper>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  const walk = shape?.walk;
  if (walk && walk !== "none") cmsFormMappers[type] = walkFormMappers[walk];
  else if (isCmsLinkValueType(type)) cmsFormMappers[type] = linkValueMapper(type);
  else if (shape?.resource) cmsFormMappers[type] = resourceFormMappers[shape.resource](type as CmsResourceValueTypeName);
  else cmsFormMappers[type] = scalarFormMappers[type as FormScalarType];
}

function moduleMapper(field: CmsFormField, multiple: boolean): FormFieldSchema {
  const source = settingField(field);
  if (!source.reference?.trim()) throw new TypeError(t("Module setting requires reference: {field}", { field: source.id }));
  return { ...commonField(source), type: cmsResourceControlNames.module, props: { reference: source.reference.trim(), multiple, minItems: source.minItems, maxItems: source.maxItems } };
}

export const builtinCmsFormTypes: CmsFormTypeRegistry = {
  mappers: cmsFormMappers,
};

export function toCmsFormFields(
  fields: readonly CmsFormField[],
  registry: CmsFormTypeRegistry,
): FormFieldSchema[] {
  if (fields.length > 0 && Object.keys(registry.mappers).length === 0) return [];
  const ctx: CmsFormTypeMapperContext = {
    toFormFields: (nested) => toCmsFormFields(nested, registry),
  };
  return fields.map((field) => {
    const known = knownSettingType(field.type);
    if (known && settingWalk(known) === "tree" && "nodes" in field) return toCmsTreeField(field, ctx);
    const mapper = registry.mappers[field.type];
    if (!mapper) throw new TypeError(`Unsupported CMS Setting type: ${field.type}`);
    return mapper(field, ctx);
  });
}

function toCmsSettingTreeField(field: SettingField, ctx: CmsFormTypeMapperContext): FormFieldSchema {
  const itemLabel = field.label;
  const nodeFields = field.fields ?? [];
  return {
    name: field.id,
    label: field.label,
    description: field.description,
    required: field.required,
    type: 'tree',
    props: {
      idKey: 'id',
      ...(field.maxDepth !== undefined ? { maxDepth: field.maxDepth } : {}),
      sortable: true,
      itemLabel,
      addActionLabel: msg("Add {itemLabel}"),
      addChildActionLabel: msg("Add child {itemLabel}"),
      emptyActionLabel: msg("Add first {itemLabel}"),
      emptyStateText: msg("No {itemLabel} configured."),
      editorColumns: 1,
      defaultValue: () => ({
        ...Object.fromEntries(nodeFields.filter((node) => !isParagraphSetting(node)).map((node) => [node.id, normalizeSettingValue(node, node.default)])),
        children: [],
      }),
      summary: (value: FormObjectValue) => buildCmsSettingSummary(nodeFields, value, itemLabel),
      fields: ctx.toFormFields(nodeFields) as FormFieldSchema<FormObjectValue>[],
    },
  };
}

function toCmsTreeField(field: CmsFormTreeField, ctx: CmsFormTypeMapperContext): FormFieldSchema {
  const itemLabel = field.itemLabel ?? field.label;
  return {
    name: field.id,
    label: field.label,
    description: field.description,
    required: field.required,
    type: 'tree',
    props: {
      idKey: 'id',
      ...(field.maxDepth !== undefined ? { maxDepth: field.maxDepth } : {}),
      sortable: true,
      itemLabel,
      addActionLabel: field.addActionLabel ?? msg("Add {itemLabel}"),
      addChildActionLabel: field.addChildActionLabel ?? msg("Add child {itemLabel}"),
      emptyActionLabel: field.emptyActionLabel ?? msg("Add first {itemLabel}"),
      emptyStateText: field.emptyStateText ?? msg("No {itemLabel} configured."),
      editorColumns: 1,
      defaultValue: () => ({
        ...Object.fromEntries(field.nodes.map((node) => [
          node.id,
          cloneStructuredDefault[node.type]
            ? structuredClone(node.default)
            : normalizeSettingValue(node, node.default),
        ])),
        children: [],
      }),
      summary: field.summary ?? ((value: FormObjectValue) => buildCmsSettingSummary(field.nodes, value, itemLabel)),
      fields: ctx.toFormFields(field.nodes) as FormFieldSchema<FormObjectValue>[],
    },
  };
}

export function cmsStructuredSummaryInput(field: {
  key: string;
  label: string;
  type: string;
  valueSchema?: unknown;
}): { fields: readonly SettingField[]; label: string } | undefined {
  const nest = knownSettingType(field.type);
  if (!nest || settingWalk(nest) === "none") return undefined;
  if (!field.valueSchema || typeof field.valueSchema !== "object" || Array.isArray(field.valueSchema)) return undefined;
  const schema = field.valueSchema as ValueTypeNode;
  if (schema.type !== field.type) return undefined;
  const setting = valueTypeNodeToSettingField({
    ...schema,
    key: field.key,
    label: field.label,
  });
  return structuredSummaryFields[settingWalk(setting.type)](setting);
}

function fieldSummary(setting: SettingField) {
  return setting.fields?.length ? { fields: setting.fields, label: setting.label } : undefined;
}

const structuredSummaryFields = {
  none: () => undefined,
  object: fieldSummary,
  tree: fieldSummary,
  array: (setting: SettingField) => {
    const fields = setting.items?.fields ?? (setting.itemValue ? [setting.itemValue] : undefined);
    return fields?.length ? { fields, label: `${setting.label} 1` } : undefined;
  },
} satisfies Record<SettingNest, (setting: SettingField) => { fields: readonly SettingField[]; label: string } | undefined>;

const nestedSettingParts = {
  none: () => ({}),
  object: (field: ValueTypeField | (ValueTypeNode & { key: string })) => ({
    fields: (field.fields ?? []).map((child) => valueTypeNodeToSettingField(child)),
  }),
  tree: (field: ValueTypeField | (ValueTypeNode & { key: string })) => ({
    fields: (field.fields ?? []).map((child) => valueTypeNodeToSettingField(child)),
    maxDepth: field.maxDepth,
  }),
  array: (field: ValueTypeField | (ValueTypeNode & { key: string })) => {
    const itemFields = valueTypeObjectFields(field.items);
    const scalarItem = scalarArrayItem(field);
    return {
      ...(itemFields ? { items: { type: "object" as const, fields: itemFields } } : {}),
      ...(scalarItem ? { itemValue: scalarItem } : {}),
    };
  },
} satisfies Record<SettingNest, (field: ValueTypeField | (ValueTypeNode & { key: string })) => Partial<SettingField>>;

function nestedSettingFields(field: ValueTypeField | (ValueTypeNode & { key: string })): Partial<SettingField> {
  const nest = knownSettingType(field.type);
  return nest ? nestedSettingParts[settingWalk(nest)](field) : {};
}

export function valueTypeNodeToSettingField(field: ValueTypeField | (ValueTypeNode & { key: string })): SettingField {
  return {
    ...field,
    valueType: true,
    id: 'key' in field ? field.key : (field as ValueTypeField).key,
    label: ('label' in field ? field.label : undefined) ?? ('key' in field ? field.key : ''),
    default: ('default' in field ? field.default : undefined) ?? defaultValue(field),
    ...nestedSettingFields(field),
  } as SettingField;
}

function scalarArrayItem(field: ValueTypeField | (ValueTypeNode & { key: string })) {
  const nest = knownSettingType(field.type);
  const itemType = knownSettingType(field.items?.type);
  if (!nest || settingWalk(nest) !== "array" || !field.items || !itemType || !scalarArrayItemType[itemType]) return undefined;
  const label = ("label" in field && field.label) || ("key" in field ? field.key : "") || msg("Item");
  return valueTypeNodeToSettingField({
    ...field.items,
    key: "value",
    label,
    ...(itemType === "point" ? { required: true, default: center } : {}),
  });
}

function scalarArrayField(common: ReturnType<typeof commonField>, field: SettingField, ctx: CmsFormTypeMapperContext): FormFieldSchema {
  const item = field.itemValue;
  if (!item) return { ...common, type: cmsPlainControlNames.json };
  return {
    ...common,
    type: "array",
    props: {
      fields: ctx.toFormFields([item]) as FormFieldSchema<FormObjectValue>[],
      readItem: (stored: unknown) => ({ value: stored }),
      writeItem: (entry: FormObjectValue) => entry.value,
      defaultValue: () => ({ value: normalizeSettingValue(item, item.default) }),
      limit: field.maxItems,
      sortable: true,
      itemLabel: field.label,
      summary: (value: FormObjectValue, _values: Record<string, unknown>, index: number) => {
        const point = item.type === "point" ? formatPoint(value.value) : undefined;
        if (point) return { title: point };
        const summary = buildCmsSettingSummary([item], value, field.label);
        if (typeof summary.title === "string") return summary;
        return { ...summary, title: createElement(CountedSettingTitle, { label: field.label, count: index + 1 }) };
      },
    },
  };
}

function arrayItemNeedsStableId(field: SettingField) {
  if (field.valueType === true) {
    return field.presentation?.stableId === true
      || (field.items?.fields ?? []).some((child) => child.id === 'id');
  }
  return true;
}

function readArrayItems(value: unknown): FormObjectValue[] {
  return Array.isArray(value)
    ? value.filter((item): item is FormObjectValue => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : [];
}

const objectNestFields = {
  none: () => undefined,
  array: () => undefined,
  tree: () => undefined,
  object: (node: ValueTypeNode) => (node.fields ?? []).map((field) => valueTypeNodeToSettingField(field)),
} satisfies Record<SettingNest, (node: ValueTypeNode) => SettingField[] | undefined>;

function valueTypeObjectFields(node: ValueTypeNode | undefined): SettingField[] | undefined {
  const known = knownSettingType(node?.type);
  if (!node || !known) return undefined;
  return objectNestFields[settingWalk(known)](node);
}

const emptyList = () => [];
const emptyText = () => "";

const walkValueTypeDefaults = {
  object: (node: ValueTypeNode) => Object.fromEntries((node.fields ?? []).map((field) => [field.key, field.default ?? defaultValue(field)])),
  array: emptyList,
  tree: emptyList,
} satisfies Record<CmsBranchValueType, (node: ValueTypeNode) => unknown>;

const nullValueDefault = () => null;

const documentValueDefaults = {
  html: () => emptyHtmlDocument(),
  markdown: () => emptyMarkdownDocument(),
  rich: () => emptyRichTextDocument(),
} satisfies Record<CmsDocumentValueType, (node: ValueTypeNode) => unknown>;

type ValueDefaultScalar = Exclude<CmsSettingType, CmsBranchValueType | CmsStringValueType | CmsDocumentValueType | CmsListedValueTypeName | CmsResourceValueTypeName | CmsLinkValueTypeName>;

const scalarValueTypeDefaults = {
  table: emptyList,
  switch: () => false,
  number: () => 0,
  slider: (node: ValueTypeNode) => cmsSliderRange(node)?.min ?? 0,
  point: nullValueDefault,
  points: emptyList,
  code: () => ({ language: "plaintext", content: "" }),
  price: () => 0,
  json: () => ({}),
  color: emptyText,
  date: emptyText,
  time: emptyText,
  datetime: emptyText,
  select: nullValueDefault,
  paragraph: nullValueDefault,
} satisfies Record<ValueDefaultScalar, (node: ValueTypeNode) => unknown>;

const valueTypeDefaults = {} as Record<CmsSettingType, (node: ValueTypeNode) => unknown>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  const walk = shape?.walk ?? "none";
  if (walk !== "none") valueTypeDefaults[type] = walkValueTypeDefaults[walk];
  else if (isCmsValueProjection(type, "string")) valueTypeDefaults[type] = emptyText;
  else if (isCmsDocumentValueType(type)) valueTypeDefaults[type] = documentValueDefaults[type];
  else if (shape?.many) valueTypeDefaults[type] = emptyList;
  else if (isCmsLinkValueType(type) || shape?.resource) valueTypeDefaults[type] = nullValueDefault;
  else valueTypeDefaults[type] = scalarValueTypeDefaults[type as ValueDefaultScalar];
}

function defaultValue(node: ValueTypeNode): unknown {
  const known = knownSettingType(node.type);
  return known ? valueTypeDefaults[known](node) : null;
}
