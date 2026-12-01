import { z } from "zod";
import { colorPickerAgentValue } from "./color-picker/agent-value.ts";
import { getNumberProp } from "./form-control-utils.ts";
import { decodeSelectFieldValue, readSelectValueType, singleSelectOptions } from "./select/option-value.ts";
import { selectableCascaderPaths } from "./cascader/options.ts";
import { pickerClockPattern, pickerClockWithPrecision, readPickerWallClock } from "./datetime-picker/value.ts";
import { sliderAgentValue } from "./slider/agent-value.ts";
import type { BuiltinFormFieldType, FormAgentValueFactory, FormFieldOption } from "./types.ts";

const text: FormAgentValueFactory = (props, field) => {
  if (field?.onSearch || props?.filterPattern || props?.structured) return false;
  if (props?.inputType !== undefined && !["text", "email", "url", "tel", "search"].includes(String(props.inputType))) return false;
  const min = getNumberProp(props, "minLength");
  const max = getNumberProp(props, "maxLength");
  const hasMin = min !== undefined && Number.isInteger(min) && min >= 0;
  const hasMax = max !== undefined && Number.isInteger(max) && max >= 0;
  const schema = z.string().max(hasMax ? Math.min(max, 7000) : 7000);
  return { schema: hasMin ? schema.min(min) : schema, describeNestedSchema: hasMin || hasMax };
};

function number(props: Record<string, unknown> | undefined) {
  const min = getNumberProp(props, "min");
  const max = getNumberProp(props, "max");
  let schema = z.number();
  if (min !== undefined && Number.isFinite(min)) schema = schema.min(min);
  if (max !== undefined && Number.isFinite(max)) schema = schema.max(max);
  return schema;
}

function range(endpoint: z.ZodType, ordered = false) {
  const tuple = z.tuple([endpoint, endpoint]);
  const schema = ordered ? tuple.refine(([start, end]) =>
    start === "" || end === "" || (typeof start === "number" && typeof end === "number" && start <= end) ||
    (typeof start === "string" && typeof end === "string" && start <= end),
  ).describe("Start and end in ascending order.") : tuple.describe("Start and end.");
  return { schema, describeNestedSchema: true, readArray: true };
}

const clock = (seconds: boolean) => z.string().regex(pickerClockPattern)
  .transform((value) => pickerClockWithPrecision(value, seconds))
  .describe("Time HH:mm or HH:mm:ss. Explicit seconds are retained.");
const date = () => z.iso.date();
const dateTime = (seconds: boolean) => z.string().transform((value, context) => {
  const normalized = readPickerWallClock(value);
  if (normalized !== undefined) return seconds && normalized.length === 16 ? `${normalized}:00` : normalized;
  context.addIssue({ code: "custom", message: "Invalid calendar date or time." });
  return z.NEVER;
}).describe("Local YYYY-MM-DD HH:mm[:ss] or a stored YYYY-MM-DDTHH:mm:ssZ. The draft keeps the wall clock and any explicit seconds.");
const empty = (schema: z.ZodType) => z.union([schema, z.literal("")]);

function choices(items: readonly FormFieldOption[], tree: boolean): FormFieldOption[] {
  return items.flatMap((item) => [
    ...(!item.disabled ? [item] : []),
    ...(tree && item.children ? choices(item.children, tree) : []),
  ]);
}

function choice(kind: "select" | "radio" | "checkbox" | "autocomplete" | "tree-select" | "cascader"): FormAgentValueFactory {
  return (props, field) => {
    if (field?.onSearch) return false;
    const multiple = kind === "checkbox" || (kind === "autocomplete" || kind === "tree-select"
      ? Boolean(props?.multiple) : kind !== "radio" && props?.multiple === true);
    const objectValue = (kind === "autocomplete" || kind === "tree-select") && props?.emitValueOnly !== true;
    const valueType = kind === "select" && !multiple ? readSelectValueType(props) : "string";
    const raw = singleSelectOptions(field?.options, valueType);
    const available = kind === "cascader"
      ? selectableCascaderPaths(raw).map((path) => path[path.length - 1]!)
      : choices(raw, kind === "tree-select");
    const options = available.map(({ label, value }) => ({ label: label.slice(0, 120), value: decodeSelectFieldValue(value, valueType) }));
    const allowed = [...new Set(options.map(({ value }) => value))];
    const clearable = kind === "select" ? valueType !== "boolean" && props?.clearable !== false
      : kind === "autocomplete" || kind === "tree-select" || kind === "cascader";
    if (!multiple && clearable && !allowed.includes("")) allowed.push("");
    if (!multiple && !allowed.length) return false;
    const item = allowed.length ? z.literal(allowed) : z.never();
    const selected = multiple
      ? z.array(item).max(200).refine((values) => new Set(values).size === values.length)
      : item;
    const toOption = (value: unknown) => {
      const option = available.find((entry) => entry.value === value)!;
      if (kind === "autocomplete" && multiple) return option;
      const { label, description } = option;
      return { value, label, ...(kind === "autocomplete" && description !== undefined ? { description } : {}) };
    };
    const readOption = (value: unknown) => {
      const id = typeof value === "object" && value !== null && "value" in value ? value.value : value;
      return typeof id === "string" ? id : undefined;
    };
    const schema = objectValue ? selected.transform((value) =>
      Array.isArray(value) ? value.map(toOption) : value === "" ? null : toOption(value)) : selected;
    return {
      schema: schema.describe(multiple ? "Array of distinct option values." : "One available option value."),
      options, describeNestedSchema: multiple, readArray: multiple && !objectValue,
      ...(multiple ? { metadataSchema: z.array(z.string()).max(200).describe("Array of distinct values from the available options.") } : {}),
      ...(objectValue ? { readSelection: (value: unknown) => multiple && Array.isArray(value)
        ? value.map(readOption).filter((id): id is string => id !== undefined) : value === null ? "" : readOption(value) } : {}),
    };
  };
}

export const clearAgentSelection = (picker: string): FormAgentValueFactory => (props) =>
  (props?.multiple === true ? z.array(z.never()).max(0) : z.null())
    .describe(`Clear the selection with ${props?.multiple === true ? "[]" : "null"}. Use ${picker} to select new values.`);

export const builtinAgentValues: Partial<Record<BuiltinFormFieldType, FormAgentValueFactory>> = {
  input: text, textarea: text, code: text, markdown: text,
  number: (props) => ({ schema: number(props), describeNestedSchema: Number.isFinite(props?.min) || Number.isFinite(props?.max) }),
  "number-range": (props) => range(empty(number(props))),
  slider: sliderAgentValue,
  "slider-range": (props) => {
    const schema = sliderAgentValue(props);
    return schema === false ? false : range(schema, true);
  },
  switch: () => ({ schema: z.boolean() }),
  upload: clearAgentSelection("the upload control"),
  select: choice("select"), radio: choice("radio"), checkbox: choice("checkbox"),
  autocomplete: choice("autocomplete"), "tree-select": choice("tree-select"), cascader: choice("cascader"),
  "date-picker": () => empty(date()).describe("Calendar date YYYY-MM-DD or empty string."),
  "time-picker": (props) => {
    const schema = clock(props?.useSeconds === true);
    return props?.clearable === false ? schema : empty(schema);
  },
  "datetime-picker": (props) => empty(dateTime(props?.useSeconds === true)),
  "date-range-picker": () => range(empty(date()), true),
  "time-range-picker": (props) => range(empty(clock(props?.useSeconds === true))),
  "datetime-range-picker": (props) => range(empty(dateTime(props?.useSeconds === true))),
  "color-picker": colorPickerAgentValue,
};
