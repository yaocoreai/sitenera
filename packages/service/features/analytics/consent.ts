import type { CmsAnalyticsConsentRequirement } from "@service/features/cms/contract/analytics-consent.ts";

export const analyticsConsentCookieName = "wu_consent";

export function analyticsConsentRecord(version: number, analytics: boolean) {
  return { v: version, analytics };
}

export function analyticsConsentCookie(version: number, analytics: boolean) {
  return encodeURIComponent(JSON.stringify(analyticsConsentRecord(version, analytics)));
}

export function analyticsConsentAllows(cookie: string | undefined, version: number, enabled: boolean) {
  if (!enabled || !cookie) return false;
  try {
    const parsed = JSON.parse(cookie) as { v?: number; analytics?: boolean };
    return parsed.v === version && parsed.analytics === true;
  } catch {
    return false;
  }
}

export function analyticsConsentRefused(cookie: string | undefined, version: number) {
  if (!cookie || !Number.isInteger(version) || version < 1) return false;
  try {
    const parsed = JSON.parse(cookie) as { v?: number; analytics?: boolean };
    return parsed.v === version && parsed.analytics !== true;
  } catch {
    return false;
  }
}

export function analyticsConsentGranted(requirement: CmsAnalyticsConsentRequirement, version: number, cookie: string | undefined) {
  if (requirement === "required") return version > 0 && analyticsConsentAllows(cookie, version, true);
  return !analyticsConsentRefused(cookie, version);
}
