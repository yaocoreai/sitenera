import type { FormConditionOperator, FormFieldSchema } from "@admin/common/form/types";
import type { CmsFormTypeMapper } from "@admin/features/cms/public";
import { surveyKind } from "./types/survey-kind";

const surveyControlName = "cms-survey";

const formConditionOperators = {
  eq: "equals",
  neq: "notEquals",
  in: "in",
  notIn: "notIn",
  truthy: "truthy",
  falsy: "falsy",
} as const satisfies Record<string, FormConditionOperator>;

type SettingCondition = {
  field: string;
  operator: keyof typeof formConditionOperators;
  value?: unknown;
};

type SurveySettingField = {
  type: string;
  id: string;
  label: string;
  description?: string;
  required?: boolean;
  reference?: string;
  minItems?: number;
  maxItems?: number;
  visibleWhen?: { all?: SettingCondition[]; any?: SettingCondition[] };
};

function isSurveySettingField(field: Parameters<CmsFormTypeMapper>[0]): field is Parameters<CmsFormTypeMapper>[0] & SurveySettingField {
  return field.type !== "tree";
}

function adaptCondition(condition: SettingCondition) {
  return {
    field: condition.field,
    operator: formConditionOperators[condition.operator],
    ...(Object.hasOwn(condition, "value") ? { value: condition.value } : {}),
  };
}

function surveyMapper(field: Parameters<CmsFormTypeMapper>[0], multiple: boolean): FormFieldSchema {
  if (!isSurveySettingField(field)) throw new TypeError("Survey setting cannot be a tree");
  const kind = surveyKind(field.reference);
  return {
    name: field.id,
    label: field.label,
    description: field.description,
    required: field.required,
    visibleWhen: field.visibleWhen ? {
      ...(field.visibleWhen.all ? { all: field.visibleWhen.all.map(adaptCondition) } : {}),
      ...(field.visibleWhen.any ? { any: field.visibleWhen.any.map(adaptCondition) } : {}),
    } : undefined,
    type: surveyControlName,
    props: {
      multiple,
      minItems: field.minItems,
      maxItems: field.maxItems,
      ...(kind ? { kind } : {}),
    },
  };
}

export const surveyFormTypeMappers = {
  survey: (field) => surveyMapper(field, false),
  surveys: (field) => surveyMapper(field, true),
} satisfies Readonly<Record<string, CmsFormTypeMapper>>;
