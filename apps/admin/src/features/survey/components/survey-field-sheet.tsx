import { AppForm } from "@admin/common/form/form";
import { useMemo } from "react";
import { z } from "zod";
import { booleanSelectOptions } from "@admin/common/form/select/option-value";
import type { FormFieldSchema } from "@admin/common/form/types";
import { PageSheet } from "@admin/common/shell/page-sheet";
import {
  fieldTypesForKind,
  surveyFieldTypeLabels,
  surveyFieldTypes,
  parseOptionsText,
  type SurveyBuilderField,
  type SurveyBuilderValues,
} from "../lib/survey";
import { surveyFieldWidthNames } from "../types/survey-record.ts";
import { surveyFieldWidths, surveyWidthLabels, type SurveyFieldWidth } from "../lib/layout";
import { surveyQuestionFact, surveyQuestionTypesWhere } from "../types/survey-question.ts";
import { t, msg } from "@admin/common/i18n";


type FieldFormValues = {
  type: SurveyBuilderField["type"];
  label: string;
  description: string;
  width: string;
  placeholder: string;
  template: string;
  required: boolean;
  minLength: string;
  maxLength: string;
  min: string;
  max: string;
  minLabel: string;
  maxLabel: string;
  rows: number;
  options: { label: string; image: string }[];
  accept: string;
  maxFiles: number;
  maxFileSize: string;
};

const schema = z.object({
  type: z.enum(surveyFieldTypes),
  label: z.string(),
  description: z.string(),
  width: z.enum(surveyFieldWidthNames),
  placeholder: z.string(),
  template: z.string(),
  required: z.boolean(),
  minLength: z.string(),
  maxLength: z.string(),
  min: z.string(),
  max: z.string(),
  minLabel: z.string(),
  maxLabel: z.string(),
  rows: z.number(),
  options: z.array(z.object({ label: z.string().max(200), image: z.string() })),
  accept: z.string(),
  maxFiles: z.number(),
  maxFileSize: z.string(),
});

const textTypes = surveyQuestionTypesWhere((fact) => fact.placeholder);
const lengthTypes = surveyQuestionTypesWhere((fact) => fact.editorLength);
const rangeTypes = surveyQuestionTypesWhere((fact) => fact.numberRange || fact.scale);
const scaleLabelTypes = surveyQuestionTypesWhere((fact) => fact.scale);
const optionTypes = surveyQuestionTypesWhere((fact) => fact.requiresOptions);

function toFieldFormValues(field: SurveyBuilderField): FieldFormValues {
  const options = parseOptionsText(field.optionsText);
  return {
    type: field.type,
    label: field.label,
    description: field.description,
    width: String(field.width),
    placeholder: field.placeholder,
    template: field.template,
    required: field.required,
    minLength: field.minLength,
    maxLength: field.maxLength,
    min: field.min,
    max: field.max,
    minLabel: field.minLabel,
    maxLabel: field.maxLabel,
    rows: field.rows,
    options: options.length > 0 ? options.map((option) => ({ label: option.label, image: option.image ?? "" })) : [{ label: "", image: "" }],
    accept: field.accept,
    maxFiles: field.maxFiles,
    maxFileSize: field.maxFileSize,
  };
}

function patchField(current: SurveyBuilderField, next: FieldFormValues): SurveyBuilderField {
  const lines = next.options.flatMap((option) => {
    const label = option.label.trim();
    if (!label) return [];
    const image = (option.image ?? "").trim();
    return [image ? `${label}|${label}|${image}` : label];
  });
  const writesOptions = surveyQuestionFact(next.type)?.requiresOptions === true;
  return {
    ...current,
    type: next.type,
    label: next.label,
    description: next.description,
    width: surveyFieldWidths.includes(Number(next.width) as SurveyFieldWidth) ? Number(next.width) as SurveyFieldWidth : current.width,
    placeholder: surveyQuestionFact(next.type)?.blank ? "" : next.placeholder,
    template: surveyQuestionFact(next.type)?.blank ? next.template : "",
    required: surveyQuestionFact(next.type)?.answer === "display" ? false : next.required,
    minLength: next.minLength,
    maxLength: next.maxLength,
    min: next.min,
    max: next.max,
    minLabel: next.minLabel,
    maxLabel: next.maxLabel,
    rows: next.rows,
    optionsText: writesOptions ? (lines.length > 0 ? lines.join("\n") : msg("Option")) : current.optionsText,
    accept: next.accept,
    maxFiles: next.maxFiles,
    maxFileSize: next.maxFileSize,
  };
}

export function SurveyFieldSheet({
  field,
  kind,
  onOpenChange,
  onChange,
}: {
  field?: SurveyBuilderField;
  kind: SurveyBuilderValues["kind"];
  onOpenChange: (open: boolean) => void;
  onChange: (field: SurveyBuilderField) => void;
}) {
  return (
    <PageSheet
      open={Boolean(field)}
      onOpenChange={onOpenChange}
      title={field?.label.trim() || t("Field")}
      description={t("Title, description, and type. The question key is assigned automatically.")}
      bodyClassName="px-4 pb-6"
    >
      {field ? <SurveyFieldEditor field={field} kind={kind} onChange={onChange} /> : null}
    </PageSheet>
  );
}

export function SurveyFieldEditor({
  field,
  kind,
  onChange,
}: {
  field: SurveyBuilderField;
  kind: SurveyBuilderValues["kind"];
  onChange: (field: SurveyBuilderField) => void;
}) {
  const fields = useMemo<FormFieldSchema<FieldFormValues>[]>(() => {
    if (!field) return [];
    const types = fieldTypesForKind(kind);
    return [
      { name: "label", label: "Title", type: "input", required: true },
      { name: "description", label: msg("Description"), type: "textarea" },
      {
        name: "template",
        label: msg("Text"),
        type: "textarea",
        description: msg("Write the sentence and mark each blank as ${name}. The name is the placeholder."),
        visibleWhen: (values) => surveyQuestionFact(values.type)?.blank === true,
      },
      { name: "placeholder", label: msg("Placeholder"), type: "input", visibleWhen: (values) => textTypes.includes(values.type as never) },
      {
        name: "width",
        label: msg("Width"),
        type: "select",
        visibleWhen: () => kind === "collection",
        options: surveyFieldWidths.map((width) => ({ label: surveyWidthLabels[width], value: String(width) })),
      },
      {
        name: "type",
        label: "Type",
        type: "select",
        options: types.map((type) => ({ label: surveyFieldTypeLabels[type], value: type })),
      },
      {
        name: "required",
        label: "Required",
        type: "select",
        visibleWhen: (values) => surveyQuestionFact(values.type)?.answer !== "display",
        options: [...booleanSelectOptions],
        props: { valueType: "boolean" },
      },
      { name: "minLength", label: msg("Min length"), type: "input", visibleWhen: { field: "type", operator: "in", value: [...lengthTypes] } },
      { name: "maxLength", label: msg("Max length"), type: "input", visibleWhen: { field: "type", operator: "in", value: [...lengthTypes] } },
      { name: "min", label: msg("Min"), type: "input", visibleWhen: { field: "type", operator: "in", value: [...rangeTypes] } },
      { name: "max", label: msg("Max"), type: "input", visibleWhen: { field: "type", operator: "in", value: [...rangeTypes] } },
      { name: "minLabel", label: msg("Min label"), type: "input", visibleWhen: { field: "type", operator: "in", value: [...scaleLabelTypes] } },
      { name: "maxLabel", label: msg("Max label"), type: "input", visibleWhen: { field: "type", operator: "in", value: [...scaleLabelTypes] } },
      { name: "rows", label: msg("Rows"), type: "number", visibleWhen: (values) => surveyQuestionFact(values.type)?.rows === true },
      {
        name: "options",
        label: "Options",
        type: "array",
        visibleWhen: { field: "type", operator: "in", value: [...optionTypes] },
        props: {
          itemLabel: msg("Option"),
          defaultValue: { label: "", image: "" },
          emptyStateText: msg("No options yet."),
          summary: (value: Record<string, unknown>) => ({ title: String(value.label || msg("Option")) }),
          fields: [
            { name: "label", label: "Label", type: "input", required: true },
            { name: "image", label: msg("Image"), type: "input", description: msg("Image address for an image choice."), visibleWhen: () => surveyQuestionFact(field.type)?.optionImages === true },
          ],
        },
      },
      {
        name: "accept",
        label: msg("Accept"),
        type: "input",
        description: msg("Optional types for this question, such as image/* or .pdf. A site list of specific extensions still applies."),
        visibleWhen: (values) => surveyQuestionFact(values.type)?.file === true,
      },
      { name: "maxFiles", label: msg("Max files"), type: "number", visibleWhen: (values) => surveyQuestionFact(values.type)?.file === true },
      { name: "maxFileSize", label: msg("Max file size (bytes)"), type: "input", visibleWhen: (values) => surveyQuestionFact(values.type)?.file === true },
    ];
  }, [field, kind]);
  return (
    <AppForm<FieldFormValues>
      key={field.id}
      schema={schema}
      defaultValues={toFieldFormValues(field)}
      fields={fields}
      layout={{ columns: 1, maxWidth: "full" }}
      onValuesChange={(next) => onChange(patchField(field, next))}
    />
  );
}
