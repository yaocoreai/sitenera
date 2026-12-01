import { defineAppFormRegistration } from "@admin/common/form/registry";
import type { CmsAppFormValueTypes } from "@admin/features/cms/public";
import { surveyColumnResourceLabels } from "./column-resource";
import { surveyColumnValues } from "./column-value";
import { surveyReferenceControls } from "./form-controls";
import { surveyFormTypeMappers } from "./form-type";
import { surveyFieldTypes } from "./field-types";
import { surveyQueryFields } from "./query-fields";

export const surveyCmsType = defineAppFormRegistration({
  key: "survey",
  controls: surveyReferenceControls.controls,
  columnValues: surveyColumnValues,
  valueTypes: {
    names: ["survey", "surveys"],
    mappers: surveyFormTypeMappers,
    queryFields: surveyQueryFields,
    columnResourceLabels: surveyColumnResourceLabels,
    fieldTypes: surveyFieldTypes,
  } satisfies CmsAppFormValueTypes,
});
