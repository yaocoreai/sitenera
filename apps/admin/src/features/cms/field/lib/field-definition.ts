import { cmsFieldQueryOperatorNames } from "../../contract/field-query.ts";
import { cmsFieldOperatorsFor } from "../../contract/field-operators.ts";
import { cmsFieldStorage } from "../../contract/field-storage.ts";
import { cmsLocalizableValueTypeNames as localizableFieldTypes, isCmsLocalizableValueType } from "../../contract/localizable-types.ts";
import { formatAssetReference } from "../../contract/resource-ref.ts";
import type { CmsResourceName } from "../../contract/resource-name.ts";
import { cmsValueTypeSortable } from "../../contract/field-sortable.ts";
import { isCmsValueOwner, type CmsDefinitionOwner, type CmsDefinitionTarget, type CmsValueOwner } from "../../contract/field-owner.ts";
import { type CmsSummaryRole } from "../../contract/summary-role.ts";
import { cmsValueTypeNames } from "../../contract/value-type.ts";
import { cmsAssetKindForValueType, cmsModuleValueTypes, cmsValueTypeShape, isCmsLinkValueType, type CmsLinkValueTypeName, type CmsResourceValueTypeName } from "../../contract/value-resource.ts";
import type { CmsBranchValueType } from "../../contract/value-walk.ts";
import { isCmsDocumentValueType, isCmsValueProjection, type CmsDocumentValueType, type CmsJsonValueType, type CmsStringValueType } from "../../contract/translation-projection.ts";
import type { CmsSettingType } from "../../theme/data/settings";
import { t } from "@admin/common/i18n/text.ts";
import type { CmsFieldDefinition } from '@admin/api/modules/cms-field';
import { publishedAppForm } from "../../form/published-app-form";
import { msg } from "@admin/common/i18n";

export type FieldDefinitionRow = CmsFieldDefinition;

type ApiSummaryRole = NonNullable<NonNullable<CmsFieldDefinition["presentation"]>["summary"]>;
type SummaryRoleMatchesApi = [CmsSummaryRole] extends [ApiSummaryRole]
  ? [ApiSummaryRole] extends [CmsSummaryRole] ? true : never
  : never;
const summaryRoleMatchesApi: SummaryRoleMatchesApi = true;
void summaryRoleMatchesApi;

type ApiDefinitionOwner = CmsFieldDefinition["ownerType"];
type ApiDefinitionTarget = CmsFieldDefinition["targetType"];
type DefinitionOwnerMatchesApi = [CmsDefinitionOwner] extends [ApiDefinitionOwner]
  ? [ApiDefinitionOwner] extends [CmsDefinitionOwner] ? true : never
  : never;
type DefinitionTargetMatchesApi = [CmsDefinitionTarget] extends [ApiDefinitionTarget]
  ? [ApiDefinitionTarget] extends [CmsDefinitionTarget] ? true : never
  : never;
const definitionOwnerMatchesApi: DefinitionOwnerMatchesApi = true;
const definitionTargetMatchesApi: DefinitionTargetMatchesApi = true;
void definitionOwnerMatchesApi;
void definitionTargetMatchesApi;
export type FieldType = FieldDefinitionRow['type'];
export type FieldQueryOperator = FieldDefinitionRow['queryOperators'][number];
const customPropertyOwnerLabels = {
  site: 'Site',
  siteModule: 'Module',
  siteModuleEntry: 'Entry',
} satisfies Record<CmsValueOwner, string>;

export function customPropertyOwnerLabel(owner: string) {
  return isCmsValueOwner(owner) ? customPropertyOwnerLabels[owner] : 'Entry';
}

const fieldVisibilityLabels = {
  public: msg('Public'),
  private: msg('Private'),
  site: 'Site',
  entry: 'Entry',
} satisfies Record<'public' | 'private' | 'site' | 'entry', string>;

export function fieldVisibilityLabel(value: string) {
  return Object.hasOwn(fieldVisibilityLabels, value)
    ? fieldVisibilityLabels[value as keyof typeof fieldVisibilityLabels]
    : value;
}

export const fieldQueryOperators: readonly FieldQueryOperator[] = cmsFieldQueryOperatorNames;

type StoredFieldType = Exclude<CmsSettingType, "paragraph">;

export const moduleReferenceFieldTypeNames = cmsModuleValueTypes;
const moduleReferenceFieldTypes = new Set<string>(moduleReferenceFieldTypeNames);

export function fieldReferencesModule(type: string) {
  return moduleReferenceFieldTypes.has(type);
}

type StoredScalarType = Exclude<StoredFieldType, CmsResourceValueTypeName | CmsBranchValueType | CmsDocumentValueType | CmsLinkValueTypeName>;

const queryOperatorsByType = {} as Record<StoredFieldType, readonly FieldQueryOperator[]>;
for (const type of cmsValueTypeNames) queryOperatorsByType[type] = cmsFieldOperatorsFor(type);

export { localizableFieldTypes };

type FlagScalarType = Exclude<StoredScalarType, CmsStringValueType | CmsJsonValueType>;

function withResourceFlag(scalars: Record<FlagScalarType, boolean>, resourceFlag: boolean, walkFlag: boolean, documentFlag: boolean, stringFlag: boolean, jsonFlag: boolean, linkFlag: boolean) {
  const record = {} as Record<StoredFieldType, boolean>;
  for (const type of cmsValueTypeNames) {
    const shape = cmsValueTypeShape(type);
    record[type] = shape.walk !== "none"
      ? walkFlag
      : isCmsDocumentValueType(type)
        ? documentFlag
        : isCmsValueProjection(type, "string")
          ? stringFlag
          : isCmsValueProjection(type, "json")
            ? jsonFlag
            : isCmsLinkValueType(type)
              ? linkFlag
              : shape.resource
                ? resourceFlag
                : scalars[type as FlagScalarType];
  }
  return record;
}

const searchableByType = withResourceFlag({
  code: true,
  number: false,
  slider: false,
  point: false,
  points: false,
  switch: false,
  select: false,
  color: false,
  date: false,
  time: false,
  datetime: false,
  price: false,
}, false, true, true, true, true, false);

export const searchableFieldTypes = cmsValueTypeNames.filter((type) => searchableByType[type]);

const sortableByType = {} as Record<StoredFieldType, boolean>;
for (const type of cmsValueTypeNames) sortableByType[type] = cmsValueTypeSortable(type);

const aggregatableByType = withResourceFlag({
  number: true,
  slider: true,
  point: false,
  points: false,
  price: true,
  code: false,
  switch: false,
  select: false,
  color: false,
  date: false,
  time: false,
  datetime: false,
}, false, false, false, false, false, false);

function storedFlag(record: Record<StoredFieldType, boolean>, type: string, unknown: boolean) {
  return Object.hasOwn(record, type) ? record[type as StoredFieldType] : unknown;
}

export type FieldCapabilities = Readonly<{
  localizable: boolean;
  searchable: boolean;
  filterable: boolean;
  sortable: boolean;
  aggregatable: boolean;
  queryOperators: readonly FieldQueryOperator[];
}>;

export type FieldStorageType = FieldDefinitionRow['storageType'];
export type FieldStorage = Readonly<{
  storageType: FieldStorageType;
  repeatable: boolean;
  valueShape: string;
}>;

const storedReferenceLabel = {
  asset: (type: CmsResourceValueTypeName) => formatAssetReference(cmsAssetKindForValueType(type)),
  module: () => "module.${key}",
} satisfies Record<CmsResourceName, (type: CmsResourceValueTypeName) => string>;

function referenceStorage(type: CmsResourceValueTypeName): FieldStorage {
  const shape = cmsValueTypeShape(type);
  const resource = shape.resource;
  if (!resource) throw new Error(`CMS ${type} is not a stored reference`);
  const reference = storedReferenceLabel[resource](type);
  const body = `{ reference: "${reference}", id }`;
  return {
    storageType: "refId",
    repeatable: shape.many,
    valueShape: shape.many ? `[${body}]` : body,
  };
}

function textColumnStorage(valueShape: string): FieldStorage {
  return { storageType: "text", repeatable: false, valueShape };
}

function jsonColumnStorage(valueShape: string, repeatable = false): FieldStorage {
  return { storageType: "json", repeatable, valueShape };
}

function realColumnStorage(valueShape: string): FieldStorage {
  return { storageType: "real", repeatable: false, valueShape };
}

const stringStorage = textColumnStorage("string");

function linkStorage(type: CmsLinkValueTypeName): FieldStorage {
  const many = cmsValueTypeShape(type).many;
  return jsonColumnStorage(many ? "CmsLink[]" : "CmsLink", many);
}

const scalarStorageByType = {
  code: jsonColumnStorage("{ language, content }"),
  number: realColumnStorage("number"),
  slider: realColumnStorage("number"),
  point: jsonColumnStorage("{ x, y }"),
  points: jsonColumnStorage("{ x, y }[]"),
  switch: { storageType: 'boolean', repeatable: false, valueShape: 'boolean' },
  date: textColumnStorage("YYYY-MM-DD"),
  time: textColumnStorage("HH:mm:ss"),
  datetime: textColumnStorage("YYYY-MM-DDTHH:mm:ssZ"),
  color: textColumnStorage("lowercase #rrggbb[aa], transparent, or linear-gradient(...)"),
  select: jsonColumnStorage("string | number option value"),
  json: jsonColumnStorage("arbitrary JSON"),
  table: jsonColumnStorage("string[][]"),
  price: { storageType: "integer", repeatable: false, valueShape: "number with at most 2 decimal places, stored as minor units; currency is not stored" },
} satisfies Record<Exclude<StoredScalarType, CmsStringValueType>, FieldStorage>;

const documentStorage = jsonColumnStorage("{ content, references }");

const walkStorage = {
  object: jsonColumnStorage("object JSON"),
  array: jsonColumnStorage("array JSON"),
  tree: jsonColumnStorage("{ id, ...fields, children }[]"),
} satisfies Record<CmsBranchValueType, FieldStorage>;

const storageByType = {} as Record<StoredFieldType, FieldStorage>;
for (const type of cmsValueTypeNames) {
  const shape = cmsValueTypeShape(type);
  const walk = shape.walk;
  const described = walk !== "none"
    ? walkStorage[walk]
    : isCmsDocumentValueType(type)
        ? documentStorage
        : isCmsValueProjection(type, "string")
          ? stringStorage
          : isCmsLinkValueType(type)
            ? linkStorage(type)
            : shape.resource
            ? referenceStorage(type as CmsResourceValueTypeName)
            : scalarStorageByType[type as Exclude<StoredScalarType, CmsStringValueType>];
  const storageType = cmsFieldStorage(type);
  storageByType[type] = {
    storageType,
    repeatable: shape.many,
    valueShape: described.valueShape,
  };
}

export function getFieldCapabilities(type: FieldType): FieldCapabilities {
  const extension = publishedAppForm().fieldTypes.get(type);
  if (extension) {
    const queryOperators = extension.queryOperators as readonly FieldQueryOperator[];
    return {
      localizable: isCmsLocalizableValueType(type),
      searchable: extension.searchable ?? false,
      filterable: queryOperators.length > 0,
      sortable: extension.sortable ?? true,
      aggregatable: extension.aggregatable ?? false,
      queryOperators,
    };
  }
  const queryOperators = Object.hasOwn(queryOperatorsByType, type) ? queryOperatorsByType[type as StoredFieldType] : [];
  return {
    localizable: isCmsLocalizableValueType(type),
    searchable: storedFlag(searchableByType, type, false),
    filterable: queryOperators.length > 0,
    sortable: storedFlag(sortableByType, type, true),
    aggregatable: storedFlag(aggregatableByType, type, false),
    queryOperators,
  };
}

export function getFieldStorage(type: FieldType): FieldStorage | undefined {
  const extension = publishedAppForm().fieldTypes.get(type);
  if (extension) return extension.storage as FieldStorage;
  return Object.hasOwn(storageByType, type) ? storageByType[type as StoredFieldType] : undefined;
}

export const toErrorMessage = (error: unknown, fallback: string) => error instanceof Error ? t(error.message) : t(fallback);
