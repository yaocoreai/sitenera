import type { FormFieldSchema } from "@admin/common/form/types";
import { uuidReferenceQueryValue } from "@admin/common/data/filter-query-value";
import { cmsQueryFilterFormName } from "@admin/features/cms/public";

type SurveyQueryFilter = { key: string; label: string };
const surveyQueryValue = uuidReferenceQueryValue("survey");

function surveyQueryField(filter: SurveyQueryFilter): FormFieldSchema[] {
  return [{
    name: cmsQueryFilterFormName(filter.key),
    label: filter.label,
    type: "cms-survey",
    queryValue: surveyQueryValue,
    props: { display: "select", multiple: false },
  }];
}

export const surveyQueryFields = {
  survey: surveyQueryField,
  surveys: surveyQueryField,
};
