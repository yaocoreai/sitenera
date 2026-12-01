export const siteLocaleRoutings = ["path", "host"] as const;

export type SiteLocaleRouting = (typeof siteLocaleRoutings)[number];

export function siteLocaleRouting(value: unknown): SiteLocaleRouting | undefined {
  return typeof value === "string" && (siteLocaleRoutings as readonly string[]).includes(value) ? value as SiteLocaleRouting : undefined;
}
