import type { SearchMetric } from "./search-console.ts";

type BingRow = {
  Query: string; Date: string; Clicks: number; Impressions: number; AvgImpressionPosition: number;
};

function reportDate(value: string) {
  const match = /^\/Date\((-?\d+)(?:([+-])(\d{2})(\d{2}))?\)\/$/.exec(value);
  if (!match) throw new Error("Invalid Bing reporting date.");
  const minutes = match[2] ? (Number(match[3]) * 60 + Number(match[4])) * (match[2] === "-" ? -1 : 1) : 0;
  return new Date(Number(match[1]) + minutes * 60000).toISOString().slice(0, 10);
}

export async function bingMetrics(site: string, key: string, signal?: AbortSignal) {
  const url = new URL("https://ssl.bing.com/webmaster/api.svc/json/GetQueryStats");
  url.search = new URLSearchParams({ siteUrl: site, apikey: key }).toString();
  const response = await fetch(url, { signal, redirect: "error", headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("Bing Webmaster query failed (HTTP " + response.status + ").");
  const data = await response.json() as { d?: BingRow[] };
  if (!Array.isArray(data.d)) throw new Error("Invalid Bing Webmaster response.");
  const metrics: SearchMetric[] = [];
  const dates = new Set<string>();
  for (const row of data.d) {
    const day = reportDate(row.Date);
    dates.add(day);
    if (!row.Query || row.Query.length > 100) continue;
    if (![row.Clicks, row.Impressions, row.AvgImpressionPosition].every(n => Number.isFinite(n) && n >= 0))
      throw new Error("Invalid Bing query statistics.");
    metrics.push({ day, keyword: row.Query, clicks: row.Clicks, impressions: row.Impressions, position: row.AvgImpressionPosition });
  }
  return { dates, metrics };
}
