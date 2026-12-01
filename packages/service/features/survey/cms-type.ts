import { defineCmsType } from "@service/features/cms/extension.ts";
import { surveyResource } from "./resource.ts";
import { surveyRef } from "./public-ref.ts";
import { surveyValues } from "./values.ts";

export const surveyCmsType = defineCmsType({
  key: "survey",
  kind: "public",
  manifest: false,
  values: surveyValues,
  resource: surveyResource,
  resolver: surveyRef,
});
