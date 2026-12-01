import type { BuiltinFormFieldType, FormFieldSchema } from "@admin/common/form/types";
import { uuidReferenceQueryValue } from "@admin/common/data/filter-query-value";
import { booleanSelectOptions } from "@admin/common/form/select/option-value";
import { cmsSettingTypes, type CmsSettingType } from "../theme/data/settings";
import type {
  ModuleEntryOptionFilter,
  ModuleEntryOptionSchema,
} from "./module-entry-selector/types";
import { t, msg } from "@admin/common/i18n";
import type { CmsAssetType } from "../contract/asset-type.ts";
import { cmsModuleKindHasPageFilters } from "../contract/module-kind.ts";
import { cmsRecordStatuses, type CmsRecordStatus } from "../contract/record-status.ts";
import { cmsValueTypeNames, type CmsNamedValueType, type CmsValueTypeName } from "../contract/value-type.ts";
import type { CmsResourceName } from "../contract/resource-name.ts";
import { cmsAssetKindForValueType, cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsResourceValueTypeName } from "../contract/value-resource.ts";
import type { CmsBranchValueType } from "../contract/value-walk.ts";
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsJsonValueType, type CmsStringValueType } from "../contract/translation-projection.ts";
import { isActiveCmsValueType, publishedAppForm } from "./published-app-form";
import { cmsPlainControlNames } from "./plain-controls";
import { cmsQueryFilterFormName } from "./query-name";
import { cmsResourceControlNames, cmsScalarControlNames } from "./reference-controls";


const queryStatusLabels = {
  active: "Active",
  inactive: "Inactive",
} as const satisfies Record<CmsRecordStatus, string>;

export type CmsQueryFilterValues = {
  keyword: string;
  status: "all" | CmsRecordStatus;
  pagePath: string;
  templateKey: string;
  includeInSitemap: "all" | "true" | "false";
  parentEntryId: unknown;
} & Record<string, unknown>;

const builtInFilterKeys = new Set([
  "keyword",
  "status",
  "pagePath",
  "templateKey",
  "includeInSitemap",
  "parentEntryId",
]);

/** Entry query treats these names as entry columns, so a meta field with the same key cannot be filtered or sorted separately. */
export const cmsEntryQueryColumns = new Set([
  "id",
  "status",
  "parentEntryId",
  "sortOrder",
  "createdAt",
]);

export { cmsQueryFilterFormName };

type SchemaFilter = ModuleEntryOptionSchema["filters"][number];

function boundOperator(operators: readonly string[], side: "min" | "max") {
  if (side === "min") {
    if (operators.includes("gte")) return "gte";
    if (operators.includes("gt")) return "gt";
    return undefined;
  }
  if (operators.includes("lte")) return "lte";
  if (operators.includes("lt")) return "lt";
  return undefined;
}

function supportsRange(filter: SchemaFilter) {
  return (
    Boolean(boundOperator(filter.operators, "min")) ||
    Boolean(boundOperator(filter.operators, "max")) ||
    filter.operators.includes("between")
  );
}

export const cmsQuerySupportedTypes = cmsValueTypeNames;

export type CmsQuerySupportedType = CmsValueTypeName;

export function isCmsQuerySupportedType(type: string): boolean {
  if (!isActiveCmsValueType(type)) return false;
  return (cmsQuerySupportedTypes as readonly string[]).includes(type) || publishedAppForm().queryFields.has(type);
}

function queryFilters(
  schema: ModuleEntryOptionSchema | undefined,
): readonly SchemaFilter[] {
  return (schema?.filters ?? []).filter(
    (filter) =>
      isCmsQuerySupportedType(filter.type) &&
      !cmsEntryQueryColumns.has(filter.key),
  );
}

export function createCmsQueryFilterDefaults(
  schema: ModuleEntryOptionSchema | undefined,
  status: CmsQueryFilterValues["status"] = "active",
): CmsQueryFilterValues {
  const values: CmsQueryFilterValues = {
    keyword: "",
    status,
    pagePath: "",
    templateKey: "",
    includeInSitemap: "all",
    parentEntryId: null,
  };
  for (const filter of queryFilters(schema)) {
    Object.assign(values, defaultValueForFilter(filter));
  }
  return values;
}

export function createCmsQueryFilterFields(
  schema: ModuleEntryOptionSchema | undefined,
  moduleKeyById: ReadonlyMap<string, string>,
  options?: Readonly<{ parentModuleKey?: string | null }>,
): FormFieldSchema<CmsQueryFilterValues>[] {
  const fields: FormFieldSchema<CmsQueryFilterValues>[] = [
    {
      name: "keyword",
      label: "Keyword",
      type: "input",
      placeholder: cmsModuleKindHasPageFilters(schema?.module.type) ? msg("Search id, field text, or remark") : msg("Search id or field text"),
    },
    {
      name: "status",
      label: "Status",
      type: "select",
      options: [
        { label: msg("All statuses"), value: "all" },
        ...cmsRecordStatuses.map((value) => ({ label: queryStatusLabels[value], value })),
      ],
    },
  ];
  const parentModuleKey = options?.parentModuleKey?.trim();
  if (parentModuleKey) {
    fields.push({
      name: "parentEntryId",
      label: "Parent entry",
      type: cmsResourceControlNames.module,
      queryValue: uuidReferenceQueryValue(`module.${parentModuleKey}`),
      props: {
        reference: parentModuleKey,
        display: "select",
        multiple: false,
      },
    });
  }
  if (cmsModuleKindHasPageFilters(schema?.module.type)) {
    fields.push(
      {
        name: "pagePath",
        label: "Path",
        type: "input",
        placeholder: msg("Filter by path"),
      },
      {
        name: "includeInSitemap",
        label: msg("Sitemap"),
        type: "select",
        options: [
          { label: msg("All"), value: "all" },
          { label: msg("In sitemap"), value: "true" },
          { label: msg("Not in sitemap"), value: "false" },
        ],
      },
    );
  }
  for (const filter of queryFilters(schema)) {
    fields.push(...fieldsForFilter(filter, moduleKeyById));
  }
  return fields;
}

export function buildCmsQueryFilters(
  schema: ModuleEntryOptionSchema | undefined,
  values: CmsQueryFilterValues,
): ModuleEntryOptionFilter[] {
  const result: ModuleEntryOptionFilter[] = [];
  if (cmsModuleKindHasPageFilters(schema?.module.type)) {
    const path = values.pagePath.trim();
    if (path) result.push({ field: "pagePath", operator: "contains", value: path });
    if (values.includeInSitemap === "true" || values.includeInSitemap === "false") {
      result.push({
        field: "includeInSitemap",
        operator: "eq",
        value: values.includeInSitemap === "true",
      });
    }
  }
  const parentId = referenceFilterId(values.parentEntryId);
  if (parentId) result.push({ field: "parentEntryId", operator: "eq", value: parentId });
  for (const filter of queryFilters(schema)) {
    result.push(...filtersFromValues(filter, values));
  }
  return result;
}

export function countCmsQueryFilters(
  values: CmsQueryFilterValues,
  schema?: ModuleEntryOptionSchema,
  defaultStatus: CmsQueryFilterValues["status"] = "all",
) {
  let count = values.keyword.trim() ? 1 : 0;
  if (values.status !== defaultStatus) count += 1;
  if (cmsModuleKindHasPageFilters(schema?.module.type)) {
    if (values.pagePath.trim()) count += 1;
    if (values.includeInSitemap !== "all") count += 1;
  }
  if (referenceFilterId(values.parentEntryId)) count += 1;
  const selectAllOptions = new Set(
    queryFilters(schema)
      .filter((filter) => {
        const known = cmsSettingType(filter.type);
        return known !== undefined
          && queryDefaults[known] === "select"
          && rawSelectOptions(filter).some((option) => String(option.value) === "all");
      })
      .map((filter) => cmsQueryFilterFormName(filter.key)),
  );
  for (const [key, value] of Object.entries(values)) {
    if (builtInFilterKeys.has(key)) continue;
    if (isActiveFilterValue(value) || (value === "all" && selectAllOptions.has(key)))
      count += 1;
  }
  return count;
}

function cmsSettingType(type: string): CmsSettingType | undefined {
  return (cmsSettingTypes as readonly string[]).includes(type) ? type as CmsSettingType : undefined;
}

type QueryDefault = "range" | "switch" | "select" | "null" | "text";
type QueryOperator = "contains" | "eq";
type QueryScalar = "price" | "number" | "text";
type QueryFieldBuilder = (filter: SchemaFilter, moduleKeyById: ReadonlyMap<string, string>) => FormFieldSchema<CmsQueryFilterValues>[];

const textDefault = "text" as const;
const eqOperator = "eq" as const;
const textScalar = "text" as const;

type QueryScalarType = Exclude<CmsSettingType, CmsResourceValueTypeName | CmsBranchValueType | CmsDocumentValueType | CmsStringValueType | CmsJsonValueType | CmsLinkValueTypeName>;

const scalarQueryDefaults = {
  number: "range",
  slider: "range",
  point: textDefault,
  points: textDefault,
  price: "range",
  date: "range",
  time: "range",
  datetime: "range",
  switch: "switch",
  select: "select",
  code: textDefault,
  color: textDefault,
  paragraph: textDefault,
} satisfies Record<QueryScalarType, QueryDefault>;

const queryDefaults = {} as Record<CmsSettingType, QueryDefault>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  queryDefaults[type] = isCmsDocumentValueType(type) || isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json") || isCmsLinkValueType(type) || (shape && shape.walk !== "none") ? textDefault : shape?.resource ? "null" : scalarQueryDefaults[type as QueryScalarType];
}

const queryDefaultValues = {
  range: (filter: SchemaFilter, name: string) => supportsRange(filter) ? { [name]: ["", ""] } : { [name]: "" },
  switch: (_filter: SchemaFilter, name: string) => ({ [name]: "all" }),
  select: (filter: SchemaFilter, name: string) => ({ [name]: selectClearValue(filter) }),
  null: (_filter: SchemaFilter, name: string) => ({ [name]: null }),
  text: (_filter: SchemaFilter, name: string) => ({ [name]: "" }),
} satisfies Record<QueryDefault, (filter: SchemaFilter, name: string) => Record<string, unknown>>;

const containsOperator = "contains" as const;
const scalarQueryOperators = {
  code: containsOperator,
  number: eqOperator,
  slider: eqOperator,
  point: eqOperator,
  points: eqOperator,
  price: eqOperator,
  switch: eqOperator,
  select: eqOperator,
  color: eqOperator,
  date: eqOperator,
  time: eqOperator,
  datetime: eqOperator,
  paragraph: eqOperator,
} satisfies Record<QueryScalarType, QueryOperator>;

const queryOperators = {} as Record<CmsSettingType, QueryOperator>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  if (isCmsDocumentValueType(type) || isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json") || isCmsLinkValueType(type) || (shape && shape.walk !== "none")) queryOperators[type] = containsOperator;
  else if (shape?.resource) queryOperators[type] = shape.many ? containsOperator : eqOperator;
  else queryOperators[type] = scalarQueryOperators[type as QueryScalarType];
}

const scalarQueryScalars = {
  price: "price",
  number: "number",
  slider: "number",
  point: textScalar,
  points: textScalar,
  code: textScalar,
  switch: textScalar,
  select: textScalar,
  color: textScalar,
  date: textScalar,
  time: textScalar,
  datetime: textScalar,
  paragraph: textScalar,
} satisfies Record<QueryScalarType, QueryScalar>;

const queryScalars = {} as Record<CmsSettingType, QueryScalar>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  queryScalars[type] = isCmsDocumentValueType(type) || isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json") || isCmsLinkValueType(type) || (shape && (shape.walk !== "none" || shape.resource)) ? textScalar : scalarQueryScalars[type as QueryScalarType];
}

function queryTextField(filter: SchemaFilter): FormFieldSchema<CmsQueryFilterValues>[] {
  return [{
    name: cmsQueryFilterFormName(filter.key),
    label: filter.label,
    type: "input",
    placeholder: t("Filter by {label}", { label: filter.label }),
  }];
}

const calendarRangeControlNames = {
  date: "date-range-picker",
  time: "time-range-picker",
  datetime: "datetime-range-picker",
} as const satisfies Record<CmsNamedValueType<"date" | "time" | "datetime">, BuiltinFormFieldType>;
const numberRangeControlName = "number-range" as const satisfies BuiltinFormFieldType;
type CalendarSingleIsBuiltin = (typeof cmsPlainControlNames)["date" | "time" | "datetime" | "color"] extends BuiltinFormFieldType ? true : never;
const calendarSingleIsBuiltin: CalendarSingleIsBuiltin = true;
void calendarSingleIsBuiltin;

function numberQueryField(price: boolean): QueryFieldBuilder {
  return (filter) => {
    const name = cmsQueryFilterFormName(filter.key);
    const label = filter.label;
    if (supportsRange(filter)) {
      return [{
        name,
        label,
        type: numberRangeControlName,
        props: {
          minPlaceholder: price ? "0.00" : msg("Minimum"),
          maxPlaceholder: price ? "0.00" : "Maximum",
          ...(price ? { step: 0.01 } : {}),
        },
      }];
    }
    return [{ name, label, type: cmsScalarControlNames.number, ...(price ? { props: { step: 0.01 } } : {}) }];
  };
}

function calendarQueryField(range: (typeof calendarRangeControlNames)[keyof typeof calendarRangeControlNames], single: (typeof cmsPlainControlNames)["date" | "time" | "datetime"], placeholder?: string): QueryFieldBuilder {
  return (filter) => {
    const name = cmsQueryFilterFormName(filter.key);
    const label = filter.label;
    if (supportsRange(filter)) return [{ name, label, type: range, ...(placeholder ? { placeholder } : {}) }];
    return [{ name, label, type: single }];
  };
}

function assetQueryField(resourceType: CmsAssetType): QueryFieldBuilder {
  return (filter) => [{
    name: cmsQueryFilterFormName(filter.key),
    label: filter.label,
    type: cmsResourceControlNames.asset,
    queryValue: uuidReferenceQueryValue(`asset.${resourceType}`),
    props: { resourceType, display: "select", multiple: false },
  }];
}


const textQueryField: QueryFieldBuilder = (filter) => queryTextField(filter);

function moduleQueryField(filter: SchemaFilter, moduleKeyById: ReadonlyMap<string, string>): FormFieldSchema<CmsQueryFilterValues>[] {
  if (!filter.referenceModuleId) return [];
  const reference = moduleKeyById.get(filter.referenceModuleId);
  if (!reference) return [];
  return [{
    name: cmsQueryFilterFormName(filter.key),
    label: filter.label,
    type: cmsResourceControlNames.module,
    queryValue: uuidReferenceQueryValue(`module.${reference}`),
    props: { reference, display: "select", multiple: false },
  }];
}

function selectQueryField(filter: SchemaFilter): FormFieldSchema<CmsQueryFilterValues>[] {
  const name = cmsQueryFilterFormName(filter.key);
  const label = filter.label;
  const options = filterOptions(filter);
  if (options.length) {
    const valueType = selectValueType(filter);
    return [{
      name,
      label,
      type: cmsScalarControlNames.select,
      options: [{ label: msg("All"), value: selectClearValue(filter) }, ...options],
      ...(valueType === "number" ? { props: { valueType } } : {}),
    }];
  }
  return queryTextField(filter);
}

const scalarQueryFields = {
  switch: (filter) => [{
    name: cmsQueryFilterFormName(filter.key),
    label: filter.label,
    type: cmsScalarControlNames.switch,
    options: [{ label: msg("All"), value: "all" }, ...booleanSelectOptions],
  }],
  number: numberQueryField(false),
  slider: numberQueryField(false),
  point: textQueryField,
  points: textQueryField,
  price: numberQueryField(true),
  date: calendarQueryField(calendarRangeControlNames.date, cmsPlainControlNames.date, "Select a date range"),
  time: calendarQueryField(calendarRangeControlNames.time, cmsPlainControlNames.time),
  datetime: calendarQueryField(calendarRangeControlNames.datetime, cmsPlainControlNames.datetime),
  color: (filter) => [{ name: cmsQueryFilterFormName(filter.key), label: filter.label, type: cmsPlainControlNames.color }],
  select: selectQueryField,
  code: textQueryField,
  paragraph: textQueryField,
} satisfies Record<QueryScalarType, QueryFieldBuilder>;

const resourceQueryFields = {
  asset: (type) => assetQueryField(cmsAssetKindForValueType(type)),
  module: () => moduleQueryField,
} satisfies Record<CmsResourceName, (type: CmsResourceValueTypeName) => QueryFieldBuilder>;

const queryFields = {} as Record<CmsSettingType, QueryFieldBuilder>;
for (const type of cmsSettingTypes) {
  const shape = type === "paragraph" ? undefined : cmsValueTypeShape(type);
  if (isCmsDocumentValueType(type) || isCmsValueProjection(type, "string") || isCmsValueProjection(type, "json") || isCmsLinkValueType(type)) queryFields[type] = textQueryField;
  else if (shape && shape.walk !== "none") queryFields[type] = textQueryField;
  else if (shape?.resource) queryFields[type] = resourceQueryFields[shape.resource](type as CmsResourceValueTypeName);
  else queryFields[type] = scalarQueryFields[type as QueryScalarType];
}

function defaultValueForFilter(
  filter: SchemaFilter,
): Record<string, unknown> {
  const name = cmsQueryFilterFormName(filter.key);
  const kind = cmsSettingType(filter.type);
  const fallback = kind ? queryDefaults[kind] : "text";
  return queryDefaultValues[fallback](filter, name);
}

function fieldsForFilter(
  filter: SchemaFilter,
  moduleKeyById: ReadonlyMap<string, string>,
): FormFieldSchema<CmsQueryFilterValues>[] {
  const extra = publishedAppForm().queryFields.get(filter.type);
  if (extra) return extra(filter, moduleKeyById);
  const known = cmsSettingType(filter.type);
  return known ? queryFields[known](filter, moduleKeyById) : queryTextField(filter);
}

function collectRange(filter: SchemaFilter, stored: unknown): ModuleEntryOptionFilter[] {
  if (!Array.isArray(stored)) return collectTextFilter(filter, stored);
  const result: ModuleEntryOptionFilter[] = [];
  const minimum = scalar(stored[0], filter.type);
  const maximum = scalar(stored[1], filter.type);
  if (
    minimum !== undefined &&
    maximum !== undefined &&
    filter.operators.includes("between")
  ) {
    result.push({
      field: filter.key,
      operator: "between",
      value: [minimum, maximum],
    });
    return result;
  }
  const lower = boundOperator(filter.operators, "min");
  const upper = boundOperator(filter.operators, "max");
  if (minimum !== undefined && lower)
    result.push({ field: filter.key, operator: lower, value: minimum });
  if (maximum !== undefined && upper)
    result.push({ field: filter.key, operator: upper, value: maximum });
  return result;
}

function collectSwitch(filter: SchemaFilter, value: unknown): ModuleEntryOptionFilter[] {
  if (!isActiveFilterValue(value)) return [];
  const checked = value === true || value === "true";
  if (filter.operators.includes("eq"))
    return [{ field: filter.key, operator: "eq", value: checked }];
  if (filter.operators.includes("ne"))
    return [{ field: filter.key, operator: "ne", value: !checked }];
  if (filter.operators.includes("exists"))
    return [{ field: filter.key, operator: "exists", value: checked }];
  return [];
}

function collectSelect(filter: SchemaFilter, value: unknown): ModuleEntryOptionFilter[] {
  const normalized = coerceSelectFilterValue(filter, value);
  if (normalized === undefined) return [];
  return pushFilter(filter, normalized);
}

function collectTextFilter(filter: SchemaFilter, value: unknown): ModuleEntryOptionFilter[] {
  if (!isActiveFilterValue(value)) return [];
  const normalized = normalizeFilterValue(filter.type, value);
  if (normalized === undefined) return [];
  return pushFilter(filter, normalized);
}

function pushFilter(filter: SchemaFilter, normalized: unknown): ModuleEntryOptionFilter[] {
  const operator = defaultOperator(filter);
  if (!operator) return [];
  const queryValue =
    (operator === "in" || operator === "notIn") && !Array.isArray(normalized)
      ? [normalized]
      : normalized;
  return [{ field: filter.key, operator, value: queryValue }];
}

const queryValueCollectors = {
  range: collectRange,
  switch: collectSwitch,
  select: collectSelect,
  null: collectTextFilter,
  text: collectTextFilter,
} satisfies Record<QueryDefault, (filter: SchemaFilter, stored: unknown) => ModuleEntryOptionFilter[]>;

function filtersFromValues(
  filter: SchemaFilter,
  values: CmsQueryFilterValues,
): ModuleEntryOptionFilter[] {
  const stored = values[cmsQueryFilterFormName(filter.key)];
  const known = cmsSettingType(filter.type);
  return queryValueCollectors[known ? queryDefaults[known] : "text"](filter, stored);
}

function defaultOperator(filter: SchemaFilter): string | undefined {
  const known = cmsSettingType(filter.type);
  if ((known ? queryOperators[known] : "eq") === "contains" && filter.operators.includes("contains")) return "contains";
  if (filter.operators.includes("eq")) return "eq";
  return filter.operators[0];
}

function normalizeFilterValue(type: string, value: unknown): unknown {
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "id" in value
  )
    return { id: String((value as { id: string }).id) };
  if (
    Array.isArray(value) &&
    value[0] &&
    typeof value[0] === "object" &&
    value[0] !== null &&
    "id" in value[0]
  )
    return { id: String((value[0] as { id: string }).id) };
  return scalar(value, type);
}

function selectClearValue(filter: SchemaFilter) {
  const options = rawSelectOptions(filter);
  if (!options.length) return "";
  return options.some((option) => String(option.value) === "all") ? "\u0000" : "all";
}

function coerceSelectFilterValue(filter: SchemaFilter, value: unknown) {
  if (value === undefined || value === null || value === "" || value === selectClearValue(filter))
    return undefined;
  const match = rawSelectOptions(filter).find(
    (option) => String(option.value) === String(value),
  );
  return match ? match.value : value;
}

function filterOptions(filter: SchemaFilter) {
  return rawSelectOptions(filter).map((option) => ({
    label: option.label,
    value: String(option.value),
  }));
}

function selectValueType(filter: SchemaFilter): "number" | "string" {
  return rawSelectOptions(filter).some(
    (option) => typeof option.value === "number",
  )
    ? "number"
    : "string";
}

function rawSelectOptions(filter: SchemaFilter) {
  return filter.options?.length ? filter.options : [];
}

function finitePrice(value: unknown) {
  const amount =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(amount) ? amount : undefined;
}

const queryScalarReaders = {
  price: (value: unknown) => finitePrice(value),
  number: (value: unknown) => {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  },
  text: (value: unknown) => value,
} satisfies Record<QueryScalar, (value: unknown) => unknown>;

function scalar(value: unknown, type: string) {
  if (value === undefined || value === null || value === "") return undefined;
  const known = cmsSettingType(type);
  return queryScalarReaders[known ? queryScalars[known] : "text"](value);
}

function referenceFilterId(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" && id ? id : undefined;
}

function isActiveFilterValue(value: unknown) {
  if (Array.isArray(value))
    return value.some(
      (item) => item !== undefined && item !== null && item !== "",
    );
  return (
    value !== undefined &&
    value !== "" &&
    value !== "all" &&
    value !== "\u0000" &&
    value !== null
  );
}

