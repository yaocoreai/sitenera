import type { AppFormRegistration, AppFormValueTypes } from "@admin/common/form/registry";
import { cmsSettingTypes } from "../theme/data/settings";
import type { CmsFormTypeMapper } from "./cms-form-types";
import type { CmsColumnResourceLabels } from "./column-resource-labels";
import {
  commitPublishedAppForm,
  type AppFormFieldType,
  type AppFormQueryField,
} from "./published-app-form";

export type CmsAppFormValueTypes = AppFormValueTypes & Readonly<{
  mappers: Readonly<Record<string, CmsFormTypeMapper>>;
  queryFields?: Readonly<Record<string, AppFormQueryField>>;
  columnResourceLabels?: CmsColumnResourceLabels;
  fieldTypes?: readonly AppFormFieldType[];
}>;

const settingTypes = new Set<string>(cmsSettingTypes);

export function publishAppForm(catalog: {
  registrations: readonly AppFormRegistration[];
  valueTypeNames: ReadonlySet<string>;
}) {
  const mappers: Record<string, CmsFormTypeMapper> = {};
  const queryFields = new Map<string, AppFormQueryField>();
  const columnResourceLabels = new Map<string, CmsColumnResourceLabels>();
  const fieldTypes = new Map<string, AppFormFieldType>();
  for (const registration of catalog.registrations) {
    if (!registration.valueTypes) continue;
    const valueTypes = readCmsValueTypes(registration.key, registration.valueTypes);
    for (const [name, mapper] of Object.entries(valueTypes.mappers)) mappers[name] = mapper;
    for (const [name, build] of Object.entries(valueTypes.queryFields ?? {})) queryFields.set(name, build);
    if (valueTypes.columnResourceLabels) {
      const resource = valueTypes.columnResourceLabels.resource;
      if (columnResourceLabels.has(resource)) throw new Error(`Column resource labels already registered: ${resource}`);
      columnResourceLabels.set(resource, valueTypes.columnResourceLabels);
    }
    for (const field of valueTypes.fieldTypes ?? []) {
      if (fieldTypes.has(field.type)) throw new Error(`Field type ${field.type} is already registered`);
      fieldTypes.set(field.type, field);
    }
  }
  commitPublishedAppForm({
    names: catalog.valueTypeNames,
    mappers,
    queryFields,
    columnResourceLabels,
    fieldTypes,
  });
}

function readCmsValueTypes(key: string, valueTypes: AppFormValueTypes): CmsAppFormValueTypes {
  const value = valueTypes as CmsAppFormValueTypes;
  const names = new Set(value.names);
  const mapperNames = value.mappers ? Object.keys(value.mappers) : [];
  if (mapperNames.length !== names.size || value.names.some((name) => !value.mappers || !Object.hasOwn(value.mappers, name))) {
    throw new Error(`App form registration ${key} does not match its value types`);
  }
  for (const name of Object.keys(value.queryFields ?? {})) assertOwned(key, names, name);
  for (const field of value.fieldTypes ?? []) assertOwned(key, names, field.type);
  for (const name of names) {
    if (settingTypes.has(name)) continue;
    if (!value.queryFields || !Object.hasOwn(value.queryFields, name)) {
      throw new Error(`App form registration ${key} needs a query field for ${name}`);
    }
    if (!value.fieldTypes?.some((field) => field.type === name)) {
      throw new Error(`App form registration ${key} needs field capabilities for ${name}`);
    }
  }
  return value;
}

function assertOwned(key: string, names: ReadonlySet<string>, type: string) {
  if (!names.has(type)) throw new Error(`App form registration ${key} owns an unknown value type ${type}`);
}
