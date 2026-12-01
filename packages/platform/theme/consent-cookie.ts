export const consentChoiceCookieName = "cms-consent";
export const consentPurposes = ["analytics", "marketing", "preferences", "saleOfData"] as const;
export type ConsentPurpose = (typeof consentPurposes)[number];

export function readBrowserCookie(cookies: string, name: string) {
  const prefix = name + "=";
  const value = cookies.split(/;\s*/).find(item => item.startsWith(prefix))?.slice(prefix.length);
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export function parseConsentCookie<const T extends string>(value: string | undefined, supportedPurposes: readonly T[]) {
  const match = /^(?:(all|necessary)\.(\d+)|custom\.(\d+)\.([A-Za-z+]+))$/.exec(value ?? "");
  if (!match) return undefined;
  const digits = match[2] ?? match[3] ?? "";
  const version = Number(digits);
  if (digits.length > 16 || !Number.isSafeInteger(version) || version < 1) return undefined;
  if (match[1]) return { choice: match[1] as "all" | "necessary", version, purposes: [] as T[] };
  const parts = (match[4] ?? "").split("+");
  const purposes = supportedPurposes.filter(purpose => parts.includes(purpose));
  if (purposes.length !== parts.length) return undefined;
  return { choice: "custom" as const, version, purposes };
}
