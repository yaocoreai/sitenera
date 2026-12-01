import { createDisplayCodeCatalog } from '@admin/common/utils/code-catalog';
import { countries } from '@admin/enums/countries';

const catalog = createDisplayCodeCatalog({
  entries: countries,
  type: 'region',
  suggested: ['us', 'cn', 'gb', 'jp', 'de', 'fr', 'au', 'ca', 'sg', 'hk', 'tw', 'kr'],
});

export const countrySelectOptions = catalog.selectOptions;
export const countryOptionsForCodes = catalog.optionsForCodes;
export const searchCountryOptions = catalog.search;

const alpha3Codes = new Map(countries.map(([alpha2, , alpha3]) => [alpha2, alpha3]));
export function countryAlpha3Options() {
  return countrySelectOptions().flatMap(option => {
    const value = alpha3Codes.get(option.value);
    return value ? [{ ...option, label: option.label.replace(/\([A-Z]{2}\)$/, `(${value})`), value }] : [];
  });
}
