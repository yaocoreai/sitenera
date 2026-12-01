import type { FormFieldSchema } from '@admin/common/form/types';
import type { CmsFormField } from './setting-fields';

export type CmsFormTypeMapperContext = {
  toFormFields: (fields: readonly CmsFormField[]) => FormFieldSchema[];
};

export type CmsFormTypeMapper = (
  field: CmsFormField,
  ctx: CmsFormTypeMapperContext,
) => FormFieldSchema;

export type CmsFormTypeRegistry = {
  readonly mappers: Readonly<Record<string, CmsFormTypeMapper>>;
};
