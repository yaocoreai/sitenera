import { AsyncLocalStorage } from "node:async_hooks";
import { warmDocumentCacheHeader } from "@platform/http/cache-control.ts";
import { fragmentHeader } from "./fragment.ts";

const captureKey = Symbol.for("sitenera.publicDocumentCapture");
const activeCaptureKey = Symbol.for("sitenera.activePublicDocumentCapture");
type Capture = {
  url: string; ready: boolean; browserConsent: boolean; browserConsentRendered: boolean;
  discoverPagination?: boolean; paginationPages?: number; paginationPage?: number;
  preparedTranslation?: string; sharedAcrossVisitors?: boolean; ttlSeconds?: number; rejection?: string;
};
export const staticArtifactDocumentHeaders = [
  "cache-tag", "content-language", "content-security-policy", "content-type", "link",
  "permissions-policy", "referrer-policy", "vary", "x-content-type-options", "x-frame-options", "x-robots-tag",
] as const;
const state = globalThis as typeof globalThis & {
  [captureKey]?: WeakSet<Request>;
  [activeCaptureKey]?: AsyncLocalStorage<Capture>;
};
const captures = state[captureKey] ??= new WeakSet<Request>();
const activeCapture = state[activeCaptureKey] ??= new AsyncLocalStorage<Capture>();

export function withPublicDocumentCapture<T>(url: URL, capture: (state: Capture) => Promise<T>, browserConsent = false, preparedTranslation?: string, discoverPagination = false) {
  const state = { url: url.href, ready: false, browserConsent, browserConsentRendered: false, preparedTranslation, discoverPagination };
  return activeCapture.run(state, () => capture(state));
}

export function readPublicDocumentCapture(request: Request) {
  const state = activeCapture.getStore();
  if (request.method === "GET" && request.url === state?.url) return state;
}

export function markPublicDocumentCapture(request: Request) {
  captures.add(request);
  return request;
}

export function isPublicDocumentCapture(request: Request) {
  return captures.has(request) || !!readPublicDocumentCapture(request);
}

export function allowsBrowserConsentDocument(request: Request) {
  const cookie = request.headers.get("cookie")?.trim();
  return (request.method === "GET" || request.method === "HEAD") && !request.headers.has("authorization") &&
    !request.headers.has("range") && !request.headers.has("origin") &&
    !request.headers.has(warmDocumentCacheHeader) && !request.headers.has(fragmentHeader) &&
    (!cookie || cookie.split(";").every(part => /^(?:wu_a|wu_consent|cms-consent)=[^;,\s]*$/.test(part.trim())));
}
