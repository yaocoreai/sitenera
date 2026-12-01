import { surveyFieldWidths, type SurveyFieldWidth } from "../types/survey-record.ts";

export { surveyFieldWidths, type SurveyFieldWidth };

const surveyFieldColumnSpans = {
  1: 6,
  2: 3,
  3: 2,
} as const satisfies Record<SurveyFieldWidth, 6 | 3 | 2>;

export function surveyFieldColumnSpan(width: SurveyFieldWidth) {
  return surveyFieldColumnSpans[width];
}

export const surveyWidthLabels: Record<SurveyFieldWidth, string> = {
  1: "1 / 1",
  2: "1 / 2",
  3: "1 / 3",
};
