export const visitConsentPath = "/_/public/visit-consent";
export const consentVisitModes = ["opt-in", "opt-out", "open"] as const;
export type ConsentVisitMode = typeof consentVisitModes[number];

export function isConsentVisitMode(value: unknown): value is ConsentVisitMode {
  return typeof value === "string" && (consentVisitModes as readonly string[]).includes(value);
}

export type ConsentVisit = Readonly<{
  mode: ConsentVisitMode;
  analytics: "exempt" | "required";
  prompt: boolean;
  unselected?: readonly string[];
}>;

export function consentVisitForMode(mode: ConsentVisitMode, version: number): ConsentVisit {
  const book = Number.isInteger(version) && version > 0;
  return {
    mode,
    analytics: mode === "open" || (mode === "opt-out" && book) ? "exempt" : "required",
    prompt: mode !== "open",
    ...(mode !== "opt-in" && book ? { unselected: ["analytics"] } : {}),
  };
}
