import { surveyQuestionFact, surveyQuestionTypes, type SurveyQuestionType } from "@service/features/survey/survey-question.ts";
import type { SurveyFieldWidth } from "@service/features/survey/survey-record.ts";

export type { SurveyQuestionType };
export { surveyQuestionTypes };

export const surveyTextAnswerTypes = new Set(surveyQuestionTypes.filter((type) => {
  const fact = surveyQuestionFact(type);
  return fact?.answer === "text" || fact?.answer === "rank";
}));
export const surveyNumberAnswerTypes = new Set(surveyQuestionTypes.filter((type) => surveyQuestionFact(type)?.answer === "number"));
export const surveyScaleAnswerTypes = new Set(surveyQuestionTypes.filter((type) => surveyQuestionFact(type)?.scale === true));
export const surveyDisplayTypes = new Set(surveyQuestionTypes.filter((type) => surveyQuestionFact(type)?.answer === "display"));
export type SurveyQuestion = {
  key: string;
  type: SurveyQuestionType;
  required: boolean;
  width: SurveyFieldWidth;
  options: { value: string; image?: string }[];
  scale?: { min: number; max: number; nps?: boolean };
  rows?: number;
  accept?: string;
  maxFiles?: number;
  maxFileSize?: number;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
};

export type SurveyCopyQuestion = {
  label: string;
  description?: string;
  placeholder?: string;
  template?: string;
  options?: Record<string, string>;
  images?: Record<string, string>;
  scale?: { minLabel?: string; maxLabel?: string };
};

export type SurveyNoticeCopy = { subject: string; text: string; html: string };
export type SurveyNoticeChannel = { enabled: boolean; notice?: SurveyNoticeCopy };

export type SurveyStructure = { questions: SurveyQuestion[] };
export type SurveyCopy = {
  title: string;
  questions: Record<string, SurveyCopyQuestion>;
  notifications?: { submitterEmail: SurveyNoticeChannel; adminEmail: SurveyNoticeChannel };
};

export class SurveyDocumentError extends Error {}

const keyPattern = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export function splitDefinition(
  definition: unknown,
  fallbackTitle: string,
): { structure: SurveyStructure; copy: SurveyCopy } {
  const record = asRecord(definition);
  const fields = Array.isArray(record?.fields) ? record.fields : [];
  if (fields.length < 1 || fields.length > 40) throw new SurveyDocumentError("A survey needs 1 to 40 questions");
  const questions: SurveyQuestion[] = [];
  const copies: Record<string, SurveyCopyQuestion> = {};
  const keys = new Set<string>();
  const notifications = record && Object.prototype.hasOwnProperty.call(record, "notifications")
    ? readNoticeBundle(record.notifications, true)
    : undefined;
  for (const field of fields) {
    const row = asRecord(field);
    if (!row) throw new SurveyDocumentError("Invalid question");
    const key = String(row.key ?? "").trim();
    if (!keyPattern.test(key) || key.length > 64 || keys.has(key)) throw new SurveyDocumentError("Invalid question key");
    keys.add(key);
    const type = normalizeType(row.type);
    const fact = surveyQuestionFact(type)!;
    const label = String(row.label ?? "").trim();
    if (!label || label.length > 200) throw new SurveyDocumentError("Invalid question label");
    const options = readOptions(row);
    if (fact.requiresOptions && options.length < 1) throw new SurveyDocumentError("Choice questions need options");
    if (fact.requiresOptions && options.length > 40) throw new SurveyDocumentError("Too many options");
    if (new Set(options.map((option) => option.value)).size !== options.length) throw new SurveyDocumentError("Duplicate option");
    const scale = fact.scale ? readScale(row, type) : undefined;
    const rows = fact.rows ? boundedInteger(row.rows, 2, 12, "Invalid rows") : undefined;
    const maxFiles = fact.file ? boundedInteger(row.maxFiles, 1, 10, "Invalid file count") : undefined;
    const maxFileSize = fact.file ? boundedInteger(row.maxFileSize, 1, 25 * 1024 * 1024, "Invalid file size") : undefined;
    const minLength = fact.textLength ? boundedInteger(row.minLength, 0, 10_000, "Invalid text length") : undefined;
    const maxLength = fact.textLength ? boundedInteger(row.maxLength, 1, 10_000, "Invalid text length") : undefined;
    const min = fact.numberRange ? boundedFinite(row.min, "Invalid number range") : undefined;
    const max = fact.numberRange ? boundedFinite(row.max, "Invalid number range") : undefined;
    const question: SurveyQuestion = {
      key,
      type,
      required: fact.answer === "display" ? false : row.required === true,
      width: row.width === 1 || row.width === 3 ? row.width : 2,
      options: options.map((option) => ({ value: option.value, ...(option.image ? { image: option.image } : {}) })),
      ...(scale ? { scale } : {}),
      ...(rows !== undefined ? { rows } : {}),
      ...(typeof row.accept === "string" && row.accept.trim() && fact.file ? { accept: row.accept.trim().slice(0, 200) } : {}),
      ...(maxFiles !== undefined ? { maxFiles } : {}),
      ...(maxFileSize !== undefined ? { maxFileSize } : {}),
      ...(minLength !== undefined ? { minLength } : {}),
      ...(maxLength !== undefined ? { maxLength } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
    };
    if (question.minLength !== undefined && question.maxLength !== undefined && question.minLength > question.maxLength) {
      throw new SurveyDocumentError("Invalid text length");
    }
    if (question.min !== undefined && question.max !== undefined && question.min > question.max) {
      throw new SurveyDocumentError("Invalid number range");
    }
    questions.push(question);
    copies[key] = {
      label,
      ...(typeof row.description === "string" && row.description.trim() ? { description: row.description.trim().slice(0, 500) } : {}),
      ...(typeof row.placeholder === "string" && row.placeholder.trim() && !fact.blank ? { placeholder: row.placeholder.trim().slice(0, 200) } : {}),
      ...(fact.blank && typeof row.template === "string" && row.template.trim() ? { template: row.template.trim().slice(0, 2000) } : {}),
      ...(options.length ? { options: Object.fromEntries(options.map((option) => [option.value, option.label])) } : {}),
      ...(options.some((option) => option.image) ? { images: Object.fromEntries(options.flatMap((option) => option.image ? [[option.value, option.image]] : [])) } : {}),
      ...(scale && (typeof row.minLabel === "string" || typeof row.maxLabel === "string")
        ? { scale: { ...(typeof row.minLabel === "string" ? { minLabel: row.minLabel.slice(0, 80) } : {}), ...(typeof row.maxLabel === "string" ? { maxLabel: row.maxLabel.slice(0, 80) } : {}) } }
        : {}),
    };
  }
  return {
    structure: { questions },
    copy: {
      title: fallbackTitle,
      questions: copies,
      ...(notifications ? { notifications } : {}),
    },
  };
}

export function mergeDefinition(structure: SurveyStructure, copy: SurveyCopy) {
  return {
    fields: structure.questions.map((question) => {
      const labels = copy.questions[question.key];
      return {
        type: question.type,
        key: question.key,
        label: labels?.label ?? question.key,
        required: question.required,
        width: question.width,
        ...(labels?.description ? { description: labels.description } : {}),
        ...(labels?.placeholder ? { placeholder: labels.placeholder } : {}),
        ...(surveyQuestionFact(question.type)?.blank && labels?.template ? { template: labels.template } : {}),
        ...(question.options.length
          ? {
              options: question.options.map((option) => ({
                value: option.value,
                label: labels?.options?.[option.value] ?? option.value,
                ...(option.image || labels?.images?.[option.value] ? { image: option.image || labels?.images?.[option.value] } : {}),
              })),
            }
          : {}),
        ...(question.scale
          ? {
              min: question.scale.min,
              max: question.scale.max,
              ...(question.scale.nps ? { nps: true } : {}),
              ...(labels?.scale?.minLabel ? { minLabel: labels.scale.minLabel } : {}),
              ...(labels?.scale?.maxLabel ? { maxLabel: labels.scale.maxLabel } : {}),
            }
          : {}),
        ...(question.rows !== undefined ? { rows: question.rows } : {}),
        ...(question.accept ? { accept: question.accept } : {}),
        ...(question.maxFiles !== undefined ? { maxFiles: question.maxFiles } : {}),
        ...(question.maxFileSize !== undefined ? { maxFileSize: question.maxFileSize } : {}),
        ...(question.minLength !== undefined ? { minLength: question.minLength } : {}),
        ...(question.maxLength !== undefined ? { maxLength: question.maxLength } : {}),
        ...(question.min !== undefined ? { min: question.min } : {}),
        ...(question.max !== undefined ? { max: question.max } : {}),
      };
    }),
  };
}

export function publicQuestions(structure: SurveyStructure, copy: SurveyCopy) {
  return structure.questions.map((question) => {
    const labels = copy.questions[question.key];
    return {
      key: question.key,
      type: question.type,
      label: labels?.label ?? question.key,
      required: question.required,
      width: question.width,
      ...(labels?.description ? { description: labels.description } : {}),
      ...(labels?.placeholder ? { placeholder: labels.placeholder } : {}),
      ...(surveyQuestionFact(question.type)?.blank && labels?.template ? { template: labels.template } : {}),
      ...(question.options.length
        ? {
            options: question.options.map((option) => ({
              value: option.value,
              label: labels?.options?.[option.value] ?? option.value,
              ...(option.image || labels?.images?.[option.value] ? { image: option.image || labels?.images?.[option.value] } : {}),
            })),
          }
        : {}),
      ...(question.scale
        ? {
            scale: {
              min: question.scale.min,
              max: question.scale.max,
              ...(question.scale.nps ? { nps: true } : {}),
              ...(labels?.scale?.minLabel ? { minLabel: labels.scale.minLabel } : {}),
              ...(labels?.scale?.maxLabel ? { maxLabel: labels.scale.maxLabel } : {}),
            },
          }
        : {}),
      ...(question.minLength !== undefined ? { minLength: question.minLength } : {}),
      ...(question.maxLength !== undefined ? { maxLength: question.maxLength } : {}),
      ...(question.min !== undefined ? { min: question.min } : {}),
      ...(question.max !== undefined ? { max: question.max } : {}),
      ...(surveyQuestionFact(question.type)?.rows && question.rows !== undefined ? { rows: question.rows } : {}),
      ...(surveyQuestionFact(question.type)?.file
        ? {
            ...(question.accept ? { accept: question.accept } : {}),
            maxFiles: question.maxFiles ?? 1,
            ...(question.maxFileSize !== undefined ? { maxFileSize: question.maxFileSize } : {}),
          }
        : {}),
    };
  });
}

export function parseStructure(value: string): SurveyStructure {
  const parsed = JSON.parse(value) as SurveyStructure;
  if (!parsed || !Array.isArray(parsed.questions)) throw new SurveyDocumentError("Invalid survey structure");
  return parsed;
}

export function parseCopy(value: string): SurveyCopy {
  const parsed = JSON.parse(value) as SurveyCopy;
  if (!parsed || typeof parsed !== "object") throw new SurveyDocumentError("Invalid survey copy");
  const notifications = readNoticeBundle(parsed.notifications, false);
  return {
    title: parsed.title || "",
    questions: parsed.questions ?? {},
    ...(notifications ? { notifications } : {}),
  };
}

function normalizeType(value: unknown): SurveyQuestionType {
  if (typeof value === "string" && (surveyQuestionTypes as readonly string[]).includes(value)) return value as SurveyQuestionType;
  throw new SurveyDocumentError("Invalid question type");
}

function readOptions(row: Record<string, unknown>) {
  const source = Array.isArray(row.options) ? row.options : [];
  const type = normalizeType(row.type);
  const fact = surveyQuestionFact(type)!;
  const options = source.flatMap((item, index) => {
    const option = asRecord(item);
    if (!option) return [];
    const raw = String(option.value ?? "").trim();
    const label = String(option.label ?? raw).trim();
    if (!raw && !label) return [];
    const value = optionCode(raw || label) || (fact.storesOptions ? `option_${index + 1}` : "");
    if (!value) return [];
    const image = typeof option.image === "string" ? option.image.trim().slice(0, 500) : "";
    return [{ value, label: (label || value).slice(0, 200), ...(image ? { image } : {}) }];
  });
  if (fact.emptyOptions === "yes" && options.length === 0) return [{ value: "yes", label: "Yes" }];
  if (fact.emptyOptions === "on" && options.length === 0) return [{ value: "on", label: "On" }];
  return options;
}

function optionCode(value: string) {
  const code = value.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(code) ? code : "";
}

function readScale(row: Record<string, unknown>, type: SurveyQuestionType) {
  const fallbackMin = 0;
  const fact = surveyQuestionFact(type);
  const fallbackMax = fact?.scaleKind === "slider" ? 100 : 10;
  const min = boundedFinite(row.min, "Invalid scale") ?? fallbackMin;
  const max = boundedFinite(row.max, "Invalid scale") ?? fallbackMax;
  const span = fact?.scaleKind === "slider" ? 1000 : 20;
  if (max < min || max - min > span) throw new SurveyDocumentError("Invalid scale");
  return { min, max, ...(fact?.scaleKind === "nps" ? { nps: true } : {}) };
}

function boundedInteger(value: unknown, min: number, max: number, message: string) {
  if (value == null || value === "") return undefined;
  const parsed = integer(value, min, max);
  if (parsed === undefined) throw new SurveyDocumentError(message);
  return parsed;
}

function integer(value: unknown, min: number, max: number) {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : undefined;
  if (parsed === undefined || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) return undefined;
  return parsed;
}

function boundedFinite(value: unknown, message: string) {
  if (value == null || value === "") return undefined;
  const parsed = finite(value);
  if (parsed === undefined) throw new SurveyDocumentError(message);
  return parsed;
}

function finite(value: unknown) {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : undefined;
  if (parsed === undefined || !Number.isFinite(parsed)) return undefined;
  return parsed;
}

function readNoticeBundle(value: unknown, strict: boolean): SurveyCopy["notifications"] | undefined {
  if (value == null) {
    if (strict) throw new SurveyDocumentError("Invalid notification");
    return undefined;
  }
  const row = asRecord(value);
  if (!row) {
    if (strict) throw new SurveyDocumentError("Invalid notification");
    return undefined;
  }
  const submitterEmail = readNoticeChannel(row.submitterEmail, strict);
  const adminEmail = readNoticeChannel(row.adminEmail, strict);
  if (!submitterEmail || !adminEmail) return undefined;
  return { submitterEmail, adminEmail };
}

function readNoticeChannel(value: unknown, strict: boolean): SurveyNoticeChannel | undefined {
  if (value == null) return { enabled: true };
  const row = asRecord(value);
  if (!row) {
    if (strict) throw new SurveyDocumentError("Invalid notification");
    return undefined;
  }
  const enabled = row.enabled !== false;
  const source = asRecord(row.notice) ?? row;
  const hasBody = source.subject != null || source.text != null || source.html != null;
  const notice = readNotice(source);
  if (hasBody && (!notice || !noticeHasReference(notice))) {
    if (strict) throw new SurveyDocumentError("Invalid notification");
    return { enabled };
  }
  return notice ? { enabled, notice } : { enabled };
}

function readNotice(value: unknown): SurveyNoticeCopy | undefined {
  const row = asRecord(value);
  if (!row) return undefined;
  const subject = typeof row.subject === "string" ? row.subject : "";
  const text = typeof row.text === "string" ? row.text : "";
  const html = typeof row.html === "string" ? row.html : "";
  if (!subject.trim() || subject.length > 998 || !text.trim() || !html.trim()) return undefined;
  return { subject, text, html };
}

function noticeHasReference(notice: SurveyNoticeCopy) {
  return [notice.subject, notice.text, notice.html].some((part) => part.includes("{{reference}}"));
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}
