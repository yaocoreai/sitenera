import type { FormFieldSchema } from "@admin/common/form/types";
import type { CmsFormTypeMapper } from "./cms-form-types";
import type { CmsColumnResourceLabels } from "./column-resource-labels";

export type AppFormQueryField = (
  filter: { readonly key: string; readonly label: string },
  moduleKeyById: ReadonlyMap<string, string>,
) => FormFieldSchema[];

export type AppFormFieldType = Readonly<{
  type: string;
  queryOperators: readonly string[];
  storage: Readonly<{
    storageType: string;
    repeatable: boolean;
    valueShape: string;
  }>;
  sortable?: boolean;
  searchable?: boolean;
  aggregatable?: boolean;
}>;

export type PublishedAppForm = Readonly<{
  names: ReadonlySet<string>;
  mappers: Readonly<Record<string, CmsFormTypeMapper>>;
  queryFields: ReadonlyMap<string, AppFormQueryField>;
  columnResourceLabels: ReadonlyMap<string, CmsColumnResourceLabels>;
  fieldTypes: ReadonlyMap<string, AppFormFieldType>;
}>;

const emptyPublishedAppForm: PublishedAppForm = {
  names: new Set(),
  mappers: {},
  queryFields: new Map(),
  columnResourceLabels: new Map(),
  fieldTypes: new Map(),
};

let published: PublishedAppForm | undefined;

export function publishedAppForm(): PublishedAppForm {
  return published ?? emptyPublishedAppForm;
}

export function commitPublishedAppForm(value: PublishedAppForm) {
  if (published) throw new Error("App form is already published");
  published = value;
}

export function isActiveCmsValueType(type: string) {
  return publishedAppForm().names.has(type);
}
