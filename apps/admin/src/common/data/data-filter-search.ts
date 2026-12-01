import { msg } from "@admin/common/i18n";
import { isValid, parse } from "date-fns";

import { isLocalFilterPath, localFilterPaths, omitLocalFilterPaths, preserveLocalFilterPaths } from "@admin/common/data/data-filter-paths";
import { sameFormObjectDraftValue } from "@admin/common/form/form-draft-merge";
import { normalizeFormFieldPath, readFormPath, withFormPathValue } from "@admin/common/form/form-path";
import { decodeSelectFieldValue, readSelectValueType } from "@admin/common/form/select/option-value";
import type { FormQueryValue, FormQueryValueCodec } from "@admin/common/form/types";

export type AppDataFilterSearchField = {
  name?: string;
  type?: string;
  props?: Record<string, unknown>;
  options?: readonly { value: string }[];
  queryValue?: FormQueryValueCodec | false;
};

const missing = Symbol("missing filter");
const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);
const textControls = new Set(["input", "textarea", "color-picker"]);
const calendarControls = new Set(["date-picker", "time-picker", "datetime-picker"]);
const calendarRangeControls = new Set(["date-range-picker", "time-range-picker", "datetime-range-picker"]);
const numberRangeControls = new Set(["number-range", "slider-range"]);

function serializeFilterValue(value: unknown) {
  try {
    return JSON.stringify(value, function (this: Record<string, unknown>, key, current: unknown) {
      const raw = this[key];
      const prototype = raw && typeof raw === "object" ? Object.getPrototypeOf(raw) : null;
      if (unsafeKeys.has(key)
        || (prototype !== null && prototype !== Object.prototype && !Array.isArray(raw))
        || (Array.isArray(this) && current === undefined)
        || typeof current === "function" || typeof current === "symbol"
        || (typeof current === "number" && !Number.isFinite(current))) {
        throw new TypeError(msg("Invalid filter value"));
      }
      return current;
    });
  } catch {
    return undefined;
  }
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    || typeof value === "string" && (value === "" || (value.trim() !== "" && Number.isFinite(Number(value))));
}

function calendarValue(value: unknown, type: string, useSeconds: boolean) {
  if (value === "") return true;
  if (typeof value !== "string") return false;
  if (type === "time-picker" || type === "time-range-picker") {
    return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
  }
  if (type === "date-picker" || type === "date-range-picker") {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && isValid(parse(value, "yyyy-MM-dd", new Date()));
  }
  const dateTime = type === "datetime-picker" ? value.trim().replace("T", " ").replace(/Z$/, "") : value;
  const hasSeconds = type === "datetime-picker" ? dateTime.length === 19 : useSeconds;
  const pattern = hasSeconds ? "yyyy-MM-dd HH:mm:ss" : "yyyy-MM-dd HH:mm";
  return dateTime.length === pattern.length && isValid(parse(dateTime, pattern, new Date()));
}

function standardValue(value: unknown, { type, options, props }: AppDataFilterSearchField, fallback: unknown): unknown {
  if (!type) return value;
  if (value === null && fallback === null) return value;
  if (textControls.has(type)) return typeof value === "string" ? value : undefined;
  if (type === "number" || type === "slider") return numberValue(value) ? value : undefined;
  const useSeconds = props?.useSeconds === true;
  if (calendarControls.has(type)) return calendarValue(value, type, useSeconds) ? value : undefined;
  if (calendarRangeControls.has(type) || numberRangeControls.has(type)) {
    if (!Array.isArray(value) || value.length !== 2) return undefined;
    const range = value.map((item) => item ?? "");
    const valid = numberRangeControls.has(type)
      ? range.every(numberValue)
      : range.every((item) => calendarValue(item, type, useSeconds));
    return valid ? range : undefined;
  }
  if (type !== "select") return value;
  if (props?.multiple === true) {
    return Array.isArray(value) && value.every((item) => options?.some((option) => option.value === item))
      ? value : undefined;
  }
  if (value === "") return value;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return undefined;
  const option = options?.find((entry) => entry.value === String(value));
  if (!option) return undefined;
  return decodeSelectFieldValue(option.value, readSelectValueType(props));
}

export function readDataFilterSearch<TValues extends object>(
  search: string | undefined,
  defaults: TValues,
  fields: readonly AppDataFilterSearchField[],
): TValues {
  if (!search) return defaults;
  let parsed: unknown;
  try {
    parsed = JSON.parse(search);
  } catch {
    return defaults;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;

  const values = parsed as Record<string, unknown>;
  const local = localFilterPaths(fields);
  let restored = defaults;
  for (const field of fields) {
    const name = field.name;
    if (!name || !Object.hasOwn(values, name)) continue;
    const path = normalizeFormFieldPath(name);
    if (isLocalFilterPath(path, local)) continue;
    const prefix = `${path}.`;
    const nested = local.filter((child) => child.startsWith(prefix)).map((child) => child.slice(prefix.length));
    const stored = values[name];
    const raw = omitLocalFilterPaths(stored, nested);
    if (raw !== stored && raw && typeof raw === "object" && Object.keys(raw).length === 0) continue;
    if (serializeFilterValue(raw) === undefined) continue;
    const fallback = readFormPath(defaults, name, missing);
    try {
      const value = field.queryValue ? field.queryValue.decode(raw as FormQueryValue) : standardValue(raw, field, fallback);
      if (value !== undefined && !sameFormObjectDraftValue(value, fallback)) {
        restored = withFormPathValue(restored, name, value);
      }
    } catch {
      continue;
    }
  }
  return preserveLocalFilterPaths(restored, defaults, local);
}

export function restoreLocalFilterValues<TValues extends object>(
  values: TValues,
  current: object,
  fields: readonly AppDataFilterSearchField[],
): TValues {
  return preserveLocalFilterPaths(values, current, localFilterPaths(fields));
}

export function writeDataFilterSearch<TValues extends object>(
  values: TValues,
  defaults: TValues,
  fields: readonly AppDataFilterSearchField[],
): string | undefined {
  const local = localFilterPaths(fields);
  const persisted = omitLocalFilterPaths(values, local);
  const baseline = omitLocalFilterPaths(defaults, local);
  const active = fields.flatMap((field) => {
    const name = field.name;
    if (!name || isLocalFilterPath(normalizeFormFieldPath(name), local)) return [];
    const fallback = readFormPath(baseline, name, missing);
    const raw = readFormPath(persisted, name, missing);
    if (raw === missing) return [];
    const encode = field.queryValue ? field.queryValue.encode : (value: unknown) => standardValue(value, field, fallback);
    try {
      const value = encode(raw);
      if (sameFormObjectDraftValue(value, fallback === missing ? undefined : encode(fallback))) return [];
      const serialized = serializeFilterValue(value);
      return serialized === undefined ? [] : [`${JSON.stringify(name)}:${serialized}`];
    } catch {
      return [];
    }
  });
  return active.length ? `{${active.join(",")}}` : undefined;
}
