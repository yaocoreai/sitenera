import type { FormFieldOption } from "../types.ts";

export const selectValueTypes = ["string", "number", "boolean"] as const;
export type SelectValueType = (typeof selectValueTypes)[number];

export const booleanSelectOptions = [
  { label: "Yes", value: "true" },
  { label: "No", value: "false" },
] as const;

export function singleSelectOptions(options: readonly FormFieldOption[] | undefined, valueType: SelectValueType): readonly FormFieldOption[] {
  return valueType === "boolean" && !options?.length ? booleanSelectOptions : options ?? [];
}

export function readSelectValueType(props: unknown): SelectValueType {
  const valueType =
    props && typeof props === "object" && "valueType" in props
      ? (props as { valueType?: unknown }).valueType
      : undefined;
  return typeof valueType === "string" && (selectValueTypes as readonly string[]).includes(valueType)
    ? valueType as SelectValueType
    : "string";
}

const encodeSelectFieldValues = {
  boolean(value: unknown) {
    if (value === true) return "true";
    if (value === false) return "false";
    return "";
  },
  number(value: unknown) {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return typeof value === "string" ? value : "";
  },
  string(value: unknown) {
    return typeof value === "string" ? value : "";
  },
} satisfies Record<SelectValueType, (value: unknown) => string>;

export function encodeSelectFieldValue(value: unknown, valueType: SelectValueType): string {
  return encodeSelectFieldValues[valueType](value);
}

const decodeSelectFieldValues = {
  boolean: (encoded: string) => encoded === "true",
  number(encoded: string) {
    const parsed = Number(encoded);
    return Number.isFinite(parsed) ? parsed : encoded;
  },
  string: (encoded: string) => encoded,
} satisfies Record<SelectValueType, (encoded: string) => string | number | boolean>;

export function decodeSelectFieldValue(encoded: string, valueType: SelectValueType): string | number | boolean {
  return decodeSelectFieldValues[valueType](encoded);
}
