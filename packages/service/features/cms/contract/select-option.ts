export type CmsSelectOption = {
  readonly label: string;
  readonly value: string | number;
};

export function readCmsSelectOption(value: unknown): CmsSelectOption | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const option = value as { label?: unknown; value?: unknown };
  if (typeof option.label !== "string" || !option.label.trim()) return undefined;
  if (typeof option.value === "number") return Number.isFinite(option.value) ? { label: option.label, value: option.value } : undefined;
  if (typeof option.value !== "string") return undefined;
  return { label: option.label, value: option.value };
}

export function cmsSelectOptionKey(value: string | number) {
  return `${typeof value}:${String(value)}`;
}

export function cmsSelectOptionSelected(option: unknown, value: unknown) {
  const parsed = readCmsSelectOption(option);
  return parsed !== undefined && parsed.value === value;
}

export function cmsSelectOptionsAcceptable(options: unknown) {
  if (!Array.isArray(options) || options.length === 0) return false;
  const seen = new Set<string>();
  for (const option of options) {
    const parsed = readCmsSelectOption(option);
    if (!parsed) return false;
    const key = cmsSelectOptionKey(parsed.value);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}
