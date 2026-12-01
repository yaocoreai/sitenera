import { defineCmsValue } from "@service/features/cms/extension.ts";
import { isCmsSurveyRef } from "./resource.ts";
import { surveyReference } from "./field-reference.ts";

export const surveyValueNames = ["survey", "surveys"] as const;

export const surveyValues = [
  defineCmsValue("survey", {
    role: "reference",
    resource: "survey",
    many: false,
    item: null,
    release: "keep",
    invalid: "survey reference",
    accept: (value) => isCmsSurveyRef(value),
    reference: surveyReference,
  }),
  defineCmsValue("surveys", {
    role: "reference",
    resource: "survey",
    many: true,
    item: "survey",
    release: "keep",
    invalid: "survey reference",
    accept: (value) => isCmsSurveyRef(value),
    reference: surveyReference,
  }),
];
