export const surveyQuestionTypes = [
  "text",
  "textarea",
  "email",
  "phone",
  "password",
  "number",
  "date",
  "datetime",
  "blank",
  "hidden",
  "select",
  "radio",
  "checkbox",
  "switch",
  "image_choice",
  "file",
  "nps",
  "slider",
  "rank",
  "heading",
  "description",
  "divider",
] as const;

export type SurveyQuestionType = (typeof surveyQuestionTypes)[number];

export type SurveyQuestionFact = Readonly<{
  answer: "display" | "rank" | "text" | "number" | "file" | "option";
  storesOptions: boolean;
  requiresOptions: boolean;
  scale: boolean;
  textLength: boolean;
  numberRange: boolean;
  rows: boolean;
  file: boolean;
  blank: boolean;
  pattern: "none" | "email" | "date" | "datetime";
  scaleKind: "none" | "slider" | "nps";
  emptyOptions: "none" | "yes" | "on";
  multiWhenManyOptions: boolean;
  collect: "display" | "file" | "rank" | "checked" | "number" | "blank" | "field";
  skipReset: boolean;
  placeholder: boolean;
  editorLength: boolean;
  optionImages: boolean;
  separator: boolean;
  guide: "written" | "choice" | "scale" | "file" | "layout";
  availability: "both" | "survey" | "collection";
  input: "" | "email" | "tel" | "number" | "date" | "password" | "datetime-local" | "text" | "hidden";
}>;

const textQuestion = {
  answer: "text",
  storesOptions: false,
  requiresOptions: false,
  scale: false,
  textLength: true,
  numberRange: false,
  rows: false,
  file: false,
  blank: false,
  pattern: "none",
  scaleKind: "none",
  emptyOptions: "none",
  multiWhenManyOptions: false,
  collect: "field",
  skipReset: false,
  placeholder: true,
  editorLength: true,
  optionImages: false,
  separator: false,
  guide: "written",
  availability: "both",
  input: "text",
} as const satisfies SurveyQuestionFact;

const optionQuestion = {
  ...textQuestion,
  answer: "option",
  storesOptions: true,
  requiresOptions: true,
  textLength: false,
  placeholder: false,
  editorLength: false,
  guide: "choice",
  availability: "survey",
  input: "",
} as const satisfies SurveyQuestionFact;

export const surveyQuestionFacts = {
  text: textQuestion,
  textarea: { ...textQuestion, rows: true, input: "" },
  email: { ...textQuestion, pattern: "email", availability: "collection", input: "email" },
  phone: { ...textQuestion, availability: "collection", input: "tel" },
  password: { ...textQuestion, availability: "collection", input: "password" },
  number: { ...textQuestion, answer: "number", textLength: false, numberRange: true, collect: "number", editorLength: false, input: "number" },
  date: { ...textQuestion, pattern: "date", editorLength: false, availability: "collection", input: "date" },
  datetime: { ...textQuestion, pattern: "datetime", editorLength: false, availability: "collection", input: "datetime-local" },
  blank: { ...textQuestion, blank: true, collect: "blank", placeholder: false, availability: "survey", input: "" },
  hidden: { ...textQuestion, skipReset: true, availability: "collection", input: "hidden" },
  select: { ...optionQuestion, collect: "field", placeholder: true, availability: "collection" },
  radio: { ...optionQuestion, collect: "checked" },
  checkbox: { ...optionQuestion, emptyOptions: "yes", multiWhenManyOptions: true, collect: "checked", availability: "both" },
  switch: { ...optionQuestion, requiresOptions: false, emptyOptions: "on", collect: "checked", availability: "collection" },
  image_choice: { ...optionQuestion, collect: "checked", optionImages: true },
  file: { ...textQuestion, answer: "file", textLength: false, file: true, collect: "file", placeholder: false, editorLength: false, guide: "file", availability: "collection", input: "" },
  nps: { ...textQuestion, answer: "number", textLength: false, scale: true, scaleKind: "nps", collect: "number", placeholder: false, editorLength: false, guide: "scale", availability: "survey", input: "" },
  slider: { ...textQuestion, answer: "number", textLength: false, scale: true, scaleKind: "slider", collect: "number", placeholder: false, editorLength: false, guide: "scale", availability: "survey", input: "" },
  rank: { ...optionQuestion, answer: "rank", collect: "rank", skipReset: true },
  heading: { ...textQuestion, answer: "display", textLength: false, collect: "display", skipReset: true, placeholder: false, editorLength: false, guide: "layout", input: "" },
  description: { ...textQuestion, answer: "display", textLength: false, collect: "display", skipReset: true, placeholder: false, editorLength: false, guide: "layout", input: "" },
  divider: { ...textQuestion, answer: "display", textLength: false, collect: "display", skipReset: true, placeholder: false, editorLength: false, separator: true, guide: "layout", input: "" },
} as const satisfies Record<SurveyQuestionType, SurveyQuestionFact>;

const questionFacts: Record<SurveyQuestionType, SurveyQuestionFact> = surveyQuestionFacts;

export function surveyQuestionTypesWhere(match: (fact: SurveyQuestionFact) => boolean): SurveyQuestionType[] {
  return surveyQuestionTypes.filter((type) => {
    const fact = surveyQuestionFact(type);
    return fact ? match(fact) : false;
  });
}

export function surveyQuestionFact(type: string): SurveyQuestionFact | undefined {
  return Object.hasOwn(questionFacts, type) ? questionFacts[type as SurveyQuestionType] : undefined;
}

export function surveyInputType(type: string) {
  return surveyQuestionFact(type)?.input ?? "";
}
