import { consentBookActive, consentChoice, grantedConsent, injectionConsentVersion } from "./refs.ts";

export const consentResolvedEvent = "sitenera:consent-resolved";

export type ConsentModeSignal = "granted" | "denied";

/** Google Consent Mode v2 storage signals derived from the CMS consent book. */
export type ConsentModeState = Readonly<{
  analytics_storage: ConsentModeSignal;
  ad_storage: ConsentModeSignal;
  ad_user_data: ConsentModeSignal;
  ad_personalization: ConsentModeSignal;
  functionality_storage: ConsentModeSignal;
  personalization_storage: ConsentModeSignal;
  security_storage: "granted";
}>;

export type CmsConsentClient = Readonly<{
  active: boolean;
  choice: "" | "all" | "necessary" | "custom";
  granted: readonly string[];
  mode: ConsentModeState;
}>;

export function consentModeState(granted: ReadonlySet<string>, active: boolean): ConsentModeState {
  const signal = (allowed: boolean): ConsentModeSignal => (!active || allowed ? "granted" : "denied");
  const marketing = granted.has("marketing");
  return {
    analytics_storage: signal(granted.has("analytics")),
    ad_storage: signal(marketing),
    ad_user_data: signal(marketing || granted.has("saleOfData")),
    ad_personalization: signal(marketing),
    functionality_storage: signal(granted.has("preferences")),
    personalization_storage: signal(granted.has("preferences")),
    security_storage: "granted",
  };
}

/** Snapshot baked into the kernel. Inactive books grant every signal and do not vary by cookie. */
export function cmsConsentClient(consentRecord: unknown, cookie: string | undefined): CmsConsentClient {
  const active = consentBookActive(consentRecord);
  const version = injectionConsentVersion(consentRecord);
  const choice = consentChoice(cookie, version) ?? "";
  const granted = [...grantedConsent(cookie, version)];
  return {
    active,
    choice,
    granted,
    mode: consentModeState(new Set(granted), active),
  };
}
