export const cmsRedirectStatusCodes = [301, 302] as const;
export type CmsRedirectStatusCode = (typeof cmsRedirectStatusCodes)[number];

export const cmsRedirectStatusCodeNames = ["301", "302"] as const;
export type CmsRedirectStatusCodeName = (typeof cmsRedirectStatusCodeNames)[number];

type RedirectStatusNamesMatch = `${CmsRedirectStatusCode}` extends CmsRedirectStatusCodeName
  ? CmsRedirectStatusCodeName extends `${CmsRedirectStatusCode}` ? true : never
  : never;
const redirectStatusNamesMatch: RedirectStatusNamesMatch = true;
void redirectStatusNamesMatch;

export function isCmsRedirectStatusCode(value: unknown): value is CmsRedirectStatusCode {
  return typeof value === "number" && (cmsRedirectStatusCodes as readonly number[]).includes(value);
}

export function cmsRedirectStatusCodeName(value: unknown): CmsRedirectStatusCodeName {
  return isCmsRedirectStatusCode(value) ? `${value}` : "302";
}

export function cmsRedirectStatusCodeValue(value: unknown): CmsRedirectStatusCode {
  if (isCmsRedirectStatusCode(value)) return value;
  if (typeof value === "string" && (cmsRedirectStatusCodeNames as readonly string[]).includes(value)) {
    return Number(value) as CmsRedirectStatusCode;
  }
  return 302;
}
