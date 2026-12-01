import { msg, t } from "@admin/common/i18n";

export const providerLabels = { direct: msg("Built-in direct query"), serpapi: "SerpApi", dataforseo: "DataForSEO" } as const;
export const frequencyLabels = { daily: msg("Every day"), every_3_days: msg("Every 3 days"), weekly: msg("Every week"), manual: msg("Manual only") } as const;
export function providerName(provider: string) {
  return t(providerLabels[provider as keyof typeof providerLabels] ?? provider);
}
