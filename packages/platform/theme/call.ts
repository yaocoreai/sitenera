import { applyConnectionIpHeader, copyConnectionIp } from "@platform/geo/connection.ts";
import { copyRequestGeo } from "@platform/geo/request.ts";
import { serviceErrorResponse } from "@platform/http/error-response.ts";
import { createServiceRuntime, type ServiceRuntimePort } from "../service/runtime-port.ts";
import { readServiceHost, readWorkersRequestWaitUntil } from "@platform/service/host.ts";
import { isServiceFailure } from "@platform/http/failure.ts";
import type { PagePayload, PublicPayload } from "./payload.ts";
import { requestQueryMemo, withQueryMemo } from "@platform/service/query-memo.ts";
import { rememberRequest, requestMemoKey } from "./request-memo.ts";
import { adoptQueryRefs } from "./refs.ts";
import { readPublicStorageBase } from "@platform/environment/read.ts";
import { resolvedUpstreamBlocked } from "@platform/http/upstream.ts";
import { readDocumentArchivePreparation } from "./document-archive-preparation.ts";
import { warmDocumentCacheHeader } from "@platform/http/cache-control.ts";

const requestRuntimes = new WeakMap<object, ServiceRuntimePort>();

export function setThemeRequestRuntime(locals: object, runtime: ServiceRuntimePort) {
  requestRuntimes.set(locals, runtime);
}

function themeRequestRuntime(locals: unknown) {
  return locals && typeof locals === "object" ? requestRuntimes.get(locals) : undefined;
}

export async function readPublicPage(
  locals: unknown,
  input: Readonly<{ host: string; path: string; origin: string; search: string; ticket?: string; reason?: "file" | "no-page" | "pagination"; probe?: "recovery" | "pagination" }>,
  source?: Request,
): Promise<PublicPayload | Response> {
  const url = new URL("http://theme.internal/public/cms-page/get");
  url.searchParams.set("host", input.host);
  url.searchParams.set("path", input.path);
  url.searchParams.set("origin", input.origin);
  if (input.search) url.searchParams.set("search", input.search);
  const referer = publicPageReferer(source?.headers.get("referer") ?? null);
  if (referer) url.searchParams.set("referer", referer);
  if (input.probe) url.searchParams.set("probe", input.probe);
  if (input.ticket) url.searchParams.set("ticket", input.ticket);
  if (input.reason) url.searchParams.set("reason", input.reason);
  const memo = requestQueryMemo(locals);
  if (memo) {
    memo.documentCandidate = source && readDocumentArchivePreparation(source)?.candidate;
    memo.deferPageAssetRefill = Boolean(source && !input.ticket && !source.headers.has(warmDocumentCacheHeader));
    memo.deferPageSnapshotPublication = !input.ticket && Boolean(
      themeRequestRuntime(locals) || (memo.deferPageAssetRefill && readWorkersRequestWaitUntil()),
    );
  }
  const read = () => readJson(locals, url, source);
  return memo ? withQueryMemo(memo, read) : read();
}

export function publicPageUnavailable(result: PublicPayload | Response) {
  return result.status >= 500 || result.status === 429 || result.status === 408;
}

export async function verifyEditorTicket(
  locals: unknown,
  ticket: string,
  permission: any,
  webOrigin: string,
): Promise<boolean> {
  const url = new URL("http://theme.internal/public/cms-theme/editor-ticket-verify");
  url.searchParams.set("ticket", ticket);
  url.searchParams.set("permission", permission);
  url.searchParams.set("webOrigin", webOrigin);
  const result = await readJson(locals, url);
  if (result instanceof Response || !result || typeof result !== "object") return false;
  const record = result as { valid?: unknown; permission?: unknown; webOrigin?: unknown };
  return record.valid === true && record.permission === permission && record.webOrigin === webOrigin;
}

export async function readPreviewRefs(
  locals: unknown,
  input: Readonly<{ host: string; ticket: string; webOrigin: string; locale?: string; documents: readonly unknown[] }>,
): Promise<{ refs?: unknown } | Response> {
  const url = new URL("http://theme.internal/public/cms-page/preview-refs");
  try {
    const outcome = await handle(locals, new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
    if (outcome instanceof Response) return outcome;
    if (outcome.result?.type === "json" && outcome.status >= 200 && outcome.status < 300) {
      return outcome.result.data as { refs?: unknown };
    }
    return new Response(null, { status: outcome.status || 404 });
  } catch (error) {
    if (isServiceFailure(error)) {
      return serviceErrorResponse({
        status: error.status,
        code: error.code,
        message: error.message,
        requestId: error.requestId ?? crypto.randomUUID(),
        ...(error.details === undefined ? {} : { details: error.details }),
      });
    }
    throw error;
  }
}

export async function readStorageAddress(locals: unknown, address: string): Promise<Response | undefined> {
  if (address.startsWith("/_/")) {
    const url = new URL(address.slice(2), "http://theme.internal");
    const outcome = await handle(locals, url);
    const result = outcome.result;
    if (outcome.status !== 200 || !result) return undefined;
    if (result.type === "file" || result.type === "text") {
      return new Response(result.body ?? null, { status: 200, headers: { "content-type": result.contentType ?? "application/octet-stream" } });
    }
    return undefined;
  }
  const host = readServiceHost(locals);
  if (!isConfiguredStorageAddress(host, address) && await resolvedUpstreamBlocked(address, { skipDns: host.deployment === "workers" })) return undefined;
  const response = await fetch(address, { redirect: "manual" });
  if (!response.ok) return undefined;
  return new Response(response.body, { status: 200, headers: { "content-type": response.headers.get("content-type") ?? "application/octet-stream" } });
}

const missingListTranslations = new WeakSet<PagePayload>();
export function listTranslationMissing(payload: PagePayload) { return missingListTranslations.has(payload); }

const localizedDocuments = new WeakMap<object, PagePayload>();

export function trackLocalizedDocument(locals: object, payload: PagePayload) {
  if (payload.site.defaultLocale && payload.locale.code !== payload.site.defaultLocale) localizedDocuments.set(locals, payload);
}

export async function finishLocalizedDocument(locals: object, response: Response) {
  const payload = localizedDocuments.get(locals);
  if (!payload || !response.body || response.headers.get("x-cms-document-cache") !== "public") return response;
  const body = await response.arrayBuffer();
  const headers = new Headers(response.headers);
  if (listTranslationMissing(payload) || incompleteEntryList(payload)) {
    preventLocalizedDocumentCaching(headers);
    headers.set("x-cms-document-cache", "no-store");
  }
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

export function privateLocalizedDocumentCheck(locals: object, response: Response) {
  const payload = localizedDocuments.get(locals);
  const headers = response.headers;
  const cacheControl = headers.get("cache-control");
  if (!payload || !response.body || response.status !== 200 || headers.get("x-cms-document-cache") !== "public" ||
    (cacheControl !== "private, no-cache" && cacheControl !== "private, max-age=0") ||
    headers.has("cloudflare-cdn-cache-control") || headers.has("cdn-cache-control") || headers.has("surrogate-control")) return;
  return () => !listTranslationMissing(payload) && !incompleteEntryList(payload);
}

export function preventLocalizedDocumentCaching(headers: Headers) {
  headers.set("cache-control", "no-store");
  headers.delete("cloudflare-cdn-cache-control");
  headers.delete("cdn-cache-control");
  headers.delete("surrogate-control");
  headers.delete("surrogate-key");
  headers.delete("cache-tag");
}

const incompleteLists = new WeakSet<PagePayload>();

export function incompleteEntryList(payload: PagePayload) {
  return incompleteLists.has(payload);
}

export async function queryPublicEntries(
  locals: unknown,
  body: Readonly<Record<string, unknown>>,
  payload?: PagePayload,
): Promise<{ items: readonly unknown[]; total: number; moduleFields?: Readonly<Record<string, unknown>> }> {
  const memo = requestQueryMemo(locals);
  const data = await rememberRequest(locals, requestMemoKey(["public-entry-query", body]), () => {
    const read = () => readPublicEntries(locals, body);
    return memo ? withQueryMemo(memo, read) : read();
  });
  if (data.translationComplete === false || data.failed) {
    const document = locals && typeof locals === "object" ? localizedDocuments.get(locals) : undefined;
    if (data.translationComplete === false) {
      if (payload) missingListTranslations.add(payload);
      if (document && document !== payload) missingListTranslations.add(document);
    }
    if (data.failed) {
      if (payload) incompleteLists.add(payload);
      if (document && document !== payload) incompleteLists.add(document);
    }
  }
  if (payload) adoptQueryRefs(payload, data.refs);
  return { items: data.items.slice(), total: data.total, ...(data.moduleFields ? { moduleFields: data.moduleFields } : {}) };
}

async function readPublicEntries(locals: unknown, body: Readonly<Record<string, unknown>>): Promise<{ items: unknown[]; total: number; refs: unknown; failed?: boolean; translationComplete?: boolean; moduleFields?: Readonly<Record<string, unknown>> }> {
  try {
    const outcome = await handle(locals, new Request("http://theme.internal/public/cms-entry/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    if (outcome instanceof Response || outcome.result?.type !== "json" || outcome.status < 200 || outcome.status >= 300) {
      const status = outcome instanceof Response ? outcome.status : outcome.status;
      console.error(`[theme] public entry query failed: ${status}`);
      return { items: [], total: 0, refs: undefined, failed: true };
    }
    const data = outcome.result.data as { items?: unknown; total?: unknown; refs?: unknown; translationComplete?: boolean; moduleFields?: Readonly<Record<string, unknown>> };
    const total = Number(data.total);
    return {
      items: Array.isArray(data.items) ? data.items : [],
      total: Number.isFinite(total) ? total : 0,
      refs: data.refs,
      moduleFields: data.moduleFields,
      translationComplete: data.translationComplete,
    };
  } catch (error) {
    if (themeRequestRuntime(locals)) throw error;
    console.error("[theme] public entry query failed", error instanceof Error ? error.message : error);
    return { items: [], total: 0, refs: undefined, failed: true };
  }
}

export function publicPageReferer(referer: string | null) {
  if (!referer) return undefined;
  if (referer.length <= 2048) return referer;
  try {
    const origin = new URL(referer).origin;
    return origin.length <= 2048 ? origin : undefined;
  } catch {
    return undefined;
  }
}

async function readJson(locals: unknown, url: URL, source?: Request): Promise<PublicPayload | Response> {
  try {
    const outcome = await handle(locals, source ? visitorServiceRequest(url, source) : url);
    if (outcome instanceof Response) return outcome;
    if (outcome.result?.type === "json" && outcome.status >= 200 && outcome.status < 300) {
      return outcome.result.data as PublicPayload;
    }
    return new Response(null, { status: outcome.status || 404 });
  } catch (error) {
    if (isServiceFailure(error)) {
      return serviceErrorResponse({
        status: error.status,
        code: error.code,
        message: error.message,
        requestId: error.requestId ?? crypto.randomUUID(),
        ...(error.details === undefined ? {} : { details: error.details }),
      });
    }
    throw error;
  }
}

function isConfiguredStorageAddress(host: ReturnType<typeof readServiceHost>, address: string) {
  const base = readPublicStorageBase(host.environment, host.deployment);
  if (!base) return false;
  return address === base || address.startsWith(`${base}/`);
}

const visitorGeoHeaders = ["cf-connecting-ip", "cf-ipcountry", "cf-region-code", "x-forwarded-for"];

function visitorServiceRequest(url: URL, source: Request) {
  const headers = new Headers();
  for (const name of visitorGeoHeaders) {
    const value = source.headers.get(name);
    if (value) headers.set(name, value);
  }
  applyConnectionIpHeader(headers, source);
  const request = new Request(url, { headers, signal: source.signal });
  copyConnectionIp(source, request);
  copyRequestGeo(source, request);
  const cf = (source as Request & { cf?: unknown }).cf;
  if (cf && typeof cf === "object" && !Array.isArray(cf)) Reflect.set(request, "cf", cf);
  return request;
}

async function handle(locals: unknown, input: URL | Request) {
  const runtime = themeRequestRuntime(locals) ?? await createServiceRuntime(readServiceHost(locals));
  return runtime.handle(input instanceof Request ? input : new Request(input));
}
