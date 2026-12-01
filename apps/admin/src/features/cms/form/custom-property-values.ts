import type { FormFieldSchema } from "@admin/common/form/types";
import { t } from "@admin/common/i18n";
import { booleanSelectOptions } from "@admin/common/form/select/option-value";
import type {
  FieldDefinitionRow,
} from "../field/lib/field-definition";
import { assignFormArrayItemIds, isFormObjectValue } from "@admin/common/form/object/object-control-utils";
import { numberFormTreeNodes } from "@admin/common/form/tree/tree-utils";
import type { CmsFormTypeRegistry } from "./cms-form-types";
import { cmsPlainControlNames } from "./plain-controls";
import { cmsCodeControlProps, cmsLinkControlName, cmsResourceControlNames, cmsScalarControlNames, cmsSwitchControlProps, cmsTableControlName } from "./reference-controls";
import { toCmsFormFields, valueTypeNodeToSettingField, type CmsFormField } from "./setting-fields";
import { cmsSettingTypes, type CmsSettingType, type SettingField, type ValueTypeNode } from "../theme/data/settings";
import { isCmsColorValue } from "../contract/color.ts";
import { isCmsDateTimeValue, isCmsDateValue, isCmsTimeValue } from "../contract/date-time.ts";
import { cmsResourceDeclaresReference, type CmsFixedResourceName, type CmsResourceName } from "../contract/resource-name.ts";
import { cmsAssetKindForValueType, cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsListedValueTypeName, type CmsResourceValueTypeName } from "../contract/value-resource.ts";
import type { CmsBranchValueType } from "../contract/value-walk.ts";
import { validateCmsSettingValues, validateNestedPointValues } from "./validation";
import { readPriceAmount } from "./price";
import { isPointArea, normalizePointValue, normalizePointsValue } from "../contract/point.ts";
import { includesPointField } from "../contract/point-field.ts";
import { cmsSliderRange, isCmsSliderUnit, isCmsSliderValue } from "../contract/slider.ts";
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsJsonValueType, type CmsStringValueType } from "../contract/translation-projection.ts";
import {
  emptyHtmlDocument,
  emptyMarkdownDocument,
  emptyRichTextDocument,
  formatAssetReference,
  isCmsAssetRef,
  coerceCmsEditorLinkValue,
  isCmsModuleRef,
  type CmsAssetType,
  type CmsEditorLinkValue,
  type CmsResourceRef,
} from "./editor-document";

export type CustomPropertyFormValues = Record<string, unknown>;

type SettingCommon = {
  id: string;
  label: string;
  description?: string;
  required: boolean;
  default: unknown;
};

type SettingAdapter = (
  definition: FieldDefinitionRow,
  common: SettingCommon,
  moduleKeysById: ReadonlyMap<string, string>,
) => SettingField;

function keepSetting(definition: FieldDefinitionRow, common: SettingCommon): SettingField {
  return { ...common, type: definition.type } as SettingField;
}

function pointSetting(definition: FieldDefinitionRow, common: SettingCommon): SettingField {
  const schema = readValidation(definition.validation);
  return {
    ...keepSetting(definition, common),
    area: isPointArea(schema?.area) ? schema.area : undefined,
    minItems: typeof schema?.minItems === "number" ? schema.minItems : undefined,
    maxItems: typeof schema?.maxItems === "number" ? schema.maxItems : undefined,
  };
}

function selectSetting(definition: FieldDefinitionRow, common: SettingCommon): SettingField {
  const validation = readValidation(definition.validation);
  const rawOptions = Array.isArray(validation?.options) ? validation.options : [];
  const options = rawOptions.flatMap((option) => {
    if (!option || typeof option !== "object" || Array.isArray(option)) return [];
    const record = option as Record<string, unknown>;
    if (typeof record.label !== "string") return [];
    if (typeof record.value !== "string" && typeof record.value !== "number") return [];
    return [{ label: record.label, value: record.value }];
  });
  return { ...common, type: "select", options };
}

function tableSetting(definition: FieldDefinitionRow, common: SettingCommon): SettingField {
  const validation = readValidation(definition.validation);
  const columns = Array.isArray(validation?.columns)
    ? validation.columns.filter((column): column is string => typeof column === "string")
    : [];
  const columnForm = typeof validation?.columnForm === "string" ? validation.columnForm : undefined;
  return {
    ...common,
    type: "table",
    default: [],
    ...(columns.length > 0 ? { columns: columns as [string, ...string[]] } : {}),
    ...(columnForm ? { columnForm } : {}),
  };
}

function structuredSetting(definition: FieldDefinitionRow, common: SettingCommon): SettingField {
  const schema = readValidation(definition.validation) as ValueTypeNode | undefined;
  if (schema && schema.type === definition.type) {
    return {
      ...valueTypeNodeToSettingField({
        ...schema,
        key: definition.key,
        label: definition.label,
        description: definition.description ?? undefined,
        required: definition.required,
      } as ValueTypeNode & { key: string }),
      id: definition.key,
      label: definition.label,
      description: definition.description ?? undefined,
      required: definition.required,
    } as SettingField;
  }
  return { ...common, type: "json", default: undefined };
}

function moduleSetting(many: boolean): SettingAdapter {
  return (definition, common, moduleKeysById) => {
    const reference = definition.referenceModuleId
      ? moduleKeysById.get(definition.referenceModuleId)
      : undefined;
    if (!reference) {
      throw new TypeError(
        t("Missing target module for reference field {key}", { key: definition.key }),
      );
    }
    return {
      ...common,
      type: definition.type,
      reference,
      default: many ? [] : null,
    } as SettingField;
  };
}

type AdapterScalarType = Exclude<CmsSettingType, CmsResourceValueTypeName | CmsBranchValueType | CmsStringValueType | CmsDocumentValueType | CmsLinkValueTypeName>;
const scalarSettingAdapters = {
  code: keepSetting,
  number: keepSetting,
  slider: keepSetting,
  point: pointSetting,
  points: pointSetting,
  switch: keepSetting,
  select: selectSetting,
  color: keepSetting,
  date: keepSetting,
  time: keepSetting,
  datetime: keepSetting,
  table: tableSetting,
  json: keepSetting,
  price: keepSetting,
  paragraph: keepSetting,
} satisfies Record<AdapterScalarType, SettingAdapter>;
const resourceSettingAdapters = {
  module: (type: CmsResourceValueTypeName) => moduleSetting(cmsValueTypeShape(type).many),
  asset: () => keepSetting,
} satisfies Record<CmsResourceName, (type: CmsResourceValueTypeName) => SettingAdapter>;

const settingAdapters = {} as Record<CmsSettingType, SettingAdapter>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  if (shape && shape.walk !== "none") settingAdapters[type] = structuredSetting;
  else if (isCmsValueProjection(type, "string") || isCmsDocumentValueType(type) || isCmsLinkValueType(type)) settingAdapters[type] = keepSetting;
  else if (shape?.resource) settingAdapters[type] = resourceSettingAdapters[shape.resource](type as CmsResourceValueTypeName);
  else settingAdapters[type] = scalarSettingAdapters[type as AdapterScalarType];
}

function cmsSettingType(type: string): CmsSettingType | undefined {
  return (cmsSettingTypes as readonly string[]).includes(type) ? type as CmsSettingType : undefined;
}

export function metaDefinitionsToSettingFields(
  definitions: readonly FieldDefinitionRow[],
  moduleKeysById: ReadonlyMap<string, string>,
): SettingField[] {
  return definitions.map((definition) => {
    const common = {
      id: definition.key,
      label: definition.label,
      description: definition.description ?? undefined,
      required: definition.required,
      default: settingFieldDefault(definition.type),
    };
    const type = cmsSettingType(definition.type);
    return type ? settingAdapters[type](definition, common, moduleKeysById) : keepSetting(definition, common);
  });
}

type PropertyControlContext = {
  definitions: readonly FieldDefinitionRow[];
  moduleKeysById: ReadonlyMap<string, string>;
  registry: CmsFormTypeRegistry;
};

type PropertyControl = (
  definition: FieldDefinitionRow,
  ctx: PropertyControlContext,
) => FormFieldSchema<CustomPropertyFormValues>;

function propertyCommon(definition: FieldDefinitionRow) {
  return {
    name: definition.key,
    label: definition.label,
    description: definition.description ?? undefined,
    required: definition.required,
  } as const;
}

function namedControl(type: string, props?: Record<string, unknown>): PropertyControl {
  return (definition) => ({ ...propertyCommon(definition), type, ...(props ? { props } : {}) });
}

function assetControl(resourceType: CmsAssetType, multiple: boolean): PropertyControl {
  return (definition) => ({ ...propertyCommon(definition), type: cmsResourceControlNames.asset, props: { resourceType, multiple } });
}

function referenceControl(type: typeof cmsLinkControlName | Exclude<(typeof cmsResourceControlNames)[CmsResourceName], typeof cmsResourceControlNames.asset>, multiple: boolean): PropertyControl {
  return (definition, ctx) => {
    const common = propertyCommon(definition);
    if (type !== cmsResourceControlNames.module) return { ...common, type, props: { multiple } };
    const reference = definition.referenceModuleId ? ctx.moduleKeysById.get(definition.referenceModuleId) : undefined;
    if (!reference) {
      throw new TypeError(t("Missing target module for reference field {key}", { key: definition.key }));
    }
    return { ...common, type, props: { reference, multiple } };
  };
}

function selectControl(definition: FieldDefinitionRow): FormFieldSchema<CustomPropertyFormValues> {
  const validation = readValidation(definition.validation);
  const rawOptions = Array.isArray(validation?.options) ? validation.options : [];
  const options = rawOptions.flatMap((option) => {
    if (!option || typeof option !== "object" || Array.isArray(option)) return [];
    const record = option as Record<string, unknown>;
    if (typeof record.label !== "string") return [];
    if (typeof record.value !== "string" && typeof record.value !== "number") return [];
    return [{ label: record.label, value: String(record.value) }];
  });
  const valueType = rawOptions.some((option) =>
    Boolean(option) && typeof option === "object" && !Array.isArray(option) && typeof (option as { value?: unknown }).value === "number",
  )
    ? "number"
    : "string";
  return { ...propertyCommon(definition), type: cmsScalarControlNames.select, options, props: { valueType } };
}

function tableControl(definition: FieldDefinitionRow, ctx: PropertyControlContext): FormFieldSchema<CustomPropertyFormValues> {
  const validation = readValidation(definition.validation);
  const columnForm = typeof validation?.columnForm === "string" ? validation.columnForm : undefined;
  const sourceDefinition = columnForm
    ? ctx.definitions.find((candidate) =>
        candidate.key === columnForm.split(".")[0],
      )
    : undefined;
  return {
    ...propertyCommon(definition),
    type: cmsTableControlName,
    props: {
      columns: Array.isArray(validation?.columns) ? validation.columns : [],
      columnForm,
      columnFormSource: sourceDefinition ? sourceDefinition.key : undefined,
    },
  };
}

function structuredControl(definition: FieldDefinitionRow, ctx: PropertyControlContext): FormFieldSchema<CustomPropertyFormValues> {
  const schema = readValidation(definition.validation) as ValueTypeNode | undefined;
  if (schema && schema.type === definition.type) {
    const name = definition.key;
    const settingField = {
      ...valueTypeNodeToSettingField({
        ...schema,
        key: name,
        label: definition.label,
        description: definition.description ?? undefined,
        required: definition.required,
      } as ValueTypeNode & { key: string }),
      id: name,
      label: definition.label,
      description: definition.description ?? undefined,
      required: definition.required,
    } as SettingField;
    return toCmsFormFields([settingField], ctx.registry)[0] as FormFieldSchema<CustomPropertyFormValues>;
  }
  return { ...propertyCommon(definition), type: cmsPlainControlNames.json };
}

function unsupportedControl(definition: FieldDefinitionRow): never {
  throw new TypeError(`Unsupported custom property type: ${definition.type}`);
}

function sliderControl(definition: FieldDefinitionRow): FormFieldSchema<CustomPropertyFormValues> {
  const schema = readValidation(definition.validation);
  const range = cmsSliderRange(schema);
  const unitSource = schema?.unit;
  const unit = isCmsSliderUnit(unitSource) ? unitSource.trim() : undefined;
  const declared = (key: "min" | "max" | "step") => typeof schema?.[key] === "number" ? schema[key] : undefined;
  return {
    ...propertyCommon(definition),
    type: cmsScalarControlNames.slider,
    props: {
      min: range?.min ?? declared("min"),
      max: range?.max ?? declared("max"),
      step: range?.step ?? declared("step"),
      ...(unit ? { unit } : {}),
    },
  };
}

function pointControl(definition: FieldDefinitionRow): FormFieldSchema<CustomPropertyFormValues> {
  const validation = readValidation(definition.validation);
  return {
    ...propertyCommon(definition),
    type: definition.type === "points" ? cmsPlainControlNames.points : cmsPlainControlNames.point,
    props: { area: validation?.area, minItems: validation?.minItems, maxItems: validation?.maxItems },
  };
}

type ControlScalarType = Exclude<CmsSettingType, CmsResourceValueTypeName | CmsBranchValueType | CmsLinkValueTypeName>;

const scalarPropertyControls = {
  text: (definition) => ({ ...propertyCommon(definition), type: cmsScalarControlNames.text, props: { inputType: "text" } }),
  textarea: namedControl(cmsScalarControlNames.textarea),
  markdown: namedControl(cmsPlainControlNames.markdown),
  html: namedControl(cmsPlainControlNames.html),
  rich: namedControl(cmsPlainControlNames.rich),
  number: namedControl(cmsScalarControlNames.number),
  slider: sliderControl,
  point: pointControl,
  points: pointControl,
  switch: (definition) => ({ ...propertyCommon(definition), type: cmsScalarControlNames.switch, options: [...booleanSelectOptions], props: cmsSwitchControlProps }),
  date: namedControl(cmsPlainControlNames.date),
  time: namedControl(cmsPlainControlNames.time),
  datetime: namedControl(cmsPlainControlNames.datetime),
  color: namedControl(cmsPlainControlNames.color),
  select: selectControl,
  table: tableControl,
  json: namedControl(cmsPlainControlNames.json),
  code: namedControl(cmsScalarControlNames.code, { ...cmsCodeControlProps }),
  price: namedControl(cmsPlainControlNames.price),
  paragraph: unsupportedControl,
} satisfies Record<ControlScalarType, PropertyControl>;

const resourcePropertyControls = {
  asset: (type) => assetControl(cmsAssetKindForValueType(type), cmsValueTypeShape(type).many),
  module: (type) => referenceControl(cmsResourceControlNames.module, cmsValueTypeShape(type).many),
} satisfies Record<CmsResourceName, (type: CmsResourceValueTypeName) => PropertyControl>;

const propertyControls = {} as Record<CmsSettingType, PropertyControl>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  if (shape && shape.walk !== "none") propertyControls[type] = structuredControl;
  else if (isCmsLinkValueType(type)) propertyControls[type] = referenceControl(cmsLinkControlName, cmsValueTypeShape(type).many);
  else if (shape?.resource) propertyControls[type] = resourcePropertyControls[shape.resource](type as CmsResourceValueTypeName);
  else propertyControls[type] = scalarPropertyControls[type as ControlScalarType];
}

export function buildCustomPropertyFields(
  definitions: readonly FieldDefinitionRow[],
  moduleKeysById: ReadonlyMap<string, string>,
  registry: CmsFormTypeRegistry,
): FormFieldSchema<CustomPropertyFormValues>[] {
  if (definitions.length > 0 && Object.keys(registry.mappers).length === 0) return [];
  return definitions.map((definition) => {
    const type = cmsSettingType(definition.type);
    const mapper = registry.mappers[definition.type];
    if (!type && mapper) {
      const field = {
        type: definition.type,
        id: definition.key,
        label: definition.label,
        description: definition.description ?? undefined,
        required: definition.required,
        default: null,
      } as CmsFormField;
      return mapper(field, {
        toFormFields: (nested) => toCmsFormFields(nested, registry),
      }) as FormFieldSchema<CustomPropertyFormValues>;
    }
    if (!type || !mapper) throw new TypeError(`Unsupported custom property type: ${definition.type}`);
    return propertyControls[type](definition, { definitions, moduleKeysById, registry });
  });
}

export function buildFixedPropertyDefaults(
  definitions: readonly FieldDefinitionRow[],
  fields: Readonly<Record<string, unknown>>,
  options?: Readonly<{ usePointDefaults?: boolean }>,
): CustomPropertyFormValues {
  return Object.fromEntries(definitions.map((definition) => {
    const type = cmsSettingType(definition.type);
    const hasStored = Object.hasOwn(fields, definition.key);
    if (!hasStored && options?.usePointDefaults) {
      const schema = readValidation(definition.validation) as (ValueTypeNode & { default?: unknown }) | undefined;
      if (schema && schema.type === type && schema.default !== undefined && includesPointField(schema)) {
        return [definition.key, normalizeValueTypeValue(structuredClone(schema.default), schema)];
      }
    }
    const value = hasStored ? fields[definition.key] : undefined;
    const items = value == null ? [] : type && listedValueType(type) && Array.isArray(value) ? value : [value];
    const read = type ? storedPropertyValues[type] : storedScalarValue;
    return [definition.key, read(definition, items)];
  }));
}

export function buildFixedPropertyChanges(definitions: readonly FieldDefinitionRow[], values: CustomPropertyFormValues, current: Readonly<Record<string, unknown>>) {
  const changes: Record<string, unknown> = {};
  for (const definition of definitions) {
    const type = cmsSettingType(definition.type);
    if (!Object.hasOwn(values, definition.key)) continue;
    const many = Boolean(type && listedValueType(type));
    const normalized = normalizeCustomPropertySubmission(definition, values[definition.key]);
    const empty = many || type === "points" ? [] : null;
    const next = many ? normalized : normalized[0] ?? empty;
    const previous = (Object.hasOwn(current, definition.key) ? current[definition.key] : undefined) ?? empty;
    if (!sameJson(previous, next)) changes[definition.key] = next;
  }
  return changes;
}

function storedList(_definition: FieldDefinitionRow, stored: readonly unknown[]) {
  return [...stored];
}

function storedStructured(definition: FieldDefinitionRow, stored: readonly unknown[]) {
  const value = stored[0];
  const schema = readValidation(definition.validation);
  return schema && value !== undefined ? normalizeValueTypeValue(value, schema) : value;
}

function storedRaw(_definition: FieldDefinitionRow, stored: readonly unknown[]) {
  return stored[0];
}

function storedSwitch(_definition: FieldDefinitionRow, stored: readonly unknown[]) {
  return stored[0] ?? false;
}

function storedScalarValue(definition: FieldDefinitionRow, stored: readonly unknown[]) {
  return stored[0] ?? defaultValue(definition.type);
}

type StoredScalarType = Exclude<CmsSettingType, CmsListedValueTypeName | CmsResourceValueTypeName>;
type StoredReaderScalar = Exclude<StoredScalarType, CmsBranchValueType | CmsStringValueType | CmsDocumentValueType>;

function listedValueType(type: CmsSettingType) {
  if (type === "paragraph") return false;
  const shape = cmsValueTypeShape(type);
  return shape.many && shape.walk === "none";
}

const scalarStoredValues = {
  json: storedRaw,
  code: storedRaw,
  switch: storedSwitch,
  number: storedScalarValue,
  slider: storedScalarValue,
  point: storedScalarValue,
  points: storedRaw,
  select: storedScalarValue,
  color: storedScalarValue,
  date: storedScalarValue,
  time: storedScalarValue,
  datetime: storedScalarValue,
  price: storedScalarValue,
  link: storedScalarValue,
  table: storedScalarValue,
  paragraph: storedScalarValue,
} satisfies Record<StoredReaderScalar, (definition: FieldDefinitionRow, stored: readonly unknown[]) => unknown>;

const storedPropertyValues = {} as Record<CmsSettingType, (definition: FieldDefinitionRow, stored: readonly unknown[]) => unknown>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  storedPropertyValues[type] = listedValueType(type)
    ? storedList
    : shape && shape.walk !== "none"
      ? storedStructured
      : isCmsValueProjection(type, "string") || isCmsDocumentValueType(type) || shape?.resource
        ? storedScalarValue
        : scalarStoredValues[type as StoredReaderScalar];
}

function submitStructured(definition: FieldDefinitionRow, value: unknown): unknown[] {
  const schema = readValidation(definition.validation);
  if (isEmptyValue(value, schema)) return [];
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!schema) return [parsed];
  return [normalizeValueTypeValue(parsed, schema)];
}

function submitJson(_definition: FieldDefinitionRow, value: unknown): unknown[] {
  if (isEmptyValue(value)) return [];
  return [typeof value === "string" ? JSON.parse(value) : value];
}

function submitOne(normalize: (value: unknown) => unknown) {
  return (_definition: FieldDefinitionRow, value: unknown): unknown[] => {
    if (isEmptyValue(value)) return [];
    const normalized = normalize(value);
    return normalized ? [normalized] : [];
  };
}

function submitMany(normalize: (value: unknown) => unknown) {
  return (_definition: FieldDefinitionRow, value: unknown): unknown[] => Array.isArray(value)
    ? value.map(normalize).filter((item) => item)
    : [];
}


function submitResource(resourceType: CmsAssetType) {
  return submitOne((value) => stableAssetReference(value, resourceType));
}

function submitResources(resourceType: CmsAssetType) {
  return submitMany((value) => stableAssetReference(value, resourceType));
}

function submitResourceSetting(type: CmsSettingType) {
  const item = fixedResourceItem(type);
  if (!item || type === "paragraph") throw new Error(`CMS ${type} is not a fixed resource reference`);
  return cmsValueTypeShape(type).many ? submitResources(item) : submitResource(item);
}

function submitScalar(_definition: FieldDefinitionRow, value: unknown): unknown[] {
  return isEmptyValue(value) ? [] : [value];
}

type Submission = (definition: FieldDefinitionRow, value: unknown) => unknown[];
type SubmissionScalarType = Exclude<CmsSettingType, CmsResourceValueTypeName | CmsBranchValueType | CmsStringValueType | CmsDocumentValueType | CmsLinkValueTypeName>;

const scalarPropertySubmissions = {
  json: submitJson,
  code: submitJson,
  price: (_definition, value) => {
    const amount = readPriceAmount(value);
    return amount === undefined ? [] : [amount];
  },
  color: (_definition, value) => {
    if (typeof value !== "string") return [];
    const color = value.trim();
    return color ? [color.toLowerCase()] : [];
  },
  number: submitScalar,
  slider: submitScalar,
  point: submitScalar,
  points: submitScalar,
  switch: submitScalar,
  select: submitScalar,
  date: submitScalar,
  time: submitScalar,
  datetime: submitScalar,
  table: submitScalar,
  paragraph: submitScalar,
} satisfies Record<SubmissionScalarType, Submission>;

const resourcePropertySubmissions = {
  asset: submitResourceSetting,
  module: (type) => (definition, value) => cmsValueTypeShape(type).many
    ? submitMany(stableModuleReference)(definition, value)
    : submitOne(stableModuleReference)(definition, value),
} satisfies Record<CmsResourceName, (type: CmsResourceValueTypeName) => Submission>;

const fixedResourceItems = {
  asset: (type: CmsResourceValueTypeName) => cmsAssetKindForValueType(type),
} satisfies Record<CmsFixedResourceName, (type: CmsResourceValueTypeName) => CmsAssetType>;

const propertySubmissions = {} as Record<CmsSettingType, Submission>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  if (shape && shape.walk !== "none") propertySubmissions[type] = submitStructured;
  else if (isCmsLinkValueType(type)) propertySubmissions[type] = (definition, value) => (cmsValueTypeShape(type).many ? submitMany(stableLink) : submitOne(stableLink))(definition, value);
  else if (isCmsValueProjection(type, "string") || isCmsDocumentValueType(type)) propertySubmissions[type] = submitScalar;
  else if (shape?.resource) propertySubmissions[type] = resourcePropertySubmissions[shape.resource](type as CmsResourceValueTypeName);
  else propertySubmissions[type] = scalarPropertySubmissions[type as SubmissionScalarType];
}

export function normalizeCustomPropertySubmission(
  definition: FieldDefinitionRow,
  value: unknown,
): unknown[] {
  const type = cmsSettingType(definition.type);
  return type ? propertySubmissions[type](definition, value) : submitScalar(definition, value);
}

export function validateCustomPropertyValues(
  definitions: readonly FieldDefinitionRow[],
  values: CustomPropertyFormValues,
) {
  return definitions.flatMap((definition) => {
    if (definition.type === "point" || definition.type === "points") {
      const { key: id, label, required } = definition;
      return validateCmsSettingValues([pointSetting(definition, { id, label, required, default: null })], values);
    }
    try {
      const normalized = normalizeCustomPropertySubmission(
        definition,
        values[definition.key],
      );
      if (definition.required && normalized.length === 0)
        return [{ path: definition.key, message: t("{label} is required", { label: definition.label }) }];
      const schema = readValidation(definition.validation) as ValueTypeNode | undefined;
      return normalized.flatMap((value) => {
        const message = invalidStoredCustomPropertyMessage(definition, value);
        if (message) return [{ path: definition.key, message: t(message, { label: definition.label }) }];
        return schema?.type === definition.type ? validateNestedPointValues(schema, value, definition.key, definition.label) : [];
      });
    } catch {
      return [
        {
          path: definition.key,
          message: t("{label} must contain valid JSON", { label: definition.label }),
        },
      ];
    }
  });
}

function normalizeTreeNodes(value: unknown, node: Readonly<Record<string, unknown>>): unknown[] {
  if (!Array.isArray(value)) return [];
  const fields = Array.isArray(node.fields)
    ? node.fields.filter((field): field is Record<string, unknown> => Boolean(field) && typeof field === "object" && !Array.isArray(field) && typeof (field as { key?: unknown }).key === "string")
    : [];
  return numberFormTreeNodes(value.filter(isFormObjectValue).map((item) => ({
    ...Object.fromEntries(fields.map((field) => [String(field.key), normalizeValueTypeValue(item[String(field.key)], field)])),
    children: normalizeTreeNodes(item.children, node),
  })));
}

function normalizeObjectValue(value: unknown, node: Readonly<Record<string, unknown>>) {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const fields = Array.isArray(node.fields) ? node.fields.filter((field): field is Record<string, unknown> => Boolean(field) && typeof field === "object" && !Array.isArray(field) && typeof (field as { key?: unknown }).key === "string") : [];
  return Object.fromEntries(fields.flatMap((field) => Object.hasOwn(record, String(field.key)) ? [[String(field.key), normalizeValueTypeValue(record[String(field.key)], field)]] : []));
}

function normalizeArrayValue(value: unknown, node: Readonly<Record<string, unknown>>) {
  if (!Array.isArray(value) || !node.items || typeof node.items !== "object" || Array.isArray(node.items)) return [];
  const items = value.map((item) => normalizeValueTypeValue(item, node.items as Record<string, unknown>));
  if (!arrayNodeNeedsStableId(node)) return items;
  return assignFormArrayItemIds(items.filter(isFormObjectValue));
}

function normalizeCodeValue(value: unknown) {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return { language: record.language, content: record.content };
}

function listedResourceValue(resourceType: CmsAssetType) {
  return (value: unknown) => Array.isArray(value)
    ? value.map((item) => stableAssetReference(item, resourceType)).filter((item): item is CmsResourceRef => Boolean(item))
    : [];
}

function fixedResourceItem(type: CmsSettingType): CmsAssetType | undefined {
  if (type === "paragraph") return undefined;
  const resource = cmsValueTypeShape(type).resource;
  if (!resource || cmsResourceDeclaresReference(resource)) return undefined;
  return fixedResourceItems[resource as CmsFixedResourceName](type as CmsResourceValueTypeName);
}

function nestedResourceValue(type: CmsSettingType) {
  const item = fixedResourceItem(type);
  if (!item || type === "paragraph") throw new Error(`CMS ${type} is not a fixed resource reference`);
  return (value: unknown) => cmsValueTypeShape(type).many ? listedResourceValue(item)(value) : stableAssetReference(value, item);
}

function keepNestedValue(value: unknown) {
  return value;
}

type NestedNormalizer = (value: unknown, node: Readonly<Record<string, unknown>>) => unknown;

const walkNestedValueNormalizers = {
  object: normalizeObjectValue,
  array: normalizeArrayValue,
  tree: normalizeTreeNodes,
} satisfies Record<CmsBranchValueType, NestedNormalizer>;

const scalarNestedValueNormalizers = {
  code: normalizeCodeValue,
  price: (value) => readPriceAmount(value),
  number: keepNestedValue,
  slider: keepNestedValue,
  point: normalizePointValue,
  points: normalizePointsValue,
  switch: keepNestedValue,
  select: keepNestedValue,
  color: keepNestedValue,
  date: keepNestedValue,
  time: keepNestedValue,
  datetime: keepNestedValue,
  paragraph: keepNestedValue,
} satisfies Record<Exclude<SubmissionScalarType, CmsJsonValueType>, NestedNormalizer>;

const resourceNestedValueNormalizers = {
  asset: nestedResourceValue,
  module: (type) => (value) => cmsValueTypeShape(type).many
    ? (Array.isArray(value) ? value.map(stableModuleReference).filter((item): item is Extract<CmsResourceRef, { reference: `module.${string}` }> => Boolean(item)) : [])
    : stableModuleReference(value),
} satisfies Record<CmsResourceName, (type: CmsResourceValueTypeName) => NestedNormalizer>;

const nestedValueNormalizers = {} as Record<CmsSettingType, NestedNormalizer>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  const walk = shape?.walk;
  if (walk && walk !== "none") nestedValueNormalizers[type] = walkNestedValueNormalizers[walk];
  else if (isCmsLinkValueType(type)) nestedValueNormalizers[type] = cmsValueTypeShape(type).many
    ? (value) => Array.isArray(value) ? value.map(stableLink).filter((item): item is CmsEditorLinkValue => Boolean(item)) : []
    : (value) => stableLink(value);
  else if (isCmsValueProjection(type, "string") || isCmsDocumentValueType(type) || isCmsValueProjection(type, "json")) nestedValueNormalizers[type] = keepNestedValue;
  else if (shape?.resource) nestedValueNormalizers[type] = resourceNestedValueNormalizers[shape.resource](type as CmsResourceValueTypeName);
  else nestedValueNormalizers[type] = scalarNestedValueNormalizers[type as Exclude<SubmissionScalarType, CmsJsonValueType>];
}

function normalizeValueTypeValue(value: unknown, node: Readonly<Record<string, unknown>>): unknown {
  const type = cmsSettingType(String(node.type ?? ""));
  return type ? nestedValueNormalizers[type](value, node) : value;
}

function stableAssetReference(value: unknown, resourceType: CmsAssetType): CmsResourceRef | null {
  const expected = formatAssetReference(resourceType);
  return isCmsAssetRef(value) && value.reference === expected ? value : null;
}

const stableModuleReference = (
  value: unknown,
): Extract<CmsResourceRef, { reference: `module.${string}` }> | null => {
  return isCmsModuleRef(value) ? value : null;
};

const stableLink = (value: unknown) => coerceCmsEditorLinkValue(value);

function readValidation(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function arrayNodeNeedsStableId(node: Readonly<Record<string, unknown>>) {
  const presentation = node.presentation && typeof node.presentation === "object" && !Array.isArray(node.presentation)
    ? node.presentation as { stableId?: unknown }
    : undefined;
  const items = node.items && typeof node.items === "object" && !Array.isArray(node.items)
    ? node.items as { fields?: unknown }
    : undefined;
  const fields = Array.isArray(items?.fields) ? items.fields : [];
  return presentation?.stableId === true || fields.some((field) => Boolean(field) && typeof field === "object" && !Array.isArray(field) && (field as { key?: unknown }).key === "id");
}

const emptyListDefault = () => [];
const unsetPropertyDefault = () => undefined;
const scalarPropertyDefaults = {
  html: () => emptyHtmlDocument(),
  markdown: () => emptyMarkdownDocument(),
  rich: () => emptyRichTextDocument(),
  tree: emptyListDefault,
  code: unsetPropertyDefault,
  number: unsetPropertyDefault,
  slider: unsetPropertyDefault,
  point: unsetPropertyDefault,
  points: emptyListDefault,
  switch: unsetPropertyDefault,
  select: unsetPropertyDefault,
  color: unsetPropertyDefault,
  date: unsetPropertyDefault,
  time: unsetPropertyDefault,
  datetime: unsetPropertyDefault,
  object: unsetPropertyDefault,
  array: unsetPropertyDefault,
  price: unsetPropertyDefault,
  paragraph: unsetPropertyDefault,
} satisfies Record<Exclude<StoredScalarType, CmsStringValueType | CmsJsonValueType | CmsLinkValueTypeName>, () => unknown>;

const propertyDefaults = {} as Record<CmsSettingType, () => unknown>;
for (const type of cmsSettingTypes) {
  const resource = type === "paragraph" ? null : cmsValueTypeShape(type).resource;
  propertyDefaults[type] = listedValueType(type)
    ? emptyListDefault
    : isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json") || isCmsLinkValueType(type)
      ? unsetPropertyDefault
      : resource
        ? unsetPropertyDefault
        : scalarPropertyDefaults[type as Exclude<StoredScalarType, CmsStringValueType | CmsJsonValueType | CmsLinkValueTypeName>];
}

function defaultValue(type: string): unknown {
  const settingType = cmsSettingType(type);
  return settingType ? propertyDefaults[settingType]() : undefined;
}

const settingFormDefault = {
  switch: "unchecked",
  text: "property",
  textarea: "property",
  markdown: "property",
  html: "property",
  rich: "property",
  code: "property",
  number: "property",
  slider: "property",
  point: "property",
  points: "property",
  select: "property",
  color: "property",
  date: "property",
  time: "property",
  datetime: "property",
  object: "property",
  array: "property",
  tree: "property",
  table: "property",
  json: "property",
  price: "property",
  file: "property",
  image: "property",
  audio: "property",
  video: "property",
  files: "property",
  images: "property",
  audios: "property",
  videos: "property",
  link: "property",
  links: "property",
  module: "property",
  modules: "property",
  paragraph: "property",
} as const satisfies Record<CmsSettingType, "property" | "unchecked">;

function settingFieldDefault(type: string): unknown {
  const known = cmsSettingType(type);
  if (!known) return undefined;
  return settingFormDefault[known] === "unchecked" ? false : defaultValue(type);
}

function isEmptyValue(value: unknown, schema?: Readonly<Record<string, unknown>>): boolean {
  if (value === null && schema?.type === "point") return false;
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0 && schema?.type !== "points";
  if (!isFormObjectValue(value)) return false;
  const fields = Array.isArray(schema?.fields) ? schema.fields : undefined;
  return Object.entries(value).every(([key, item]) => {
    const field = fields?.find((candidate) => isFormObjectValue(candidate) && candidate.key === key);
    return isEmptyValue(item, field);
  });
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function validOr(valid: boolean, message: string) {
  return valid ? undefined : message;
}

const scalarPropertyValueMessages = {
  color: (value) => validOr(isCmsColorValue(value), "{label} must be a hex color, transparent, or linear-gradient"),
  date: (value) => validOr(isCmsDateValue(value), "{label} must be a date"),
  time: (value) => validOr(isCmsTimeValue(value), "{label} must be a time"),
  datetime: (value) => validOr(typeof value === "string" && isCmsDateTimeValue(value.trim()), "{label} must be a datetime"),
  price: (value) => validOr(readPriceAmount(value) !== undefined, "{label} must be a price"),
  code: () => undefined,
  number: () => undefined,
  slider: () => undefined,
  switch: () => undefined,
  select: () => undefined,
  paragraph: () => undefined,
} satisfies Record<Exclude<SubmissionScalarType, CmsJsonValueType | "point" | "points">, (value: unknown) => string | undefined>;

const propertyValueMessages = {} as Record<CmsSettingType, (value: unknown) => string | undefined>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  propertyValueMessages[type] = type === "point" || type === "points" || isCmsValueProjection(type, "string") || isCmsDocumentValueType(type) || isCmsValueProjection(type, "json") || isCmsLinkValueType(type) || (shape && (shape.walk !== "none" || shape.resource))
    ? () => undefined
    : scalarPropertyValueMessages[type as keyof typeof scalarPropertyValueMessages];
}

function invalidStoredCustomPropertyMessage(
  definition: FieldDefinitionRow,
  value: unknown,
): string | undefined {
  const type = cmsSettingType(definition.type);
  if (type === "slider") {
    const range = cmsSliderRange(readValidation(definition.validation));
    if (!range) return "{label} has an invalid slider range";
    return isCmsSliderValue(value, range) ? undefined : "{label} must be a slider value";
  }
  return type ? propertyValueMessages[type](value) : undefined;
}

