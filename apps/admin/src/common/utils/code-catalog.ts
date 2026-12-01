import { optionsForValues, searchFormOptions } from '@admin/common/form/option-search';
import type { FormFieldOption } from '@admin/common/form/types';
import { getLocale } from '@admin/common/i18n';

type CodeEntry = readonly [string, string, ...string[]];
type DisplayNameType = 'region' | 'currency';

function localizedCodeName(type: DisplayNameType, code: string, english: string, locale: string) {
  try {
    return new Intl.DisplayNames([locale], { type }).of(code.toUpperCase()) ?? english;
  } catch {
    return english;
  }
}

/** Locale-cached options for a `[code, english name]` catalog. */
export function createDisplayCodeCatalog(input: {
  entries: readonly CodeEntry[];
  type: DisplayNameType;
  suggested: readonly string[];
}) {
  const cache = new Map<string, FormFieldOption[]>();

  function selectOptions(): FormFieldOption[] {
    const locale = getLocale();
    const cached = cache.get(locale);
    if (cached) return cached;
    const options = input.entries.map(([code, name]) => ({
      label: `${localizedCodeName(input.type, code, name, locale)} (${code.toUpperCase()})`,
      value: code,
    }));
    cache.set(locale, options);
    return options;
  }

  function optionsForCodes(codes: readonly string[]): FormFieldOption[] {
    return optionsForValues(selectOptions(), codes);
  }

  function search(query: string, limit = 40): FormFieldOption[] {
    if (!query.trim()) return optionsForCodes(input.suggested).slice(0, limit);
    return searchFormOptions(selectOptions(), query, limit);
  }

  return { selectOptions, optionsForCodes, search };
}
