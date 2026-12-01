import { optionsForValues, searchFormOptions } from '@admin/common/form/option-search';
import type { FormFieldOption } from '@admin/common/form/types';
import { languages } from '@admin/enums/languages';

let languageOptions: FormFieldOption[] | undefined;

export function languageSelectOptions(): FormFieldOption[] {
  if (languageOptions) return languageOptions;
  const labelCount = new Map<string, number>();
  for (const [, name] of languages) labelCount.set(name, (labelCount.get(name) ?? 0) + 1);
  languageOptions = languages.map(([code, name]) => ({
    label: (labelCount.get(name) ?? 0) > 1 ? `${name} (${code})` : name,
    value: code,
  }));
  return languageOptions;
}

/** Catalog code for a site language, without Intl canonicalization. */
export function listedLanguageCode(value: string): string | undefined {
  const key = value.trim().toLowerCase().replace(/_/g, '-');
  if (!key) return undefined;
  return languageSelectOptions().some((option) => option.value === key) ? key : undefined;
}

/** Catalog name followed by the stored code. Codes outside the catalog stay unchanged. */
export function languageDisplayLabel(locale: string) {
  const code = listedLanguageCode(locale);
  if (!code) return locale;
  const name = languageSelectOptions().find((option) => option.value === code)?.label;
  return name ? `${name} - /${code}` : locale;
}

export function languageOptionsForCodes(codes: readonly string[]): FormFieldOption[] {
  return optionsForValues(
    languageSelectOptions(),
    codes.map((code) => code.trim().replace(/_/g, '-')),
  );
}

export function searchLanguageOptions(query: string, limit = Number.POSITIVE_INFINITY): FormFieldOption[] {
  const options = languageSelectOptions();
  if (!query.trim()) return options;
  return searchFormOptions(options, query, limit);
}
