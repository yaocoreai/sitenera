export const localeNames = {
  en: "English",
  zh: "Chinese",
  ja: "Japanese",
  ko: "Korean",
  es: "Spanish",
  fr: "French",
  de: "German",
  pt: "Portuguese",
  it: "Italian",
  ru: "Russian",
  nl: "Dutch",
  pl: "Polish",
  tr: "Turkish",
  hi: "Hindi",
  id: "Indonesian",
  vi: "Vietnamese",
  th: "Thai",
} as const;

export type Locale = keyof typeof localeNames;

export const locales: readonly Locale[] = Object.keys(localeNames) as Locale[];
export const localeStorageKey = "sitenera-admin-locale";
