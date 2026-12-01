import { isR2Bucket } from "@platform/storage/r2-contracts.ts";

export const countryHistoryKey = "site-traffic/country-pageviews.json";

export type CountryHistory = Readonly<{
  liveFrom: number;
  views: readonly (readonly [timestamp: number, country: string, count: number])[];
}>;

export async function readCountryHistory(binding: unknown): Promise<CountryHistory | undefined> {
  if (!isR2Bucket(binding)) return;
  const object = await binding.get(countryHistoryKey);
  if (!object?.body) return;
  return await new Response(object.body).json() as CountryHistory;
}

export function archivedCountries(history: CountryHistory, from: number, to: number) {
  const counts = new Map<string, number>();
  for (const [timestamp, country, count] of history.views) {
    if (timestamp < from || timestamp >= to || timestamp >= history.liveFrom) continue;
    const key = country || "unknown";
    counts.set(key, (counts.get(key) ?? 0) + count);
  }
  return [...counts].map(([key, pageviews]) => ({ key, pageviews }));
}
