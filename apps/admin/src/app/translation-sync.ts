import { getLocale, subscribeLocale } from "@admin/common/i18n";
import { syncStoredLocale } from "@admin/common/i18n/locale";
import { refreshTranslationSync, syncTranslations } from "@admin/common/i18n/sync";
import { useAuthStore } from "@admin/common/auth/auth-store";

export function startTranslationSync() {
  let previousLocale: ReturnType<typeof getLocale> | undefined;
  let previousSessionId: string | undefined;
  const update = () => {
    const { status, session } = useAuthStore.getState();
    const authenticated = status === "authenticated";
    const locale = authenticated ? getLocale() : undefined;
    const sessionId = authenticated ? session?.id : undefined;
    if (locale === previousLocale && sessionId === previousSessionId) return;
    previousLocale = locale;
    previousSessionId = sessionId;
    syncTranslations(locale);
  };
  subscribeLocale(update);
  useAuthStore.subscribe(update);
  document.addEventListener("visibilitychange", refreshTranslationSync);
  const restart = () => syncTranslations(previousLocale);
  window.addEventListener("online", restart);
  window.addEventListener("offline", restart);
  window.addEventListener("focus", refreshTranslationSync);
  window.addEventListener("storage", syncStoredLocale);
  update();
}
