import { mergeFormOptions, searchFormOptions } from '@admin/common/form/option-search';
import type { FormFieldOption } from '@admin/common/form/types';
import { getLocale } from '@admin/common/i18n';
import { countrySelectOptions } from '@admin/common/utils/countries';
import { regionsByCountry } from '@admin/enums/regions';

type RegionOption = FormFieldOption & Readonly<{ country: string }>;

const regionCache = new Map<string, { rows: RegionOption[]; byCode: Map<string, RegionOption> }>();

function regionDisplayName(name: string) {
  return name.replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰]+$/u, '');
}

function allRegions() {
  const locale = getLocale();
  const cached = regionCache.get(locale);
  if (cached) return cached;
  const names = new Map(countrySelectOptions().map((option) => [option.value, option.label]));
  const rows = Object.entries(regionsByCountry).flatMap(([country, items]) => {
    const place = names.get(country);
    return items.map(([code, name]) => {
      const value = `${country}-${code}`;
      return {
        country,
        value,
        label: `${regionDisplayName(name)} (${country.toUpperCase()}-${code.toUpperCase()})`,
        ...(place ? { description: place } : {}),
      };
    });
  });
  const byCode = new Map(rows.map((option) => [option.value, option]));
  const result = { rows, byCode };
  regionCache.set(locale, result);
  return result;
}

export function regionOptionsForCodes(codes: readonly string[]): FormFieldOption[] {
  const { byCode } = allRegions();
  const seen = new Set<string>();
  return codes.flatMap((code) => {
    const value = code.trim().toLowerCase();
    if (!value || seen.has(value)) return [];
    seen.add(value);
    return [byCode.get(value) ?? { label: value, value }];
  });
}

const suggestedRegionCodes = [
  'us-ca',
  'us-ny',
  'us-tx',
  'us-wa',
  'cn-bj',
  'cn-sh',
  'cn-gd',
  'gb-eng',
  'jp-13',
  'de-be',
  'fr-idf',
  'au-nsw',
] as const;

function countryFilter(countries?: readonly string[]) {
  if (!countries?.length) return undefined;
  const allowed = new Set(countries.map((code) => code.trim().toLowerCase()).filter(Boolean));
  return allowed.size > 0 ? allowed : undefined;
}

export function searchRegionOptions(
  query: string,
  limit = 40,
  countries?: readonly string[],
): FormFieldOption[] {
  const allowed = countryFilter(countries);
  const pool = allowed
    ? allRegions().rows.filter((row) => allowed.has(row.country))
    : allRegions().rows;
  if (!query.trim()) {
    if (!allowed) return regionOptionsForCodes(suggestedRegionCodes).slice(0, limit);
    const suggested = suggestedRegionCodes.filter((code) => allowed.has(code.split('-')[0] ?? ''));
    return mergeFormOptions(regionOptionsForCodes(suggested), pool).slice(0, limit);
  }
  return searchFormOptions(pool, query, limit);
}
