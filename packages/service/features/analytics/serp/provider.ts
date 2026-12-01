import { directSearch } from "./direct.ts";
export const engines = ["google", "bing"] as const;
export const providers = ["direct", "serpapi", "dataforseo"] as const;
export type Engine = typeof engines[number];
export type Provider = typeof providers[number];
export type SearchTarget = { engine: Engine; keyword: string; country: string; language: string };
const locations: Record<string, number | undefined> = { US: 2840, GB: 2826, DE: 2276, FR: 2250, JP: 2392, KR: 2410, CA: 2124, AU: 2036 };
export type OrganicResult = { rank: number; url: string; title: string };
type ProviderResponse = { results: OrganicResult[]; checkedAt: string };
type ProviderAdapter = (target: SearchTarget, credential: string, signal?: AbortSignal) => Promise<ProviderResponse>;

function organic(rank: number, url: string, title: string): OrganicResult {
  if (!Number.isInteger(rank) || rank < 1 || !URL.canParse(url) || !["http:", "https:"].includes(new URL(url).protocol))
    throw new Error("Invalid organic result.");
  return { rank, url, title: typeof title === "string" ? title : "" };
}

function topTen(results: OrganicResult[]) {
  return results.filter(result => result.rank <= 10).sort((a, b) => a.rank - b.rank).slice(0, 10);
}

const serpApi: ProviderAdapter = async (target, credential, signal) => {
  const url = new URL("https://serpapi.com/search.json");
  const params = url.searchParams;
  params.set("engine", target.engine);
  params.set("q", target.keyword);
  params.set("api_key", credential);
  params.set("device", "desktop");
  if (target.engine === "bing") params.set("mkt", new Intl.Locale(target.language).language + "-" + target.country);
  else {
    params.set("gl", target.country.toLowerCase());
    params.set("hl", target.language);
  }
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) throw new Error("SERP provider HTTP " + response.status);
  const body = await response.json() as { error?: string; search_metadata?: { status: string }; organic_results?: { position: number; link: string; title: string }[] };
  if (body.error || body.search_metadata?.status !== "Success") throw new Error("SERP provider rejected the query.");
  return { checkedAt: new Date().toISOString(), results: topTen((body.organic_results ?? []).map(r => organic(r.position, r.link, r.title))) };
};

const dataForSeo: ProviderAdapter = async (target, credential, signal) => {
  const code = locations[target.country];
  const location = code ? { location_code: code } : { location_name: new Intl.DisplayNames(["en"], { type: "region" }).of(target.country) };
  const response = await fetch("https://api.dataforseo.com/v3/serp/" + target.engine + "/organic/live/advanced", {
    method: "POST", signal, redirect: "error",
    headers: { authorization: "Basic " + btoa(credential), "content-type": "application/json" },
    body: JSON.stringify([{ keyword: target.keyword, ...location, language_code: new Intl.Locale(target.language).language, device: "desktop", depth: 10 }]),
  });
  if (!response.ok) throw new Error("SERP provider HTTP " + response.status);
  type Item = { type: string; rank_group: number; url: string; title: string };
  const body = await response.json() as { status_code: number; tasks?: { status_code: number; result?: { items: Item[] | null }[] }[] };
  const task = body.tasks?.[0];
  const page = task?.result?.[0];
  if (body.status_code !== 20000 || task?.status_code !== 20000 || !page) throw new Error("SERP provider rejected the query.");
  return { checkedAt: new Date().toISOString(), results: topTen((page.items ?? []).filter(item => item.type === "organic")
    .map(item => organic(item.rank_group, item.url, item.title))) };
};

export const adapters: Record<Provider, ProviderAdapter> = { direct: directSearch, serpapi: serpApi, dataforseo: dataForSeo };

export function matchDomain(results: OrganicResult[], domain: string) {
  return results.filter(result => {
    const host = new URL(result.url).hostname.toLowerCase().replace(/\.$/, "");
    return host === domain || host.endsWith("." + domain);
  }).sort((a, b) => a.rank - b.rank)[0];
}
