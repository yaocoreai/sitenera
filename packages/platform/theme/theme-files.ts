import { findTemplateSeed, type ManifestTemplate } from "./manifest.ts";

export function themeFolderKey(path: string) {
  const folder = path.split("/").at(-2);
  if (!folder || folder === "." || folder === "..") throw new Error(`Theme file is outside its folder: ${path}`);
  return folder;
}

export function indexThemeCompatible(modules: Record<string, { compatible?: unknown }>) {
  const indexed = new Map<string, (content: Record<string, unknown>) => Record<string, unknown>>();
  for (const [path, loaded] of Object.entries(modules)) {
    if (typeof loaded.compatible !== "function") continue;
    indexed.set(themeFolderKey(path), loaded.compatible as (content: Record<string, unknown>) => Record<string, unknown>);
  }
  return indexed;
}

export function indexThemeModules<T>(modules: Record<string, { default: T }>, label: string) {
  const indexed = new Map<string, T>();
  for (const [path, loaded] of Object.entries(modules)) {
    const key = themeFolderKey(path);
    if (indexed.has(key)) throw new Error(`Duplicate theme ${label}: ${key}`);
    indexed.set(key, loaded.default);
  }
  return indexed;
}

export function resolveThemeTemplateKey(
  templateKey: string, catalogKeys: readonly string[], instances?: readonly Pick<ManifestTemplate, "key" | "instanceKey">[],
) {
  const instance = findTemplateSeed(templateKey, instances);
  if (instance) return instance.key;
  if (catalogKeys.includes(templateKey)) return templateKey;
  const matched = catalogKeys.filter((key) => templateKey.startsWith(`${key}.`)).sort((left, right) => right.length - left.length)[0];
  if (matched) return matched;
  return templateKey;
}

export function requireThemeKeys(actual: Iterable<string>, expected: readonly string[], label: string) {
  const found = new Set(actual);
  const wanted = new Set(expected);
  for (const key of wanted) {
    if (!found.has(key)) throw new Error(`Theme ${label} is missing: ${key}`);
  }
  for (const key of found) {
    if (!wanted.has(key)) throw new Error(`Theme ${label} has no matching setting.ts: ${key}`);
  }
}
