const campaignParameters = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id", "gclid", "gbraid", "wbraid", "fbclid",
]);

export function isCampaignOnlySearch(parameters: URLSearchParams) {
  for (const name of parameters.keys()) {
    if (!campaignParameters.has(name)) return false;
  }
  return parameters.size > 0;
}
