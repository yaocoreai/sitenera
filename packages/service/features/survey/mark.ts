import { surveyMarks, type SurveyMark } from "@service/features/survey/survey-record.ts";

export { surveyMarks, type SurveyMark };

const pendingMark = "pending" as const satisfies SurveyMark;

export function surveyMark(value: unknown): SurveyMark {
  return typeof value === "string" && (surveyMarks as readonly string[]).includes(value) ? value as SurveyMark : pendingMark;
}
