import { getLocale } from "./locale";

export { localeNames } from "./locale-config";

export function intlLocale() {
  const locale = getLocale();
  if (locale === "en") return "en-US";
  if (locale === "zh") return "zh-CN";
  if (locale === "ja") return "ja-JP";
  if (locale === "ko") return "ko-KR";
  return locale;
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions) {
  return new Intl.NumberFormat(intlLocale(), options).format(value);
}
