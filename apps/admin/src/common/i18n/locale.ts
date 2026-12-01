import { locales, localeStorageKey, type Locale } from "./locale-config";

export { locales, type Locale } from "./locale-config";

const listeners = new Set<() => void>();
let current: Locale | undefined;

export function isLocale(value: unknown): value is Locale {
  return locales.some((locale) => locale === value);
}

function readLocale(): Locale {
  try {
    const stored = localStorage.getItem(localeStorageKey);
    if (isLocale(stored)) return stored;
  } catch {
  }
  return "en";
}

export function getLocale() {
  return current ?? "en";
}

export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function applyAdminLocale(locale: Locale) {
  document.documentElement.lang = locale;
}

function publishLocale(locale: Locale) {
  if (current === locale) return;
  current = locale;
  applyAdminLocale(locale);
  for (const listener of listeners) listener();
}

export function setLocale(locale: Locale) {
  if (current === locale) return;
  try {
    localStorage.setItem(localeStorageKey, locale);
  } catch {
  }
  publishLocale(locale);
}

export function syncStoredLocale(event: StorageEvent) {
  if (event.key !== localeStorageKey) return;
  let stored: string | null;
  try {
    if (event.storageArea !== localStorage) return;
    stored = localStorage.getItem(localeStorageKey);
  } catch {
    return;
  }
  if (isLocale(stored)) publishLocale(stored);
}

export function applyStoredLocale() {
  current = readLocale();
  applyAdminLocale(current);
}
