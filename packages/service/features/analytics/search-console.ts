import type { KeywordPlan } from "./serp/keyword-plans.ts";
const tokenUrl = "https://oauth2.googleapis.com/token";
const scope = "https://www.googleapis.com/auth/webmasters.readonly";

export type GoogleAccount = { client_email: string; private_key: string };
export type SearchSettings = {
  property: string;
  country: string;
  device: string;
  keywords: string[];
  plans?: KeywordPlan[];
  encryptedAccount: string;
  scopeId: string;
};
export type SearchMetric = { day: string; keyword: string; clicks: number; impressions: number; position: number };

export function parseAccount(json: string): GoogleAccount {
  try {
    const data = JSON.parse(json);
    if (data.type === "service_account" && typeof data.client_email === "string" && data.client_email.includes("@")
      && typeof data.private_key === "string" && data.private_key.startsWith("-----BEGIN PRIVATE KEY-----")) {
      return { client_email: data.client_email, private_key: data.private_key };
    }
  } catch {   }
  throw new Error("Invalid Google service account JSON.");
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export async function googleToken(account: GoogleAccount, signal?: AbortSignal) {
  const encoder = new TextEncoder();
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => base64url(encoder.encode(JSON.stringify(value)));
  const claims = encode({ iss: account.client_email, scope, aud: tokenUrl, iat: now, exp: now + 3600 });
  const unsigned = encode({ alg: "RS256", typ: "JWT" }) + "." + claims;
  const der = atob(account.private_key.replace(/-----[^-]+-----|\s/g, ""));
  const key = await crypto.subtle.importKey("pkcs8", Uint8Array.from(der, ch => ch.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  const response = await fetch(tokenUrl, { method: "POST", signal,
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: unsigned + "." + base64url(new Uint8Array(signature)) }) });
  if (!response.ok) throw new Error("Google credential exchange failed (HTTP " + response.status + ").");
  const data = await response.json() as { access_token?: string };
  if (!data.access_token) throw new Error("Google did not return an access token.");
  return data.access_token;
}

type QueryRow = { keys: string[]; clicks: number; impressions: number; position: number };

async function queryRows(settings: SearchSettings, token: string, startDate: string, endDate: string,
  dimensions: string[], filters: { dimension: string; operator: string; expression: string }[],
  rowLimit: number, signal?: AbortSignal, startRow = 0) {
  for (const dimension of ["country", "device"] as const) {
    if (settings[dimension]) filters.push({ dimension, operator: "equals", expression: settings[dimension] });
  }
  const url = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(settings.property) + "/searchAnalytics/query";
  const response = await fetch(url, { method: "POST", signal, headers: {
    authorization: "Bearer " + token, "content-type": "application/json",
  }, body: JSON.stringify({ startDate, endDate, dimensions, dimensionFilterGroups: filters.length ? [{ filters }] : [],
    aggregationType: dimensions.includes("page") ? "auto" : "byProperty", type: "web", dataState: "final", rowLimit, startRow }) });
  if (!response.ok) throw new Error("Google Search Console query failed (HTTP " + response.status + ").");
  const data = await response.json() as { rows?: QueryRow[]; error?: unknown };
  if (!data || typeof data !== "object" || Array.isArray(data) || data.error ||
      (data.rows !== undefined && !Array.isArray(data.rows))) throw new Error("Google returned invalid search statistics.");
  const rows = data.rows ?? [];
  for (const row of rows) {
    if (!Array.isArray(row?.keys) || row.keys.length !== dimensions.length ||
        !row.keys.every(key => typeof key === "string" && key.length > 0)) throw new Error("Google returned invalid search statistics.");
  }
  return rows;
}

export async function latestFinalSearchDay(settings: SearchSettings, token: string, from: string, to: string, signal?: AbortSignal) {
  const rows = await queryRows({ ...settings, country: "", device: "" }, token, from, to, ["date"], [], 31, signal);
  let latest: string | null = null;
  for (const { keys: [day] } of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day > to) {
      throw new Error("Google returned invalid search statistics.");
    }
    if (latest === null || day > latest) latest = day;
  }
  return latest;
}

export async function discoverKeywords(settings: SearchSettings, token: string, start: string, end: string, signal?: AbortSignal) {
  const rows = await queryRows(settings, token, start, end, ["query"], [], 100, signal);
  return rows.map(row => row.keys[0]).filter((term): term is string => Boolean(term && term.length <= 100));
}

export async function queryKeywords(settings: SearchSettings, keywords: string[], token: string, startDate: string, endDate: string, signal?: AbortSignal) {
  const escaped = keywords.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const filters = [{ dimension: "query", operator: "includingRegex", expression: "^(" + escaped.join("|") + ")$" }];
  const rows = await queryRows(settings, token, startDate, endDate, ["date", "query"], filters, 25000, signal);
  const metrics: SearchMetric[] = [];
  for (const row of rows) {
    const [day, keyword] = row.keys;
    if (day < startDate || day > endDate || !keywords.includes(keyword)) continue;
    if (![row.clicks, row.impressions, row.position].every(value => Number.isFinite(value) && value >= 0))
      throw new Error("Google returned invalid search statistics.");
    metrics.push({ day, keyword, clicks: row.clicks, impressions: row.impressions, position: row.position });
  }
  return metrics;
}

export async function queryLandingPages(settings: SearchSettings, token: string, keyword: string,
  from: string, to: string, page: number, signal?: AbortSignal) {
  const pageSize = 20;
  const rows = await queryRows(settings, token, from, to, ["page"],
    [{ dimension: "query", operator: "equals", expression: keyword }], pageSize + 1, signal, (page - 1) * pageSize);
  const items = rows.slice(0, pageSize).map(({ keys, clicks, impressions, position }) => {
    const url = keys[0];
    if (!url || !URL.canParse(url) || !["https:", "http:"].includes(new URL(url).protocol) ||
        ![clicks, impressions, position].every(value => Number.isFinite(value) && value >= 0)) {
      throw new Error("Google returned invalid search statistics.");
    }
    return { url, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position };
  });
  return { items, hasMore: rows.length > pageSize };
}
