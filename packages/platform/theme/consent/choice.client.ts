import { analyticsConsentCookie, analyticsConsentCookieName } from "../analytics-consent.ts";
import { consentChoiceCookieName, consentChoiceValue } from "../refs.ts";

const fallbackMaxAge = 180 * 86400;

/** Closed or empty preferences stay all or necessary. A non-empty pick list becomes a custom grant. */
export function consentButtonDecision(action: string | undefined, version: number, picked: readonly string[]) {
  const custom = action !== "necessary" && picked.length > 0;
  const choice = custom ? consentChoiceValue(version, picked) : `${action === "necessary" ? "necessary" : "all"}.${version}`;
  const analytics = custom ? picked.includes("analytics") : action !== "necessary";
  return { choice, analytics };
}

/** Writes the consent cookies, then reloads so the next document uses that cache variant. */
export function bindConsentChoices() {
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-consent]")) {
    button.addEventListener("click", () => {
      const version = Number(button.dataset.version);
      const days = Number(button.dataset.maxAge);
      const maxAge = Number.isInteger(days) && days > 0 ? days * 86400 : fallbackMaxAge;
      const bar = button.closest<HTMLElement>("[data-consent-bar]");
      const preferences = bar?.querySelector<HTMLElement>("[data-consent-preferences]");
      const picked = preferences && !preferences.hidden
        ? [...preferences.querySelectorAll<HTMLInputElement>("input[name]")].filter((input) => input.checked).map((input) => input.name)
        : [];
      const decision = consentButtonDecision(button.dataset.consent, version, picked);
      document.cookie = `${consentChoiceCookieName}=${decision.choice}; Path=/; Max-Age=${maxAge}; SameSite=Lax`;
      document.cookie = `${analyticsConsentCookieName}=${analyticsConsentCookie(version, decision.analytics)}; Path=/; Max-Age=${maxAge}; SameSite=Lax`;
      bar?.remove();
      location.reload();
    });
  }
}
