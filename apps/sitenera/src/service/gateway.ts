import { copyConnectionIp } from "@platform/geo/connection.ts";
import { errorText, log } from "@platform/log/index.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { ServiceRuntime } from "@service/common/app/entry.ts";
import type { RouteResult } from "@service/common/route/controller.ts";
import { mergeVary, type HttpOutcome } from "@service/common/route/http.ts";
import { applyNoStore, applyPublicCache } from "@platform/http/cache-control.ts";
import {
  serviceErrorResponse,
  serviceJsonEnvelope,
} from "@platform/http/error-response.ts";
import { createServiceRuntime } from "@sitenera/service/application.ts";
import type { ServiceHost } from "@platform/service/host.ts";

const serviceGateways = new WeakMap<ServiceRuntime, (request: Request) => Promise<Response>>();

export function createServiceGateway(runtime: ServiceRuntime) {
  return async (request: Request): Promise<Response> => {
    try {
      return toResponse(await runtime.handle(toServiceRequest(request)));
    } catch (error) {
      return failureResponse(error);
    }
  };
}

export async function handleServiceRequest(request: Request, host: ServiceHost) {
  try {
    const runtime = await createServiceRuntime(host);
    let gateway = serviceGateways.get(runtime);
    if (!gateway) {
      gateway = createServiceGateway(runtime);
      serviceGateways.set(runtime, gateway);
    }
    return await gateway(request);
  } catch (error) {
    return failureResponse(error);
  }
}

export function toServiceRequest(request: Request) {
  const url = new URL(request.url);
  if (url.pathname !== "/_" && !url.pathname.startsWith("/_/")) return request;
  const pathname = url.pathname === "/_" ? "/" : url.pathname.slice(2);
  url.pathname = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
  };
  if (
    request.body !== null &&
    request.method !== "GET" &&
    request.method !== "HEAD"
  ) {
    init.body = request.body;
    init.duplex = "half";
  }
  const rewritten = new Request(url, init);
  const cf = (request as Request & { cf?: unknown }).cf;
  if (cf && typeof cf === "object") Object.defineProperty(rewritten, "cf", { value: cf });
  return copyConnectionIp(request, rewritten);
}

function toResponse(outcome: HttpOutcome) {
  if (!outcome.result) {
    const headers = new Headers(outcome.headers);
    headers.set("x-request-id", outcome.requestId);
    return new Response(null, { status: outcome.status, headers });
  }
  if (outcome.head) releaseBody(outcome.result);
  const response = controllerResponse(
    outcome.result,
    outcome.requestId,
    outcome.head === true,
  );
  const headers = new Headers(outcome.headers);
  response.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower === "vary") {
      headers.set("vary", mergeVary(headers.get("vary"), value));
      return;
    }
    if (lower === "cache-control" && headers.has("cache-control") && outcome.result?.type !== "file") {
      return;
    }
    headers.set(name, value);
  });
  if (outcome.result.type === "empty" || outcome.result.type === "redirect") {
    headers.delete("content-type");
  } else if (response.headers.has("content-type")) {
    headers.set("content-type", response.headers.get("content-type")!);
  }
  headers.set("x-request-id", outcome.requestId);
  return new Response(outcome.head ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function controllerResponse(result: RouteResult, requestId: string, head: boolean) {
  if (result.type === "json") {
    const headers = new Headers();
    applyNoStore(headers, requestId);
    headers.set("content-type", "application/json");
    if (head) return new Response(null, { status: result.status, headers });
    return Response.json(serviceJsonEnvelope(result.data, requestId), {
      status: result.status,
      headers,
    });
  }
  if (result.type === "text") {
    const headers = new Headers();
    applyNoStore(headers, requestId);
    headers.set("content-type", result.contentType);
    return new Response(head ? null : result.body, { status: result.status, headers });
  }
  if (result.type === "file") {
    const headers = new Headers();
    headers.set("content-type", result.contentType);
    headers.set("x-request-id", requestId);
    if (result.filename) headers.set("content-disposition", contentDisposition(result.filename));
    if (result.cache) applyPublicCache(headers, result.cache);
    else headers.set("cache-control", "no-store");
    return new Response(head ? null : result.body, { status: result.status, headers });
  }
  if (result.type === "stream") {
    const headers = new Headers();
    applyNoStore(headers, requestId);
    headers.set("content-type", result.contentType);
    if (result.contentType.startsWith("application/x-ndjson")) {
      headers.set("x-accel-buffering", "no");
    }
    return new Response(head ? null : result.stream, { status: result.status, headers });
  }
  if (result.type === "redirect") {
    const headers = new Headers({ location: result.location });
    applyNoStore(headers, requestId);
    return new Response(null, { status: result.status, headers });
  }
  const headers = new Headers();
  applyNoStore(headers, requestId);
  return new Response(null, { status: result.status, headers });
}

function releaseBody(result: RouteResult) {
  if (result.type === "stream") void result.stream.cancel();
  if (result.type === "file" && result.body instanceof ReadableStream) void result.body.cancel();
}

function contentDisposition(filename: string) {
  const encoded = encodeURIComponent(filename);
  const ascii = filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function failureResponse(error: unknown) {
  if (error instanceof ServiceFailure) {
    return serviceErrorResponse({
      status: error.status,
      code: error.code,
      message: error.message,
      requestId: error.requestId ?? crypto.randomUUID(),
      ...(error.headers ? { headers: error.headers } : {}),
      ...(error.details === undefined ? {} : { details: error.details }),
    });
  }
  const requestId = crypto.randomUUID();
  log.error({ module: "http", feature: "gateway", message: `requestId=${requestId}`, error: errorText(error) });
  return serviceErrorResponse({
    status: 500,
    code: "internal_error",
    message: "Internal server error",
    requestId,
  });
}
