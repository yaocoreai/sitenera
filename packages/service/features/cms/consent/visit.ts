import { consentVisitForMode, type ConsentVisit, type ConsentVisitMode } from "@platform/http/visit-consent.ts";

export type { ConsentVisit, ConsentVisitMode } from "@platform/http/visit-consent.ts";

export type ConsentPlace = Readonly<{
  country?: string;
  region?: string;
  eu?: boolean;
}>;

const priorConsentCountries = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO",
  "GB",
  "AX", "GF", "GP", "MF", "MQ", "RE", "YT",
  "CN", "KR",
]);

const objectionCountries = new Set(["CH"]);

const canadaOpenRegions = new Set(["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "SK", "YT"]);

export function consentVisitMode(country: string | undefined, euCountry?: boolean, region?: string): ConsentVisitMode {
  if (euCountry === true) return "opt-in";
  const code = country?.trim().toUpperCase() ?? "";
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return "opt-in";
  if (code === "CA") return canadaConsentMode(region);
  if (priorConsentCountries.has(code)) return "opt-in";
  if (objectionCountries.has(code)) return "opt-out";
  return "open";
}

export function consentVisit(place: ConsentPlace | undefined, version: number): ConsentVisit {
  return consentVisitForMode(consentVisitMode(place?.country, place?.eu, place?.region), version);
}

function canadaConsentMode(region: string | undefined): ConsentVisitMode {
  const code = region?.trim().toUpperCase() ?? "";
  const bare = code.startsWith("CA-") ? code.slice(3) : code;
  return canadaOpenRegions.has(bare) ? "open" : "opt-in";
}
