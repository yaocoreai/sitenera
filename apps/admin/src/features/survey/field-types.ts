import {
  cmsFieldReferenceQueryOperators,
  cmsFieldRepeatableReferenceQueryOperators,
  type AppFormFieldType,
} from "@admin/features/cms/public";

const surveyReference = '{ reference: "survey", id }';

export const surveyFieldTypes = [
  {
    type: "survey",
    queryOperators: cmsFieldReferenceQueryOperators,
    sortable: true,
    storage: { storageType: "refId", repeatable: false, valueShape: surveyReference },
  },
  {
    type: "surveys",
    queryOperators: cmsFieldRepeatableReferenceQueryOperators,
    sortable: false,
    storage: { storageType: "refId", repeatable: true, valueShape: `[${surveyReference}]` },
  },
] as const satisfies readonly AppFormFieldType[];
