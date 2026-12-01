import type { AppDataFilterSearchField } from "@admin/common/data/data-filter-search";
import { normalizeFormFieldPath, readFormPath, withFormPathValue } from "@admin/common/form/form-path";

const missing = Symbol("missing local filter");

export function localFilterPaths(fields: readonly AppDataFilterSearchField[]): string[] {
  return fields.flatMap((field) => {
    if (!field.name) return [];
    const path = normalizeFormFieldPath(field.name);
    const inputType = field.props?.inputType;
    if (field.queryValue === false || field.type === "password"
      || (field.type === "input" && typeof inputType === "string" && inputType.toLowerCase() === "password")) return [path];
    if (field.type !== "object" && field.type !== "array" && field.type !== "tree") return [];
    const children: unknown = field.props?.fields;
    if (!Array.isArray(children)) return [];
    const nested = localFilterPaths(children);
    if (field.type === "object") return nested.map((child) => `${path}.${child}`);
    return nested.length ? [path] : [];
  });
}

export function isLocalFilterPath(path: string, local: readonly string[]) {
  return local.some((base) => path === base || path.startsWith(`${base}.`));
}

function omitPath(value: unknown, [key, ...children]: readonly string[]): unknown {
  if (!key || !value || typeof value !== "object" || !Object.hasOwn(value, key)) return value;
  const record = value as Record<string, unknown>;
  const child = children.length ? omitPath(record[key], children) : null;
  if (children.length && child === record[key]) return value;
  if (Array.isArray(value)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) return value;
    const copy = value.slice();
    copy[Number(key)] = child;
    return copy;
  }
  if (children.length) return { ...record, [key]: child };
  const copy = { ...record };
  delete copy[key];
  return copy;
}

export function omitLocalFilterPaths(value: unknown, paths: readonly string[]) {
  return paths.reduce<unknown>((result, path) => omitPath(result, path.split(".")), value);
}

export function preserveLocalFilterPaths<TValues extends object>(values: TValues, current: object, paths: readonly string[]): TValues {
  return paths.reduce((result, path) => {
    const previous = readFormPath(current, path, missing);
    if (previous === readFormPath(result, path, missing)) return result;
    if (previous === missing) return omitLocalFilterPaths(result, [path]) as TValues;
    return withFormPathValue(result, path, previous);
  }, values);
}
