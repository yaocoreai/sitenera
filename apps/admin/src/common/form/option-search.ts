import type { FormFieldOption } from "@admin/common/form/types";

export function searchFormOptions(
  options: readonly FormFieldOption[],
  query: string,
  limit = 40,
): FormFieldOption[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const ranked = options.flatMap((option) => {
    const label = option.label.toLowerCase();
    const value = option.value.toLowerCase();
    const description = option.description?.toLowerCase() ?? "";
    const score =
      value === needle || label === needle
        ? 0
        : value.startsWith(needle) || label.startsWith(needle)
          ? 1
          : value.includes(needle) || label.includes(needle) || description.includes(needle)
            ? 2
            : -1;
    return score < 0 ? [] : [[score, option] as const];
  });
  ranked.sort((left, right) => left[0] - right[0] || left[1].label.localeCompare(right[1].label, "en"));
  return ranked.slice(0, limit).map(([, option]) => option);
}

export function optionsForValues(
  options: readonly FormFieldOption[],
  values: readonly string[],
): FormFieldOption[] {
  const byValue = new Map<string, FormFieldOption>();
  for (const option of options) {
    byValue.set(option.value, option);
    const lower = option.value.toLowerCase();
    if (!byValue.has(lower)) byValue.set(lower, option);
  }
  const seen = new Set<string>();
  return values.flatMap((item) => {
    const trimmed = item.trim();
    if (!trimmed) return [];
    const value = trimmed.toLowerCase();
    if (seen.has(value)) return [];
    seen.add(value);
    return [byValue.get(trimmed) ?? byValue.get(value) ?? { label: item, value: item }];
  });
}

/** Keep selected options first, then append empty-query suggestions. */
export function mergeFormOptions(
  selected: readonly FormFieldOption[],
  suggested: readonly FormFieldOption[],
): FormFieldOption[] {
  const seen = new Set(selected.map((option) => option.value));
  return [...selected, ...suggested.filter((option) => !seen.has(option.value))];
}
