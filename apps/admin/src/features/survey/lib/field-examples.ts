import type { SurveyFieldWidth } from "./layout";
import { surveyQuestionFact } from "../types/survey-question.ts";
import {
  emptyCollectionField,
  emptySurveyField,
  surveyFieldTypes,
  type SurveyBuilderField,
  type SurveyBuilderValues,
} from "./survey";
import { msg } from "@admin/common/i18n";

export type SurveyFieldExample = {
  key: string;
  label: string;
  description?: string;
  required?: boolean;
  width?: SurveyFieldWidth;
  placeholder?: string;
  template?: string;
  optionsText?: string;
  accept?: string;
  maxFiles?: number;
  minLength?: string;
  maxLength?: string;
  min?: string;
  max?: string;
  minLabel?: string;
  maxLabel?: string;
  rows?: number;
  maxFileSize?: string;
};

const lightSwatch = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%23f4f4f5'/%3E%3C/svg%3E";
const darkSwatch = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%2318181b'/%3E%3C/svg%3E";

export const surveyFieldExamples: Record<(typeof surveyFieldTypes)[number], SurveyFieldExample> = {
  text: { key: "name", label: "Name", placeholder: msg("Your name"), required: true, width: 2 },
  textarea: { key: "message", label: "Message", placeholder: msg("How can we help?"), required: true, width: 1, rows: 4 },
  email: { key: "email", label: "Email", placeholder: "name@example.com", required: true, width: 2 },
  phone: { key: "phone", label: msg("Phone"), placeholder: "+1 555 0100", width: 2 },
  password: { key: "password", label: "Password", placeholder: msg("At least 8 characters"), required: true, width: 2, minLength: "8" },
  number: { key: "guests", label: msg("Guests"), placeholder: "1", width: 2, min: "1", max: "10" },
  date: { key: "preferred_date", label: msg("Preferred date"), width: 2 },
  datetime: { key: "appointment", label: msg("Appointment"), width: 2 },
  blank: { key: "experience", label: "Experience", template: "I have used this product for ${years} years.", width: 1 },
  hidden: { key: "source", label: "Source", placeholder: "web", width: 2 },
  select: { key: "topic", label: msg("Topic"), placeholder: msg("Choose a topic"), required: true, width: 2, optionsText: "Support\nBilling\nOther" },
  radio: { key: "referral", label: msg("How did you hear about us?"), required: true, optionsText: "Search\nFriend\nSocial" },
  checkbox: { key: "topics", label: msg("What should we cover?"), width: 1, optionsText: "Product\nPricing\nSupport" },
  switch: { key: "updates", label: msg("Email me product updates"), width: 2 },
  image_choice: {
    key: "layout",
    label: msg("Which layout do you prefer?"),
    required: true,
    optionsText: `Light|light|${lightSwatch}\nDark|dark|${darkSwatch}`,
  },
  file: {
    key: "photos",
    label: msg("Photos"),
    description: msg("Up to 3 images."),
    width: 1,
    accept: "image/*",
    maxFiles: 3,
    maxFileSize: String(5 * 1024 * 1024),
  },
  nps: {
    key: "recommendation",
    label: msg("How likely are you to recommend us?"),
    required: true,
    min: "0",
    max: "10",
    minLabel: "Not likely",
    maxLabel: "Very likely",
  },
  slider: { key: "budget", label: msg("Budget"), min: "0", max: "100", minLabel: msg("Low"), maxLabel: msg("High") },
  rank: { key: "priorities", label: msg("Rank what matters most"), required: true, optionsText: "Speed\nDesign\nPrice" },
  heading: { key: "contact", label: msg("Contact"), width: 1 },
  description: { key: "note", label: msg("We reply within one business day."), width: 1 },
  divider: { key: "section", label: msg("Section break"), width: 1 },
};

export function exampleField(
  kind: SurveyBuilderValues["kind"],
  type: (typeof surveyFieldTypes)[number],
  fields: readonly { key: string }[],
): SurveyBuilderField {
  const sample = surveyFieldExamples[type];
  const base = kind === "survey" ? emptySurveyField() : emptyCollectionField();
  const fact = surveyQuestionFact(type);
  const display = fact?.answer === "display";
  return {
    ...base,
    id: crypto.randomUUID(),
    type,
    key: uniqueExampleKey(sample.key, fields),
    label: sample.label,
    description: sample.description ?? "",
    required: display ? false : sample.required ?? false,
    width: kind === "survey" ? 1 : sample.width ?? base.width,
    placeholder: fact?.blank ? "" : sample.placeholder ?? "",
    template: fact?.blank ? sample.template ?? "" : "",
    optionsText: sample.optionsText ?? "",
    accept: sample.accept ?? "",
    maxFiles: sample.maxFiles ?? base.maxFiles,
    minLength: sample.minLength ?? "",
    maxLength: sample.maxLength ?? "",
    min: sample.min ?? "",
    max: sample.max ?? "",
    minLabel: sample.minLabel ?? "",
    maxLabel: sample.maxLabel ?? "",
    rows: sample.rows ?? base.rows,
    maxFileSize: sample.maxFileSize ?? "",
  };
}

function uniqueExampleKey(base: string, fields: readonly { key: string }[]) {
  const used = new Set(fields.map((field) => field.key));
  if (!used.has(base)) return base;
  let index = 2;
  let key = `${base}_${index}`;
  while (used.has(key)) {
    index += 1;
    key = `${base}_${index}`;
  }
  return key;
}
