export const TRANSLATION_STATISTICS_MENU_NODE_KEY = "internal-translation-statistics";
export const TRANSLATION_SOURCES_MENU_NODE_KEY = "internal-translation-sources";
export const TRANSLATION_RESULTS_MENU_NODE_KEY = "internal-translation-results";

export const translationKeyPrefixPattern = /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*\.?$/;

export type { TranslationRecord, TranslationValue } from "@admin/api/modules/translation";

export function formatTranslationValue(value: unknown) {
  const text = JSON.stringify(value, null, 2);
  return typeof text === "string" ? text : "";
}
