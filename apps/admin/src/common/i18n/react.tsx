import { useCallback, useSyncExternalStore, type ReactNode } from "react";

import { getLocale, subscribeLocale, type Locale } from "./locale";
import { getTranslationVersion, subscribeTranslations } from "./store";
import { t } from "./text";
import type { MessageValues } from "./values";

function getServerLocale(): Locale {
  return "en";
}

export function useTranslationVersion() {
  return useSyncExternalStore(subscribeTranslations, getTranslationVersion, getTranslationVersion);
}

export function useLocale() {
  return useSyncExternalStore(subscribeLocale, getLocale, getServerLocale);
}

export function useT() {
  const locale = useLocale();
  const version = useTranslationVersion();
  return useCallback((id: string, values?: MessageValues, scene?: string) => t(id, values, scene), [locale, version]);
}

export function T({ children }: Readonly<{ children?: ReactNode }>) {
  return children;
}

export function MessageText({ source, scene, values }: Readonly<{ source: string; scene: string; values?: MessageValues }>) {
  return useT()(source, values, scene);
}
