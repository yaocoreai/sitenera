import { analyticsConsentAllows, analyticsConsentCookieName } from "../analytics-consent.ts";
import { readBrowserCookie } from "../consent-cookie.ts";
import { cmsConsentClient, consentModeState, consentResolvedEvent } from "../consent-mode.ts";
import { consentChoice, consentChoiceCookieName, grantedConsent, visitorConsentCookie } from "../refs.ts";
import { consentVisitForMode, isConsentVisitMode, visitConsentPath } from "../../http/visit-consent.ts";

async function resolveVisit(version: number) {
  try {
    const address = Number.isSafeInteger(version) && version >= 0 ? `${visitConsentPath}?version=${version}` : visitConsentPath;
    const response = await fetch(address, {
      credentials: "same-origin",
      signal: AbortSignal.timeout(3000),
    });
    if (response.ok) {
      const result: unknown = await response.json();
      if (result && typeof result === "object" && "mode" in result && isConsentVisitMode(result.mode)) return result.mode;
    }
  } catch {
    return undefined;
  }
}

export async function activateDocumentVisitConsent(root: HTMLElement) {
  const version = Number(root.dataset.consentVersion);
  const cookies = document.cookie;
  const choiceCookie = readBrowserCookie(cookies, consentChoiceCookieName);
  const analyticsCookie = readBrowserCookie(cookies, analyticsConsentCookieName);
  const explicitAnalytics = grantedConsent(choiceCookie, version).has("analytics") && analyticsConsentAllows(analyticsCookie, version, true);
  const mode = explicitAnalytics ? "opt-in" : await resolveVisit(version);
  const cookie = explicitAnalytics ? choiceCookie : readBrowserCookie(document.cookie, consentChoiceCookieName);
  const visit = consentVisitForMode(mode ?? "opt-in", version);
  const settings = { version };
  const choice = consentChoice(cookie, version);
  const effectiveCookie = mode ? visitorConsentCookie(settings, visit, cookie) : undefined;
  const consent = cmsConsentClient(settings, effectiveCookie);
  if (visit.prompt && !choice) {
    const banner = document.querySelector<HTMLDialogElement>(`dialog[data-cms-consent-mode="${visit.mode}"]`);
    if (banner) banner.open = true;
  }
  const detail = mode ? consent : { ...consent, mode: consentModeState(new Set(), true) };
  window.dispatchEvent(new CustomEvent(consentResolvedEvent, { detail }));
  return mode ? { analytics: visit.analytics, consent } : undefined;
}
