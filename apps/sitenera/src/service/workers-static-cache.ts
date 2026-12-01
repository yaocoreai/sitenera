import { documentEdgeCacheStatus, ifNoneMatchMatches, warmDocumentCacheHeader } from "@platform/http/cache-control.ts";
import { availableDocumentEncoding, type DocumentEncoding } from "@platform/http/document-encoding.ts";
import { fragmentHeader } from "@platform/theme/fragment.ts";
import { analyticsConsentCookie, analyticsConsentCookieName } from "@platform/theme/analytics-consent.ts";
import { consentChoiceCookieName, consentPurposes, parseConsentCookie, type ConsentPurpose } from "@platform/theme/consent-cookie.ts";

const sharedHeader = "x-sitenera-static-browser-consent";
const sharedExpiryHeader = "x-sitenera-static-browser-consent-expires";
const loopbackEncodingHeader = "x-sitenera-loopback-encoding";
const loopbackTypeHeader = "x-sitenera-loopback-content-type";
const deliveryHeader = "x-sitenera-document-delivery";
const requestVariants = ["Host", "Cookie", "Authorization", "Origin", "Range", fragmentHeader, warmDocumentCacheHeader, "If-Match", "Accept-Encoding"];

export const workersStaticCacheOriginBinding = "CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN";
export const workersStaticCacheReturningBinding = "CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING";
export const workersStaticCacheConsentBinding = "CLOUDFLARE_STATIC_WORKERS_CACHE_CONSENT";
export type PublishedDocumentProps = Readonly<{ publishedDocument: DocumentEncoding | "br, gzip" }>;

export function workersStaticCacheOrigin(environment: Readonly<Record<string, unknown>>) {
  const configured = environment[workersStaticCacheOriginBinding];
  if (typeof configured !== "string") return;
  const url = URL.parse(configured);
  if (url?.protocol === "https:" && configured === url.origin) return configured;
}

export function frontCacheConsentVersion(cookie: string | null, environment: Readonly<Record<string, unknown>>): number | undefined {
  if (cookie === null) return 0;
  if (environment[workersStaticCacheConsentBinding] !== "true" || cookie.length > 256) return;
  const parts = cookie.split(";");
  if (parts.length > 2) return;
  let choice: ReturnType<typeof parseConsentCookie<ConsentPurpose>>;
  let analytics: { version: number; granted: boolean } | undefined;
  for (const part of parts) {
    const [name, value, ...extra] = part.trim().split("=");
    if (!value || extra.length) return;
    if (name === consentChoiceCookieName && !choice) {
      choice = parseConsentCookie(value, consentPurposes);
      if (!choice) return;
      const canonical = choice.choice === "custom"
        ? `custom.${choice.version}.${choice.purposes.join("+")}` : `${choice.choice}.${choice.version}`;
      if (value !== canonical) return;
    } else if (name === analyticsConsentCookieName && !analytics) {
      try {
        const { v, analytics: granted } = JSON.parse(decodeURIComponent(value)) as { v?: number; analytics?: boolean };
        if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || typeof granted !== "boolean" ||
            value !== analyticsConsentCookie(v, granted)) return;
        analytics = { version: v, granted };
      } catch {
        return;
      }
    } else return;
  }
  if (choice && analytics && (choice.version !== analytics.version ||
      (choice.choice === "all" || choice.purposes.includes("analytics")) !== analytics.granted)) return;
  return choice?.version ?? analytics?.version;
}

export function staticWorkersCacheTag(documentKey: string) {
  return "sitenera-document-" + documentKey.slice(documentKey.lastIndexOf("/") + 1);
}

export function markWorkersStaticCacheResponse(headers: Headers, documentKey: string, varyByAccept: boolean, expiresAt: number) {
  headers.set(sharedHeader, staticWorkersCacheTag(documentKey));
  headers.set(sharedExpiryHeader, String(expiresAt));
  if (varyByAccept) headers.append("vary", "Accept");
}

export function publishedDocumentEncoding(request: Request) {
  if (request.method !== "GET" || request.headers.has("cache-control") ||
      request.headers.has("pragma") || [...request.headers.keys()].some(name => name.startsWith("if-") && name !== "if-none-match")) return;
  const cf = (request as Request & { cf?: { clientAcceptEncoding?: string | null } }).cf;
  const encoding = cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding");
  if (!availableDocumentEncoding(encoding, false)) return;
  const preferred = availableDocumentEncoding(encoding, true, true);
  return preferred === "br" && availableDocumentEncoding(encoding, true) === "gzip" ? "br, gzip" : preferred;
}

export function publishedDocumentEnvelope(response: Response) {
  if (!response.headers.has(sharedHeader) || response.headers.has("set-cookie")) return;
  if (response.status === 304 && !response.body) return response;
  const type = response.headers.get("content-type");
  if (response.status !== 200 || !response.body || !type || !/^text\/html\b/i.test(type)) return;
  const headers = new Headers(response.headers);
  headers.set(loopbackTypeHeader, type);
  headers.set(loopbackEncodingHeader, headers.get("content-encoding") ?? "identity");
  headers.set("content-type", "application/octet-stream");
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(response.body, { headers });
}

export function returnedPublishedDocument(request: Request, response: Response) {
  const condition = request.headers.get("if-none-match");
  const etag = response.headers.get("etag");
  const matches = etag !== null && ifNoneMatchMatches(condition, etag);
  const validated = response.status === 304 && !response.body;
  const type = response.headers.get(loopbackTypeHeader);
  const encoding = response.headers.get(loopbackEncodingHeader);
  if (response.headers.has("set-cookie") || response.headers.has("content-encoding")) return;
  if (validated ? !matches || condition?.trim() === "*" : response.status !== 200 || !response.body ||
      !type || !/^text\/html\b/i.test(type) || (encoding !== "br" && encoding !== "gzip" && encoding !== "identity")) return;
  const headers = new Headers(response.headers);
  headers.delete(loopbackTypeHeader);
  headers.delete(loopbackEncodingHeader);
  headers.delete("cache-tag");
  headers.delete("content-encoding");
  headers.delete("content-length");
  const status = headers.get("cf-cache-status");
  if (status) headers.set("x-sitenera-static-loopback-cache", status);
  headers.set("vary", "Accept-Encoding, Cookie");
  if (matches) {
    void response.body?.cancel().catch(() => undefined);
    headers.delete("content-type");
    headers.set("cache-control", "private, no-cache");
    return new Response(null, { status: 304, headers });
  }
  if (!type || !encoding) return;
  headers.set("content-type", type);
  if (encoding !== "identity") headers.set("content-encoding", encoding);
  const options: ResponseInit & { encodeBody?: "manual" } = { headers };
  if (encoding !== "identity") options.encodeBody = "manual";
  return new Response(response.body, options);
}

export function applyWorkersStaticCachePolicy(request: Request, response: Response, origin: string | undefined, canPurge: boolean,
  loopback?: "fill" | "visitor") {
  if (!origin) return response;
  const headers = new Headers(response.headers);
  const tag = headers.get(sharedHeader);
  const maxAge = Math.floor((Number(headers.get(sharedExpiryHeader)) - Date.now()) / 1000);
  headers.delete(sharedHeader);
  headers.delete(sharedExpiryHeader);
  headers.delete("cdn-cache-control");
  headers.delete("surrogate-control");
  headers.set("cloudflare-cdn-cache-control", "no-store");
  const routedOrigin = new URL(request.url).origin;
  const eligible = canPurge && tag && maxAge > 0 && routedOrigin === origin && (response.status === 200 || response.status === 304) &&
      request.method === "GET" && !headers.has("set-cookie") &&
      !/(?:^|,)\s*no-(?:cache|store)\s*(?:,|$)/i.test(request.headers.get("cache-control") ?? "");
  if (eligible) {
    headers.delete("cloudflare-cdn-cache-control");
    headers.set("cache-control", `max-age=0, s-maxage=${maxAge}, must-revalidate${loopback === "fill" ? ", no-transform" : ""}`);
    headers.set("cache-tag", tag);
    const varyByAccept = !loopback && headers.get("vary")?.split(",").some(value => value.trim().toLowerCase() === "accept");
    headers.set("vary", [...requestVariants, ...(varyByAccept ? ["Accept"] : [])].join(", "));
  } else {
    const browserDirectives = (headers.get("cache-control") ?? "").split(",").map(value => value.trim())
      .filter(value => value && !/^(?:public|private|s-maxage)(?:\s*=|$)/i.test(value));
    headers.set("cache-control", ["private", ...(browserDirectives.length ? browserDirectives : ["no-store"])].join(", "));
  }
  const options: ResponseInit & { encodeBody?: "manual" } = { status: response.status, statusText: response.statusText, headers };
  const staticDelivery = headers.get("x-sitenera-static-document");
  headers.delete(deliveryHeader);
  if (routedOrigin === origin && (request.method === "GET" || request.method === "HEAD")) {
    if (eligible) headers.set(deliveryHeader, loopback === "fill" ? "loopback-fill" : "edge-eligible");
    else if (loopback === "visitor") headers.set(deliveryHeader, "loopback");
    else if (staticDelivery && staticDelivery !== "FALLBACK") headers.set(deliveryHeader, "private-static");
    else if (/^text\/html\b/i.test(headers.get("content-type") ?? "")) {
      headers.set(deliveryHeader, staticDelivery === "FALLBACK" ? "app-fallback" : "app");
    }
  }
  if (headers.has("content-encoding") && ((staticDelivery && staticDelivery !== "FALLBACK") || headers.has(documentEdgeCacheStatus))) {
    options.encodeBody = "manual";
  }
  return new Response(response.body, options);
}

