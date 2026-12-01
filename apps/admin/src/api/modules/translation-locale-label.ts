import type { TranslationLocaleStatus } from "./translation.ts";
import { msg } from "@admin/common/i18n";

export function translationLocaleLabel(status: TranslationLocaleStatus) {
  if (status === "translated") return msg("Translated");
  if (status === "expired") return msg("Expired");
  return msg("Untranslated");
}
