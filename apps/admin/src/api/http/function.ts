import { SERVICE_ORIGIN } from "./origin";

import { HttpError } from "./error";
import { notifyUnauthorized } from "./lifecycle";
import { msg } from "@admin/common/i18n";

export type ServiceMethod = "GET" | "POST" | "PATCH" | "DELETE";

export type ServiceRequestOptions = {
  signal?: AbortSignal;
  headers?: Record<string, string>;
};

export async function requestService<T>(
  method: ServiceMethod,
  path: string,
  input?: unknown,
  options?: ServiceRequestOptions,
): Promise<T> {
  const response = await requestServiceResponse(method, path, input, options);
  return servicePayload<T>(response, options?.signal);
}

async function servicePayload<T>(response: Response, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const payload = await readPayload(response);
  signal?.throwIfAborted();
  if (!response.ok || payload.error) {
    const failure = new HttpError(payload.error?.message || msg("Request failed."), {
      status: response.status,
      code: payload.error?.code,
      details: payload.error?.details,
      requestId: payload.requestId,
    });
    if (response.status === 401) notifyUnauthorized(failure);
    throw failure;
  }
  return payload.data as T;
}

async function requestServiceResponse(method: ServiceMethod, path: string, input?: unknown, options?: ServiceRequestOptions) {
  const headers = new Headers({ accept: "application/json" });
  if (options?.headers) {
    for (const [key, value] of Object.entries(options.headers)) headers.set(key, value);
  }
  if (!headers.has("x-request-id")) headers.set("x-request-id", crypto.randomUUID());
  const sendsJson = method !== "GET";
  if (sendsJson) headers.set("content-type", "application/json");
  const requestInput = omitSiteId(input);
  const urlPath = sendsJson ? path : withQuery(path, requestInput);
  try {
    return await fetch(new URL(`/_/${urlPath}`, SERVICE_ORIGIN), {
      method,
      credentials: "include",
      headers,
      body: sendsJson ? JSON.stringify(requestInput ?? {}) : undefined,
      signal: options?.signal,
    });
  } catch (error) {
    if (options?.signal?.aborted) throw error;
    throw new HttpError(msg("The service could not be reached."), { kind: "network" });
  }
}

export async function readServiceStream<T>(
  path: string,
  input: unknown,
  signal: AbortSignal,
  receive: (event: T) => void,
  isTerminal?: (event: T) => boolean,
) {
  const response = await requestServiceResponse("POST", path, input, { signal, headers: { accept: "application/x-ndjson" } });
  if (!response.ok) await servicePayload(response, signal);
  if (!response.body || !response.headers.get("content-type")?.includes("application/x-ndjson")) {
    throw new Error(msg("The service returned an invalid stream."));
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event: T = JSON.parse(line);
        receive(event);
        if (isTerminal?.(event)) return;
      }
    }
    if (buffer.trim()) receive(JSON.parse(buffer));
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function readPayload(response: Response) {
  const text = await response.text();
  if (!text) return { data: undefined, error: null, requestId: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(text.trim().slice(0, 200) || msg("The service returned an invalid response."), {
      status: response.status,
      kind: "unknown",
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(msg("The service returned an invalid response."), { status: response.status });
  }
  const record = parsed as { data?: unknown; error?: unknown; meta?: { requestId?: unknown } };
  return {
    data: record.data,
    error: readError(record.error),
    requestId: typeof record.meta?.requestId === "string" ? record.meta.requestId : undefined,
  };
}

function omitSiteId(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input) || !("siteId" in input)) return input;
  const { siteId: _siteId, ...rest } = input as Record<string, unknown>;
  return rest;
}

function withQuery(path: string, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      params.set(key, String(value));
      continue;
    }
    throw new Error(`Cannot send ${key} as a query parameter`);
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function readError(value: unknown) {
  if (value == null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { code: undefined, message: undefined, details: undefined };
  }
  const record = value as { code?: unknown; message?: unknown; details?: unknown };
  return {
    code: typeof record.code === "string" || typeof record.code === "number" ? record.code : undefined,
    message: typeof record.message === "string" ? record.message : undefined,
    details: record.details,
  };
}
