import { createDisplayCodeCatalog } from '@admin/common/utils/code-catalog';
import { currencies } from '@admin/enums/currencies';

const catalog = createDisplayCodeCatalog({
  entries: currencies,
  type: 'currency',
  suggested: ['usd', 'cny', 'eur', 'gbp', 'jpy', 'hkd', 'twd', 'sgd', 'aud', 'cad', 'krw', 'inr'],
});

export const currencySelectOptions = catalog.selectOptions;
export const currencyOptionsForCodes = catalog.optionsForCodes;
export const searchCurrencyOptions = catalog.search;
