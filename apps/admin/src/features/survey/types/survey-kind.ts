import { msg } from "@admin/common/i18n";
export const surveyKinds = ["collection", "survey"] as const;
export type SurveyKind = (typeof surveyKinds)[number];

export function surveyKind(value: unknown): SurveyKind | undefined {
  return typeof value === "string" && (surveyKinds as readonly string[]).includes(value)
    ? value as SurveyKind
    : undefined;
}

export function surveyKindOrCollection(value: unknown): SurveyKind {
  return surveyKind(value) ?? "collection";
}

export const surveyKindFacts = {
  collection: {
    definitionTable: "survey_collection_definitions",
    defaultDuplicate: "unlimited",
    duplicates: ["unlimited", "member", "guest", "context"],
    label: msg("Collection"),
    accepts(availability: "both" | "survey" | "collection") {
      return availability === "both" || availability === "collection";
    },
  },
  survey: {
    definitionTable: "survey_definitions",
    defaultDuplicate: "visitor",
    duplicates: ["visitor", "member", "guest", "context"],
    label: "Survey",
    accepts(availability: "both" | "survey" | "collection") {
      return availability === "both" || availability === "survey";
    },
  },
} as const satisfies Record<SurveyKind, {
  definitionTable: string;
  defaultDuplicate: string;
  duplicates: readonly string[];
  label: string;
  accepts: (availability: "both" | "survey" | "collection") => boolean;
}>;

export function surveyKindFact(kind: SurveyKind) {
  return surveyKindFacts[kind];
}
