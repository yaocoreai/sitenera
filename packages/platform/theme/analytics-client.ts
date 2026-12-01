import { analyticsConsentCookie, analyticsConsentCookieName } from "./analytics-consent.ts";
import { clearAnalyticsSession } from "./analytics/session.ts";
import { readBrowserCookie } from "./consent-cookie.ts";
import { consentChoice, consentChoiceCookieName, grantedConsent } from "./refs.ts";

export { analyticsConsentCookie, analyticsConsentCookieName };

const endpoint = "/_/public/analytics/collect";

let loading: Promise<void> | undefined;
let stop: (() => void) | undefined;

export function visitorAnalyticsAllowed(input: Readonly<{
  preview: boolean;
  enabled: boolean;
  consent: string;
  choice: "all" | "necessary" | undefined;
}>) {
  if (input.preview || !input.enabled || input.choice === "necessary") return false;
  if (input.consent === "exempt") return true;
  return input.choice === "all";
}

/** Custom grants count as all only when analytics itself was granted. The collector gate is binary. */
export function visitorAnalyticsChoice(cookie: string | undefined, version: number): "all" | "necessary" | undefined {
  const choice = consentChoice(cookie, version);
  if (choice === "custom") return grantedConsent(cookie, version).has("analytics") ? "all" : "necessary";
  return choice;
}

export function mountDocumentVisitorAnalytics(root: HTMLElement, consent = root.dataset.analyticsConsent ?? "required") {
  const version = Number(root.dataset.consentVersion);
  const safeVersion = Number.isInteger(version) ? version : 0;
  const cookie = readBrowserCookie(document.cookie, consentChoiceCookieName);
  mountVisitorAnalytics(visitorAnalyticsAllowed({
    preview: false,
    enabled: root.dataset.analyticsEnabled === "1",
    consent,
    choice: visitorAnalyticsChoice(cookie, safeVersion),
  }));
}

export function mountVisitorAnalytics(allowed: boolean) {
  if (!allowed) {
    loading = undefined;
    stop?.();
    stop = undefined;
    clearAnalyticsSession();
    return;
  }
  if (stop || loading) return loading;
  const startedAt = Date.now();
  const pending = import("./analytics/browser.ts").then(({ startAnalytics }) => {
    if (loading === pending) stop = startAnalytics({ endpoint, allowed: true, startedAt });
  }).catch(() => undefined).finally(() => {
    if (loading === pending) loading = undefined;
  });
  loading = pending;
  return pending;
}
