import { errorTemplateKey } from "../../contract/error-template.ts";
import { findTemplateSeed } from "../../contract/manifest.ts";
import type { FormFieldOption } from "@admin/common/form/types";

export const defaultTemplateOptionLabel = "Default";

export type SiteTemplateOption = Readonly<{
  key: string;
  groupKey: string;
  label?: string;
}>;

function directoryOptionValue(groupKey: string) {
  return `directory:${groupKey}`;
}

export function templateInstanceLabel(groupKey: string, instanceKey: string) {
  const prefix = `${groupKey}.`;
  return instanceKey.startsWith(prefix)
    ? instanceKey.slice(prefix.length)
    : instanceKey;
}

export function templateGroupKeyForInstance(instanceKey: string, directories: readonly string[] = []) {
  if (directories.includes(instanceKey)) return instanceKey;
  const matched = directories
    .filter((key) => instanceKey.startsWith(`${key}.`))
    .sort((left, right) => right.length - left.length)[0];
  if (matched) return matched;
  const lastDot = instanceKey.lastIndexOf(".");
  return lastDot > 0 ? instanceKey.slice(0, lastDot) : instanceKey;
}

export function buildTemplateCascaderOptions(
  templates: readonly SiteTemplateOption[],
  extraInstanceKeys: readonly string[] = [],
  directories: readonly string[] = [],
): FormFieldOption[] {
  const byKey = new Map(templates.map((template) => [template.key, template]));
  for (const extra of extraInstanceKeys) {
    const key = extra.trim();
    if (!key || byKey.has(key)) continue;
    byKey.set(key, { key, groupKey: templateGroupKeyForInstance(key, directories) });
  }
  const groups = new Map<string, SiteTemplateOption[]>();
  for (const template of byKey.values()) {
    const items = groups.get(template.groupKey) ?? [];
    items.push(template);
    groups.set(template.groupKey, items);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([groupKey, items]) => ({
      label: groupKey,
      value: directoryOptionValue(groupKey),
      children: [...items]
        .sort((left, right) => left.key.localeCompare(right.key))
        .map((item) => ({
          label: item.label || templateInstanceLabel(groupKey, item.key),
          value: item.key,
          ...(item.label ? { literal: true } : {}),
        })),
    }));
}

export function resolveTemplateInstanceKey(
  preferred: string | null | undefined,
  templates: readonly SiteTemplateOption[],
  fallbackGroupKey?: string,
): string {
  const trimmed = preferred?.trim() ?? "";
  if (trimmed && templates.some((template) => template.key === trimmed))
    return trimmed;
  if (trimmed) {
    const fromPreferredGroup = pickFromGroup(templates, trimmed);
    if (fromPreferredGroup) return fromPreferredGroup;
    return trimmed;
  }
  if (fallbackGroupKey) {
    const seed = templates.find((template) => template.key === fallbackGroupKey);
    if (seed) return seed.key;
    const fromFallback = pickFromGroup(templates, fallbackGroupKey);
    if (fromFallback) return fromFallback;
  }
  return "";
}

function pickFromGroup(
  templates: readonly SiteTemplateOption[],
  groupKey: string,
) {
  if (!groupKey) return undefined;
  const inGroup = templates
    .filter((template) => template.groupKey === groupKey)
    .sort((left, right) => left.key.localeCompare(right.key));
  return inGroup.find((template) => template.key === groupKey)?.key ?? inGroup[0]?.key;
}

export type TemplateSelectOption = {
  id: string;
  name: string;
  key: string;
  baseKey: string;
};

export function templateSelectOptions(
  templates: readonly Pick<TemplateSelectOption, "id" | "name" | "key">[],
  seeds: readonly { instanceKey: string }[],
): TemplateSelectOption[] {
  return templates.flatMap(({ id, name, key }) => {
    const seed = findTemplateSeed(key, seeds);
    return seed && seed.instanceKey !== errorTemplateKey
      ? [{ id, name, key, baseKey: seed.instanceKey }]
      : [];
  });
}

export function buildTemplateFamilyOptions(
  templates: readonly { key: string; name?: string }[],
  seeds: readonly { instanceKey: string; label: string }[],
): FormFieldOption[] {
  const bySeed = new Map<string, FormFieldOption[]>();
  for (const template of templates) {
    const seed = findTemplateSeed(template.key, seeds);
    if (!seed || seed.instanceKey === errorTemplateKey) continue;
    const children = bySeed.get(seed.instanceKey) ?? [];
    const isDefault = template.key === seed.instanceKey;
    const label = template.name || template.key;
    children.push(isDefault
      ? { label: defaultTemplateOptionLabel, value: template.key, literal: true }
      : { label, value: template.key, literal: true });
    bySeed.set(seed.instanceKey, children);
  }
  return seeds.flatMap((seed) => {
    const children = bySeed.get(seed.instanceKey);
    if (!children?.length) return [];
    children.sort((left, right) => Number(right.value === seed.instanceKey) - Number(left.value === seed.instanceKey)
      || left.label.localeCompare(right.label) || left.value.localeCompare(right.value));
    return [{ label: seed.label, value: directoryOptionValue(seed.instanceKey), literal: true, children }];
  });
}
