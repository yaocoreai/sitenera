export type AnalyticsAcquisitionInput = Readonly<{
  search: string;
  referrer: string;
  clickId: boolean;
}>;

export type AnalyticsAcquisition = Readonly<{
  source: string;
  medium: string;
  campaign: string;
  referrerHost: string;
}>;

export function readAnalyticsAcquisition(input: AnalyticsAcquisitionInput): AnalyticsAcquisition {
  const params = new URLSearchParams(input.search.startsWith("?") ? input.search.slice(1) : input.search);
  const referrerHost = referrerHostname(input.referrer);
  const provider = paidClickProvider(input.search);
  return {
    source: clip(params.get("utm_source") ?? "", 255) || provider,
    medium: clip(params.get("utm_medium") ?? ""),
    campaign: clip(params.get("utm_campaign") ?? ""),
    referrerHost: input.clickId || provider ? "" : referrerHost,
  };
}

export function paidClickProvider(search: string) {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  if (["gclid", "gbraid", "wbraid"].some((key) => params.get(key))) return "google";
  if (params.get("fbclid")) return "meta";
  if (params.get("msclkid")) return "microsoft";
  return "";
}

export function hasPaidClickId(search: string) {
  return paidClickProvider(search) !== "";
}

function referrerHostname(referrer: string) {
  if (!referrer) return "";
  try {
    return new URL(referrer).hostname.toLowerCase().replace(/\.$/, "").slice(0, 255);
  } catch {
    return "";
  }
}

function clip(value: string, max = 100) {
  return value.trim().slice(0, max);
}
