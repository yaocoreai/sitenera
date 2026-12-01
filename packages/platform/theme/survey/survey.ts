import type { SurveyRecord } from "@platform/theme/refs.ts";
import { surveyInputType, surveyQuestionFact } from "./question.ts";

export { surveyInputType };

export type SurveyQuestionView = {
  key: string;
  type: string;
  label: string;
  description?: string;
  required: boolean;
  width: 1 | 2 | 3;
  placeholder: string;
  template?: string;
  options: { value: string; label: string; image?: string }[];
  rows?: number;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  accept?: string;
  fileExtensions?: string;
  maxFiles?: number;
  maxFileSize?: number;
  scale?: { min: number; max: number; nps?: boolean; minLabel?: string; maxLabel?: string };
};

export function surveyView(form: SurveyRecord) {
  return {
    ...form,
    questions: form.questions.flatMap(questionView),
  };
}

export function surveyRootAttrs(input: {
  locale: string;
  entryId?: string;
  blockId?: string;
  keepForm?: boolean;
  success?: string;
  failed?: string;
  required?: string;
  requiredByField?: Readonly<Record<string, string>>;
  invalidEmail?: string;
  tooLong?: string;
  tooManyFiles?: string;
}) {
  const set = (name: string, value: string | undefined) => value ? { [name]: value } : {};
  return {
    "data-survey-root": "true",
    "data-locale": input.locale,
    ...(input.keepForm ? { "data-survey-keep-form": "true" } : {}),
    ...set("data-entry-id", input.entryId),
    ...set("data-block-id", input.blockId),
    ...set("data-survey-success", input.success),
    ...set("data-survey-failed", input.failed),
    ...set("data-survey-required", input.required),
    ...set("data-survey-required-by-field", input.requiredByField && JSON.stringify(input.requiredByField)),
    ...set("data-survey-invalid-email", input.invalidEmail),
    ...set("data-survey-too-long", input.tooLong),
    ...set("data-survey-too-many-files", input.tooManyFiles),
  };
}

export type CollectedAnswer = {
  key: string;
  text?: string;
  number?: number;
  option?: string;
  options?: string[];
};

export type CollectedFile = {
  key: string;
  size: number;
  type?: string;
  name?: string;
};

export type AnswerIssueCode = "required" | "email" | "length" | "files" | "invalid";

export type AnswerIssue = { code: AnswerIssueCode; key: string; label: string };

export function answerError(
  questions: readonly SurveyQuestionView[],
  answers: readonly CollectedAnswer[],
  files: readonly CollectedFile[] = [],
) {
  const issue = answerIssue(questions, answers, files);
  return issue ? `Answer ${issue.label}` : undefined;
}

export function answerIssue(
  questions: readonly SurveyQuestionView[],
  answers: readonly CollectedAnswer[],
  files: readonly CollectedFile[] = [],
): AnswerIssue | undefined {
  const byKey = new Map(answers.map((answer) => [answer.key, answer]));
  for (const question of questions) {
    const answer = byKey.get(question.key);
    const fact = surveyQuestionFact(question.type);
    if (fact?.answer === "display") continue;
    if (fact?.answer === "rank") {
      const order = (answer?.text ?? "").split(",").map((item) => item.trim()).filter(Boolean);
      const allowed = new Set(question.options.map((item) => item.value));
      if (order.some((item) => !allowed.has(item)) || new Set(order).size !== order.length) return issue(question, "invalid");
      if (question.required && order.length !== question.options.length) return issue(question, "required");
      continue;
    }
    if (fact?.answer === "text") {
      const text = answer?.text?.trim() ?? "";
      if (question.required && !text) return issue(question, "required");
      if (text.length > 10_000) return issue(question, "length");
      if (text && question.minLength !== undefined && text.length < question.minLength) return issue(question, "length");
      if (text && question.maxLength !== undefined && text.length > question.maxLength) return issue(question, "length");
      if (text && fact.pattern === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return issue(question, "email");
      if (text && fact.pattern === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return issue(question, "invalid");
      if (text && fact.pattern === "datetime" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return issue(question, "invalid");
      continue;
    }
    if (fact?.answer === "number") {
      const value = typeof answer?.number === "number" && Number.isFinite(answer.number) ? answer.number : undefined;
      if (question.required && value === undefined) return issue(question, "required");
      if (value !== undefined && fact.numberRange && question.min !== undefined && value < question.min) return issue(question, "invalid");
      if (value !== undefined && fact.numberRange && question.max !== undefined && value > question.max) return issue(question, "invalid");
      if (value !== undefined && fact.scale && question.scale && (value < question.scale.min || value > question.scale.max)) return issue(question, "invalid");
      continue;
    }
    if (fact?.multiWhenManyOptions && question.options.length > 1) {
      const selected = [...new Set((answer?.options ?? []).map((item) => item.trim()).filter(Boolean))];
      const allowed = new Set(question.options.map((item) => item.value));
      if (selected.some((item) => !allowed.has(item))) return issue(question, "invalid");
      if (selected.length > 40) return issue(question, "invalid");
      if (question.required && selected.length < 1) return issue(question, "required");
      continue;
    }
    if (fact?.file) {
      const uploaded = files.filter((file) => file.key === question.key);
      const maxFiles = question.maxFiles ?? 1;
      if (uploaded.length > maxFiles) return issue(question, "files");
      if (question.required && uploaded.length < 1) return issue(question, "required");
      if (uploaded.some((file) => file.size < 1 || (question.maxFileSize !== undefined && file.size > question.maxFileSize))) return issue(question, "invalid");
      if (uploaded.some((file) => !fileAccepted(question.accept, file.type ?? "", file.name) || !extensionListed(question.fileExtensions, file.name))) return issue(question, "invalid");
      continue;
    }
    const option = answer?.option?.trim() ?? "";
    const allowed = new Set(question.options.map((item) => item.value));
    if (option && allowed.size && !allowed.has(option)) return issue(question, "invalid");
    if (question.required && !option) return issue(question, "required");
  }
  return undefined;
}

function issue(question: SurveyQuestionView, code: AnswerIssueCode): AnswerIssue {
  return { code, key: question.key, label: question.label };
}

export function fileInputAccept(question: { accept?: string; fileExtensions?: string }) {
  const tokens = (question.fileExtensions ?? "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  const site = tokens.includes("*") ? [] : tokens;
  const own = (question.accept ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  if (!site.length) return own.length ? own.join(",") : undefined;
  const ownExtensions = own.filter((item) => item.startsWith("."));
  const ownOther = own.filter((item) => !item.startsWith("."));
  if (ownOther.length) return site.join(",");
  if (!ownExtensions.length) return site.join(",");
  const allowed = new Set(site);
  const kept = ownExtensions.map((item) => item.toLowerCase()).filter((item) => allowed.has(item));
  return kept.length ? kept.join(",") : site.join(",");
}

export function blankSource(question: { template?: string; label: string }) {
  return question.template?.trim() ? question.template : question.label;
}

export function blankItems(source: string) {
  const items: Array<{ kind: "text"; text: string } | { kind: "input"; placeholder: string }> = [];
  const pattern = /\$\{([^{}]*)\}/g;
  let cursor = 0;
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) items.push({ kind: "text", text: source.slice(cursor, index) });
    items.push({ kind: "input", placeholder: match[1].trim() });
    cursor = index + match[0].length;
  }
  if (cursor < source.length) items.push({ kind: "text", text: source.slice(cursor) });
  return items;
}

export function scaleStops(scale: { min: number; max: number } | undefined) {
  if (!scale) return [];
  const values = [];
  for (let value = scale.min; value <= scale.max; value += 1) values.push(value);
  return values;
}

function extensionListed(list: string | undefined, filename: string | undefined) {
  const extensions = (list ?? "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (!extensions.length || extensions.includes("*")) return true;
  const extension = filename?.includes(".") ? `.${filename.split(".").pop()!.toLowerCase()}` : "";
  return extensions.includes(extension);
}

function fileAccepted(accept: string | undefined, contentType: string, filename: string | undefined) {
  if (!accept?.trim()) return true;
  const type = contentType.toLowerCase();
  const extension = filename?.includes(".") ? `.${filename.split(".").pop()!.toLowerCase()}` : "";
  return accept.split(",").some((token) => {
    const expected = token.trim().toLowerCase();
    if (!expected) return false;
    if (expected.startsWith(".")) return expected === extension;
    if (expected.endsWith("/*")) return type.startsWith(expected.slice(0, -1));
    return type === expected;
  });
}

function questionView(value: Readonly<Record<string, unknown>>): SurveyQuestionView[] {
  const key = typeof value.key === "string" ? value.key : "";
  const type = typeof value.type === "string" ? value.type : "";
  if (!key || !type) return [];
  const width = value.width === 1 || value.width === 3 ? value.width : 2;
  const options = Array.isArray(value.options)
    ? value.options.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const option = item as { value?: unknown; label?: unknown; image?: unknown };
        if (typeof option.value !== "string") return [];
        return [{
          value: option.value,
          label: typeof option.label === "string" ? option.label : option.value,
          ...(typeof option.image === "string" && option.image ? { image: option.image } : {}),
        }];
      })
    : [];
  const scale = value.scale && typeof value.scale === "object"
    ? value.scale as { min?: unknown; max?: unknown; nps?: unknown; minLabel?: unknown; maxLabel?: unknown }
    : undefined;
  return [{
    key,
    type,
    label: typeof value.label === "string" ? value.label : key,
    description: typeof value.description === "string" ? value.description : "",
    required: value.required === true,
    width,
    placeholder: typeof value.placeholder === "string" ? value.placeholder : "",
    template: typeof value.template === "string" ? value.template : "",
    options,
    ...(typeof value.rows === "number" ? { rows: value.rows } : {}),
    ...(typeof value.minLength === "number" ? { minLength: value.minLength } : {}),
    ...(typeof value.maxLength === "number" ? { maxLength: value.maxLength } : {}),
    ...(typeof value.min === "number" ? { min: value.min } : {}),
    ...(typeof value.max === "number" ? { max: value.max } : {}),
    ...(typeof value.accept === "string" && value.accept ? { accept: value.accept } : {}),
    ...(typeof value.fileExtensions === "string" && value.fileExtensions ? { fileExtensions: value.fileExtensions } : {}),
    ...(typeof value.maxFiles === "number" ? { maxFiles: value.maxFiles } : {}),
    ...(typeof value.maxFileSize === "number" ? { maxFileSize: value.maxFileSize } : {}),
    ...(scale && typeof scale.min === "number" && typeof scale.max === "number"
      ? {
          scale: {
            min: scale.min,
            max: scale.max,
            ...(scale.nps === true ? { nps: true } : {}),
            ...(typeof scale.minLabel === "string" ? { minLabel: scale.minLabel } : {}),
            ...(typeof scale.maxLabel === "string" ? { maxLabel: scale.maxLabel } : {}),
          },
        }
      : {}),
  }];
}
