import type { OperationIssue } from "@admin/common/agent/operations";
import { surveyKindFact, surveyKindOrCollection, surveyKinds, type SurveyKind } from "../types/survey-kind.ts";
import {
  surveyDuplicatePolicies,
  surveyIdentityBlocksDuplicate,
  surveyIdentityPolicies,
  surveyMarks,
  type SurveyDuplicatePolicy,
  type SurveyIdentityPolicy,
  type SurveyMark,
} from "../types/survey-record.ts";
import { surveyQuestionFact, surveyQuestionFacts, type SurveyQuestionType } from "../types/survey-question.ts";
import type { AppDataToolbarAction } from "@admin/common/data/types";
import type { SurveyFieldWidth } from "./layout";
import { t, msg } from "@admin/common/i18n";
import { surveyRemarkFilters, type SurveyRemarkFilter } from "./submission-list";

export { surveyRemarkFilters, type SurveyRemarkFilter };
export { surveyKinds, type SurveyKind };
export { surveyDuplicatePolicies, surveyIdentityPolicies, surveyMarks, type SurveyMark };


export const SURVEY_MENU_NODE_KEY = "cms-survey";
export const SURVEY_SETTINGS_MENU_NODE_KEY = "cms-survey-settings";
export const SURVEY_SUBMISSIONS_MENU_NODE_KEY = "cms-survey-submissions";
export const SURVEY_RESPONDENTS_MENU_NODE_KEY = "cms-survey-respondents";
export const SURVEY_ACTIVITY_MENU_NODE_KEY = "cms-survey-activity";
export const surveyPageSizeOptions = [10, 20, 50, 100] as const;
export type SurveySubmissionMarks = Record<SurveyMark, number>;

export function surveyMarkLabel(mark: string) {
  if (mark === "useful") return msg("Useful");
  if (mark === "spam") return msg("Spam");
  return msg("Pending");
}

export function surveyMarkFilterOptions() {
  return [
    { label: msg("All marks"), value: "" },
    ...surveyMarks.map((mark) => ({ label: surveyMarkLabel(mark), value: mark })),
  ];
}

const remarkFilterLabels: Record<SurveyRemarkFilter, string> = {
  present: msg("With remark"),
  absent: msg("Without remark"),
};

export function surveyRemarkFilterOptions() {
  return [
    { label: msg("All remarks"), value: "" },
    ...surveyRemarkFilters.map((value) => ({ label: remarkFilterLabels[value], value })),
  ];
}

export function surveyMarkActions(prefix: string, onMark: (mark: SurveyMark) => void): AppDataToolbarAction[] {
  return surveyMarks.map((mark) => ({
    key: `${prefix}-${mark}`,
    label: t("Mark {mark}", { mark: t(surveyMarkLabel(mark)) }),
    onClick: () => onMark(mark),
  }));
}
export const surveysQueryKey = (siteId: string) => ["survey", siteId] as const;
export const surveySettingsQueryKey = (siteId: string) =>
  ["survey", "settings", siteId] as const;

export type SurveyDefinition =
  any;
export type SurveySettings = any;
export type SurveyDefinitionInput =
  any;
export type SurveyFieldInput = SurveyDefinitionInput["fields"][number];

export const collectionOnlyFieldTypes = ["phone", "email", "password", "select", "date", "datetime", "file", "switch", "hidden"] as const;
export const surveyOnlyFieldTypes = ["radio", "blank", "image_choice", "nps", "rank", "slider"] as const;
export const sharedAnswerFieldTypes = ["text", "textarea", "number", "checkbox"] as const;
export const displayFieldTypes = ["heading", "description", "divider"] as const;

export const surveyFieldTypes = [
  ...collectionOnlyFieldTypes,
  ...surveyOnlyFieldTypes,
  ...sharedAnswerFieldTypes,
  ...displayFieldTypes,
] as const;

type FactField<T extends SurveyQuestionType, Field extends "availability" | "guide"> = (typeof surveyQuestionFacts)[T][Field];
type QuestionTypesFor<Field extends "availability" | "guide", Value extends string> = {
  [K in SurveyQuestionType]: FactField<K, Field> extends Value ? (Value extends FactField<K, Field> ? K : never) : never
}[SurveyQuestionType];
type SameQuestionTypes<Actual, Expected extends SurveyQuestionType> = [Actual] extends [Expected] ? [Expected] extends [Actual] ? true : never : never;
function surveyQuestionGroupsMatch<T extends true>(match: T) {
  return match;
}
surveyQuestionGroupsMatch<SameQuestionTypes<(typeof collectionOnlyFieldTypes)[number], QuestionTypesFor<"availability", "collection">>>(true);
surveyQuestionGroupsMatch<SameQuestionTypes<(typeof surveyOnlyFieldTypes)[number], QuestionTypesFor<"availability", "survey">>>(true);
surveyQuestionGroupsMatch<SameQuestionTypes<(typeof sharedAnswerFieldTypes)[number] | (typeof displayFieldTypes)[number], QuestionTypesFor<"availability", "both">>>(true);
surveyQuestionGroupsMatch<SameQuestionTypes<(typeof displayFieldTypes)[number], QuestionTypesFor<"guide", "layout">>>(true);

export const collectionFieldTypes = [...collectionOnlyFieldTypes, ...sharedAnswerFieldTypes, ...displayFieldTypes] as const;
export const surveyKindFieldTypes = [...surveyOnlyFieldTypes, ...sharedAnswerFieldTypes, ...displayFieldTypes] as const;

const fieldTypesByKind = {
  collection: () => collectionFieldTypes,
  survey: () => surveyKindFieldTypes,
} satisfies Record<SurveyKind, () => readonly string[]>;

export function fieldTypesForKind(kind: SurveyKind) {
  return [...fieldTypesByKind[kind]()];
}

export function duplicatePoliciesForKind(
  kind: SurveyKind,
  identity: SurveyIdentityPolicy = "any",
) {
  const byKind = surveyKindFact(kind).duplicates;
  return byKind.filter((policy) => !surveyIdentityBlocksDuplicate(identity, policy));
}

export type SurveyBuilderField = {
  id: string;
  type: (typeof surveyFieldTypes)[number];
  key: string;
  label: string;
  description: string;
  required: boolean;
  width: SurveyFieldWidth;
  placeholder: string;
  template: string;
  optionsText: string;
  accept: string;
  maxFiles: number;
  minLength: string;
  maxLength: string;
  min: string;
  max: string;
  minLabel: string;
  maxLabel: string;
  rows: number;
  maxFileSize: string;
};

export const surveyNoticeSwitches = ["off", "on"] as const;

export const surveyFieldTypeLabels: Record<(typeof surveyFieldTypes)[number], string> = {
  text: msg("Text"),
  textarea: msg("Long text"),
  email: "Email",
  phone: msg("Phone"),
  password: "Password",
  number: msg("Number"),
  date: msg("Date"),
  datetime: msg("Date and time"),
  blank: msg("Fill in the blank"),
  hidden: "Hidden",
  select: msg("Dropdown"),
  radio: msg("Single choice"),
  checkbox: msg("Multiple choice"),
  switch: msg("Switch"),
  image_choice: msg("Image choice"),
  file: msg("File"),
  nps: "NPS",
  slider: msg("Slider"),
  rank: msg("Ranking"),
  heading: msg("Heading"),
  description: msg("Description"),
  divider: msg("Divider"),
};

export type SurveyBuilderValues = {
  key: string;
  remark: string;
  kind: (typeof surveyKinds)[number];
  identityPolicy: SurveyIdentityPolicy;
  duplicatePolicy: SurveyDuplicatePolicy;
  notifyEmail: string;
  submitterNotice: (typeof surveyNoticeSwitches)[number];
  submitterTemplate: (typeof surveyNoticeSwitches)[number];
  submitterSubject: string;
  submitterText: string;
  submitterHtml: string;
  adminNotice: (typeof surveyNoticeSwitches)[number];
  adminTemplate: (typeof surveyNoticeSwitches)[number];
  adminSubject: string;
  adminText: string;
  adminHtml: string;
  fields: SurveyBuilderField[];
};

export const emptyCollectionField = (): SurveyBuilderField => ({
  id: crypto.randomUUID(),
  type: "text",
  key: "field_1",
  label: "Untitled",
  description: "",
  required: false,
  width: 2,
  placeholder: "",
  template: "",
  optionsText: "",
  accept: "",
  maxFiles: 1,
  minLength: "",
  maxLength: "",
  min: "",
  max: "",
  minLabel: "",
  maxLabel: "",
  rows: 3,
  maxFileSize: "",
});

export const emptySurveyField = (): SurveyBuilderField => ({
  ...emptyCollectionField(),
  type: "radio",
  width: 1,
  label: msg("Question"),
  optionsText: msg("Option"),
});

export const emptySurveyValues = (): SurveyBuilderValues => ({
  key: "",
  remark: "",
  kind: "collection",
  identityPolicy: "any",
  duplicatePolicy: "unlimited",
  notifyEmail: "",
  submitterNotice: "off",
  submitterTemplate: "off",
  submitterSubject: "",
  submitterText: "",
  submitterHtml: "",
  adminNotice: "off",
  adminTemplate: "off",
  adminSubject: "",
  adminText: "",
  adminHtml: "",
  fields: [emptyCollectionField()],
});

export function fieldsForKind(
  kind: (typeof surveyKinds)[number],
  fields: SurveyBuilderField[],
) {
  const allowed = new Set<string>(fieldTypesForKind(kind));
  const next = fields.filter((field) => allowed.has(field.type));
  return next.length > 0 ? next : [kind === "survey" ? emptySurveyField() : emptyCollectionField()];
}

export function nextFieldKey(fields: readonly { key: string }[]) {
  const used = new Set(fields.map((field) => field.key));
  let index = fields.length + 1;
  let key = `field_${index}`;
  while (used.has(key)) {
    index += 1;
    key = `field_${index}`;
  }
  return key;
}

export function freshField(
  kind: (typeof surveyKinds)[number],
  fields: readonly SurveyBuilderField[],
): SurveyBuilderField {
  const field = kind === "survey" ? emptySurveyField() : emptyCollectionField();
  return { ...field, id: crypto.randomUUID(), key: nextFieldKey(fields) };
}

export function generatedSurveyKey(remark: string) {
  const slug = remark
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const base = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug) ? slug : "survey";
  return `${base}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

export const surveyKeyPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const surveyFieldKeyPattern = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

export function surveyFieldVariables(fields: readonly SurveyBuilderField[]) {
  const seen = new Set<string>();
  return fields.flatMap((field) => {
    const key = field.key.trim();
    if (!surveyFieldKeyPattern.test(key) || seen.has(key)) return [];
    seen.add(key);
    const label = field.label.trim() || key;
    return [{ variable: `fields.${key}`, label }];
  });
}

export function surveyNotifyEmail(values: Pick<SurveyBuilderValues, "adminNotice" | "notifyEmail">) {
  const email = values.notifyEmail.trim();
  if (!email) return null;
  const valid = email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (valid) return email;
  return values.adminNotice === "on" ? email : null;
}

export function surveySaveIssues(values: SurveyBuilderValues): OperationIssue[] {
  const issues: OperationIssue[] = [];
  const key = values.key.trim();
  const remark = values.remark.trim();
  if (key && (!surveyKeyPattern.test(key) || key.length > 64))
    issues.push({ tab: "basic", field: "key", message: "The survey key has an invalid format or exceeds 64 characters." });
  if (!remark || remark.length > 160)
    issues.push({ tab: "basic", field: "remark", message: "Enter a remark between 1 and 160 characters." });
  if (!duplicatePoliciesForKind(values.kind, values.identityPolicy).includes(values.duplicatePolicy))
    issues.push({ tab: "basic", field: "duplicatePolicy", message: "Choose a duplicate policy supported by the current survey and identity types." });
  if (!noticeTemplateReady(values.submitterNotice, values.submitterTemplate, values.submitterSubject, values.submitterText, values.submitterHtml))
    issues.push({ tab: "submitter", message: "The submitter template needs a subject, text and HTML. Keep the subject within 998 characters and include {{reference}}." });
  if (!noticeTemplateReady(values.adminNotice, values.adminTemplate, values.adminSubject, values.adminText, values.adminHtml))
    issues.push({ tab: "admin", message: "The admin template needs a subject, text and HTML. Keep the subject within 998 characters and include {{reference}}." });
  if (values.fields.length < 1 || values.fields.length > 40)
    issues.push({ tab: "survey", field: "fields", message: "Add between 1 and 40 questions." });
  const keys = new Set<string>();
  for (const [index, field] of values.fields.entries()) {
    const fieldKey = field.key.trim();
    if (!surveyFieldKeyPattern.test(fieldKey) || fieldKey.length > 64 || keys.has(fieldKey)) {
      issues.push({ tab: "survey", field: `fields.${index}.key`, message: "Each question needs a valid, unique key of up to 64 characters." });
    }
    if (!field.label.trim()) issues.push({ tab: "survey", field: `fields.${index}.label`, message: "Enter a label for the question." });
    keys.add(fieldKey);
  }
  return issues;
}

export function toBuilderValues(form: SurveyDefinition): SurveyBuilderValues {
  const kind = surveyKindOrCollection(form.kind);
  const notices = noticeValues(form.notifications);
  return {
    key: form.key,
    remark: form.remark,
    kind,
    identityPolicy: form.identityPolicy ?? "any",
    duplicatePolicy: form.duplicatePolicy ?? surveyKindFact(kind).defaultDuplicate,
    notifyEmail: form.notifyEmail ?? "",
    ...notices,
    fields: form.definition.fields.flatMap((field: any) => {
      const type = editorFieldType(kind, field);
      if (!type) return [];
      return [{
        id: crypto.randomUUID(),
        type,
        key: field.key,
        label: field.label,
        description: field.description ?? "",
        required: field.required,
        width: field.width,
        placeholder: field.placeholder ?? "",
        template: field.template ?? "",
        optionsText: (field.options ?? []).length
          ? (field.options ?? []).map((option: any) => `${option.label}|${option.value}${option.image ? `|${option.image}` : ""}`).join("\n")
          : (surveyQuestionFact(type)?.requiresOptions ? msg("Option") : ""),
        accept: field.accept ?? "",
        maxFiles: field.maxFiles ?? 1,
        minLength: field.minLength == null ? "" : String(field.minLength),
        maxLength: field.maxLength == null ? "" : String(field.maxLength),
        min: field.min == null ? "" : String(field.min),
        max: field.max == null ? "" : String(field.max),
        minLabel: field.minLabel ?? "",
        maxLabel: field.maxLabel ?? "",
        rows: field.rows ?? 3,
        maxFileSize: field.maxFileSize == null ? "" : String(field.maxFileSize),
      }];
    }),
  };
}

export function toDefinitionPayload(
  values: SurveyBuilderValues,
): SurveyDefinitionInput {
  return {
    notifications: {
      submitterEmail: noticeChannel(
        values.submitterNotice,
        values.submitterTemplate,
        values.submitterSubject,
        values.submitterText,
        values.submitterHtml,
      ),
      adminEmail: noticeChannel(values.adminNotice, values.adminTemplate, values.adminSubject, values.adminText, values.adminHtml),
    },
    fields: values.fields.map((field) => {
      const base: SurveyFieldInput = {
        type: field.type,
        key: field.key.trim(),
        label: field.label.trim(),
        ...(field.description.trim() ? { description: field.description.trim() } : {}),
        required: field.required,
        width: field.width,
        ...(!surveyQuestionFact(field.type)?.blank && field.placeholder.trim()
          ? { placeholder: field.placeholder.trim() }
          : {}),
        ...(surveyQuestionFact(field.type)?.blank && field.template.trim()
          ? { template: field.template.trim() }
          : {}),
      };
      const fact = surveyQuestionFact(field.type);
      if (fact?.editorLength) {
        const minLength = optionalInteger(field.minLength, 0, 10_000);
        const maxLength = optionalInteger(field.maxLength, 1, 10_000);
        Object.assign(base, {
          ...(minLength !== undefined ? { minLength } : {}),
          ...(maxLength !== undefined ? { maxLength } : {}),
        });
      }
      if (fact?.rows) {
        Object.assign(base, {
          rows: optionalInteger(field.rows, 2, 12) ?? 3,
        });
      }
      if (fact?.numberRange || fact?.scale) {
        const min = optionalNumber(field.min);
        const max = optionalNumber(field.max);
        Object.assign(base, {
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          ...(fact.scaleKind === "nps" ? { nps: true } : {}),
          ...(fact.scale && field.minLabel.trim()
            ? { minLabel: field.minLabel.trim() }
            : {}),
          ...(fact.scale && field.maxLabel.trim()
            ? { maxLabel: field.maxLabel.trim() }
            : {}),
        });
      }
      if (fact?.answer === "display") {
        return { ...base, required: false };
      }
      if (fact?.requiresOptions) {
        const options = parseOptionsText(field.optionsText);
        return {
          ...base,
          options:
            options.length > 0
              ? options
              : [{ label: msg("Option"), value: "option" }],
        };
      }
      if (fact?.file) {
        const maxFileSize = optionalInteger(
          field.maxFileSize,
          1,
          25 * 1024 * 1024,
        );
        return {
          ...base,
          ...(field.accept.trim() ? { accept: field.accept.trim() } : {}),
          maxFiles: field.maxFiles || 1,
          ...(maxFileSize !== undefined ? { maxFileSize } : {}),
        };
      }
      return base;
    }),
  };
}

export function parseOptionsText(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [label, optionValue, image] = line.split("|").map((item) => item.trim());
      const valueIsImage = Boolean(optionValue && /^https?:\/\//.test(optionValue) && !image);
      return {
        label: label || optionValue,
        value: valueIsImage ? label : optionValue || label,
        ...(image || valueIsImage ? { image: image || optionValue } : {}),
      };
    });
}

function editorFieldType(
  kind: SurveyKind,
  field: { type: string },
): (typeof surveyFieldTypes)[number] | undefined {
  const allowed = fieldTypesByKind[kind]();
  if ((allowed as readonly string[]).includes(field.type)) return field.type as (typeof surveyFieldTypes)[number];
  return undefined;
}

export function surveyNoticeBlock(values: SurveyBuilderValues) {
  const submitter = channelBlock(
    "Submitter",
    values.submitterNotice,
    values.submitterTemplate,
    values.submitterSubject,
    values.submitterText,
    values.submitterHtml,
  );
  return submitter ?? channelBlock("Admin", values.adminNotice, values.adminTemplate, values.adminSubject, values.adminText, values.adminHtml);
}

function templateComplete(subject: string, text: string, html: string) {
  const parts = [subject, text, html];
  return parts.every((part) => part.trim()) && subject.length <= 998 && parts.some((part) => part.includes("{{reference}}"));
}

export function noticeTemplateReady(
  enabled: SurveyBuilderValues["submitterNotice"],
  custom: SurveyBuilderValues["submitterTemplate"],
  subject: string,
  text: string,
  html: string,
) {
  if (enabled !== "on" || custom !== "on") return true;
  return templateComplete(subject, text, html);
}

function channelBlock(
  name: string,
  enabled: SurveyBuilderValues["submitterNotice"],
  custom: SurveyBuilderValues["submitterTemplate"],
  subject: string,
  text: string,
  html: string,
) {
  if (noticeTemplateReady(enabled, custom, subject, text, html)) return undefined;
  return t("{name} email needs a subject, text, and HTML, including {token}.", { name: t(name), token: "{{reference}}" });
}

function noticeChannel(
  enabled: SurveyBuilderValues["submitterNotice"],
  custom: SurveyBuilderValues["submitterTemplate"],
  subject: string,
  text: string,
  html: string,
) {
  const on = enabled === "on";
  if (custom !== "on" || !templateComplete(subject, text, html)) return { enabled: on };
  return { enabled: on, subject, text, html };
}

function noticeValues(value: unknown): Pick<
  SurveyBuilderValues,
  "submitterNotice" | "submitterTemplate" | "submitterSubject" | "submitterText" | "submitterHtml" | "adminNotice" | "adminTemplate" | "adminSubject" | "adminText" | "adminHtml"
> {
  const row = value && typeof value === "object" ? value as {
    submitterEmail?: { enabled?: unknown; subject?: unknown; text?: unknown; html?: unknown };
    adminEmail?: { enabled?: unknown; subject?: unknown; text?: unknown; html?: unknown };
  } : undefined;
  const submitter = channelValues(row?.submitterEmail);
  const admin = channelValues(row?.adminEmail);
  return {
    submitterNotice: submitter.enabled,
    submitterTemplate: submitter.custom,
    submitterSubject: submitter.subject,
    submitterText: submitter.text,
    submitterHtml: submitter.html,
    adminNotice: admin.enabled,
    adminTemplate: admin.custom,
    adminSubject: admin.subject,
    adminText: admin.text,
    adminHtml: admin.html,
  };
}

function channelValues(value: { enabled?: unknown; subject?: unknown; text?: unknown; html?: unknown; notice?: unknown } | undefined) {
  const text = (item: unknown) => (typeof item === "string" ? item : "");
  const nested = value?.notice && typeof value.notice === "object" ? value.notice as { subject?: unknown; text?: unknown; html?: unknown } : undefined;
  const subject = text(nested?.subject ?? value?.subject);
  const body = text(nested?.text ?? value?.text);
  const html = text(nested?.html ?? value?.html);
  return {
    enabled: value?.enabled === false ? "off" as const : "on" as const,
    custom: [subject, body, html].some((part) => part.trim()) ? "on" as const : "off" as const,
    subject,
    text: body,
    html,
  };
}

function optionalInteger(value: string | number, min: number, max: number) {
  const parsed = typeof value === "number" ? value : Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max)
    return undefined;
  return parsed;
}

function optionalNumber(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return undefined;
  return parsed;
}

export const toErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? t(error.message) : t(fallback);

export function submissionLines(submission: {
  labels?: Record<string, { label?: string; options?: Record<string, string> }>;
  values?: Record<string, unknown>;
}) {
  const labels = submission.labels ?? {};
  const values = submission.values ?? {};
  const extra = Object.keys(values).filter((key) => !labels[key]);
  return [...Object.keys(labels), ...extra].map((key) => {
    const meta = labels[key];
    return { key, label: meta?.label || key, value: submissionValue(values[key], meta?.options) };
  });
}

export type SubmissionDetailFile = {
  id: string;
  fieldKey: string;
  logicalPath: string;
};

export type SubmissionDetailItem = {
  key: string;
  label: string;
  value: string;
  choices: string[];
  images: string[];
  files: SubmissionDetailFile[];
};

export function orderedSubmissionEntries(
  submission: Parameters<typeof submissionEntries>[0],
  fields?: readonly { key: string; label: string }[],
) {
  const entries = submissionEntries(submission);
  if (!fields?.length) return entries;
  const byKey = new Map(entries.map((line) => [line.key, line]));
  const seen = new Set(fields.map((field) => field.key));
  return [
    ...fields.map((field) => byKey.get(field.key) ?? { key: field.key, label: field.label, value: "" }),
    ...entries.filter((line) => !seen.has(line.key)),
  ];
}

export function submissionDetailFields<Field extends { key: string }>(
  surveyId: string,
  rowSurveyId: string,
  fields?: readonly Field[],
) {
  if (!surveyId || rowSurveyId !== surveyId || !fields?.length) return undefined;
  return fields;
}

export function submissionDetailItems(
  submission: Omit<Parameters<typeof submissionEntries>[0], "files" | "labels"> & {
    files?: readonly SubmissionDetailFile[];
    labels?: Record<string, { label?: string; options?: Record<string, string>; images?: Record<string, string> }>;
  },
  fields?: readonly { key: string; label: string }[],
): SubmissionDetailItem[] {
  const filesByField = new Map<string, SubmissionDetailFile[]>();
  for (const file of submission.files ?? []) {
    const current = filesByField.get(file.fieldKey) ?? [];
    current.push(file);
    filesByField.set(file.fieldKey, current);
  }
  const lines = new Map(submissionLines(submission).map((line) => [line.key, line]));
  return orderedSubmissionEntries(submission, fields).flatMap((entry) => {
    const line = lines.get(entry.key);
    const files = filesByField.get(entry.key) ?? [];
    const value = line?.value ?? "";
    if (!value && files.length === 0) return [];
    const options = submission.labels?.[entry.key]?.options;
    const visuals = answerChoiceVisuals(submission.values?.[entry.key], options, submission.labels?.[entry.key]?.images);
    return [{
      key: entry.key,
      label: line?.label || entry.label,
      value,
      choices: visuals.choices,
      images: visuals.images,
      files,
    }];
  });
}

export function submissionEntries(submission: {
  labels?: Record<string, { label?: string; options?: Record<string, string> }>;
  values?: Record<string, unknown>;
  files?: readonly { fieldKey: string; logicalPath: string }[];
}) {
  const lines = submissionLines(submission);
  const names = new Map<string, string[]>();
  for (const file of submission.files ?? []) {
    const name = file.logicalPath.split("/").pop() || file.logicalPath;
    const current = names.get(file.fieldKey) ?? [];
    current.push(name);
    names.set(file.fieldKey, current);
  }
  if (!names.size) return lines;
  const seen = new Set<string>();
  const merged = lines.map((line) => {
    seen.add(line.key);
    const attached = names.get(line.key);
    if (!attached?.length) return line;
    return { ...line, value: [line.value, attached.join(", ")].filter(Boolean).join(", ") };
  });
  for (const [key, attached] of names) {
    if (seen.has(key)) continue;
    merged.push({ key, label: submission.labels?.[key]?.label || key, value: attached.join(", ") });
  }
  return merged;
}

function submissionValue(value: unknown, options?: Record<string, string>) {
  if (Array.isArray(value)) return value.map((item) => labeledOption(String(item), options)).join(", ");
  if (typeof value === "string") return labeledText(value, options);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (value == null) return "";
  return String(value);
}

function labeledText(value: string, options?: Record<string, string>) {
  if (!options) return value;
  const parts = optionCodeList(value, options);
  if (parts) return parts.map((part) => options[part] ?? part).join(", ");
  return options[value] ?? value;
}

export function submissionChoices(value: unknown, options?: Record<string, string>) {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const text = labeledOption(String(item), options).trim();
      return text ? [text] : [];
    });
  }
  if (typeof value !== "string" || !options) return [];
  const parts = optionCodeList(value, options);
  return parts ? parts.map((part) => options[part] ?? part) : [];
}

function answerChoiceVisuals(value: unknown, options?: Record<string, string>, images?: Record<string, string>) {
  const rows = answerChoiceCodes(value, options).flatMap((code) => {
    const text = labeledOption(code, options).trim();
    if (!text) return [];
    return [{ text, image: images?.[code]?.trim() ?? "" }];
  });
  const listed = Array.isArray(value) || Boolean(options && typeof value === "string" && optionCodeList(value, options));
  const pictures = rows.map((row) => row.image);
  return {
    choices: listed ? rows.map((row) => row.text) : [],
    images: pictures.some((image) => image) ? listed ? pictures : pictures.slice(0, 1) : [],
  };
}

function answerChoiceCodes(value: unknown, options?: Record<string, string>) {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value !== "string" || !options) return [];
  return optionCodeList(value, options) ?? (value in options ? [value] : []);
}

function optionCodeList(value: string, options: Record<string, string>) {
  if (value in options || !value.includes(",")) return undefined;
  const parts = value.split(",");
  if (parts.length < 2 || parts.some((part) => !part || !(part in options))) return undefined;
  return parts;
}

function labeledOption(value: string, options?: Record<string, string>) {
  return options?.[value] ?? value;
}
