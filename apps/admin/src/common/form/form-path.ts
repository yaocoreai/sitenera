import { get, set, type Control, type FieldPath, type FieldPathValue, type FieldValues } from "react-hook-form";

export function readFormFieldValue<TValues extends FieldValues, TName extends FieldPath<TValues>>(
  control: Control<TValues>,
  name: TName,
): FieldPathValue<TValues, TName> {
  return get(control._state.mount ? control._formValues : control._defaultValues, name);
}

export function normalizeFormFieldPath(path: string) {
  return /[[\]'"]/.test(path) ? path.split(/[.[\]'"]/).filter(Boolean).join(".") : path;
}

export function readFormPath(values: unknown, path: string, missing?: unknown): unknown {
  let current = values;
  for (const key of normalizeFormFieldPath(path).split(".")) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) return missing;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export function withFormPathValue<T extends object>(record: T, path: string, value: unknown): T {
  const result = (Array.isArray(record) ? record.slice() : { ...record }) as T;
  let source: unknown = record;
  let target: object = result;
  for (const key of normalizeFormFieldPath(path).split(".").slice(0, -1)) {
    const branch = readFormPath(source, key);
    if (!branch || typeof branch !== "object") break;
    const copy = Array.isArray(branch) ? branch.slice() : { ...branch };
    set(target, key, copy);
    source = branch;
    target = copy;
  }
  set(result, path, value);
  return result;
}
