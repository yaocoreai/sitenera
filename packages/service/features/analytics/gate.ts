import { consentVisit, type ConsentPlace } from "../cms/service.ts";
import { analyticsConsentGranted } from "./consent.ts";

export function analyticsCollectAllowed(place: ConsentPlace, enabled: boolean, version: number, cookie: string | undefined) {
  const bookVersion = enabled && Number.isInteger(version) && version > 0 ? version : 0;
  return analyticsConsentGranted(consentVisit(place, bookVersion).analytics, bookVersion, cookie);
}
