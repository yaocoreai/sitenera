import type { FileCache } from "@platform/http/file-cache.ts";
import type { RawFile, Schema } from "@platform/schema/index.ts";
import type { AuthPrincipal } from "../auth/policy.ts";
import type { AppCapabilityMethods, AppContext } from "../app/context.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { CapabilityMethods } from "../capability/index.ts";
import type { RequestCookies } from "./cookie.ts";
import type { RouteMate } from "./mate.ts";
import type { RouteSpecification } from "./definition.ts";
import type { CallOptions, CallOutcome } from "./http.ts";
import { ndjson, type NdjsonEvent } from "./ndjson.ts";

export type { RawFile };
export type RouteTransport = "http" | "direct";
export type RequestPart = "query" | "body" | "files";

export type BinaryBody = Readonly<{
  body: ReadableStream<Uint8Array>;
  contentType: string;
}>;

export type { FileCache } from "@platform/http/file-cache.ts";

export type FileOptions = Readonly<{
  contentType: string;
  filename?: string;
  status?: number;
  cache?: FileCache;
}>;

export type RequestContext<
  TCapabilities extends CapabilityMethods = AppCapabilityMethods,
> = Readonly<{
  app: AppContext<TCapabilities>;
  requestId: string;
  method: string;
  transport: RouteTransport;
  signal: AbortSignal;
  query: Readonly<Record<string, readonly string[]>>;
  body: unknown;
  rawBody?: Uint8Array;
  files: readonly RawFile[];
  headers: Headers;
  contentType?: string;
  cf?: Readonly<Record<string, unknown>>;
  cookie: RequestCookies;
  mate: RouteMate;
  state: {
    auth?: AuthPrincipal;
  };
  callRoute?(specification: RouteSpecification, options?: CallOptions): Promise<CallOutcome>;
  assertExpectedPrincipal?(principal?: AuthPrincipal): void;
  parse<T>(schema: Schema<unknown, T>, value: unknown, part: RequestPart): T;
  fail(status: number, code: string, message: string, details?: unknown): never;
  header(name: string, value: string): void;
  json: typeof json;
  text: typeof text;
  file: typeof file;
  stream: typeof stream;
  ndjson: (events: AsyncIterable<NdjsonEvent>) => StreamResult;
  empty: typeof empty;
  redirect: typeof redirect;
  redirectExternal: typeof redirectExternal;
}>;

export type RouteContext<
  TCapabilities extends CapabilityMethods = AppCapabilityMethods,
> = RequestContext<TCapabilities>;

export type JsonResult<T = unknown> = Readonly<{
  type: "json";
  status: number;
  data: T;
}>;

export type TextResult = Readonly<{
  type: "text";
  status: number;
  body: string;
  contentType: string;
}>;

export type FileResult = Readonly<{
  type: "file";
  status: number;
  body: BodyInit | null;
  contentType: string;
  filename?: string;
  cache?: FileCache;
}>;

export type StreamResult = Readonly<{
  type: "stream";
  status: number;
  stream: ReadableStream<Uint8Array>;
  contentType: string;
}>;

export type EmptyResult = Readonly<{
  type: "empty";
  status: number;
}>;

export type RedirectResult = Readonly<{
  type: "redirect";
  status: 301 | 302;
  location: string;
}>;

export type RouteResult =
  | JsonResult
  | TextResult
  | FileResult
  | StreamResult
  | EmptyResult
  | RedirectResult;

export type RouteHandler = (
  context: RequestContext<any>,
) => RouteResult | Promise<RouteResult>;

const resultTypes = new Set(["json", "text", "file", "stream", "empty", "redirect"]);
const requestParts = new Set<RequestPart>(["query", "body", "files"]);
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const errorCodePattern = /^[a-z][a-z0-9_]*$/;

export function isRouteResult(value: unknown): value is RouteResult {
  if (!value || typeof value !== "object") return false;
  const result = value as { type?: unknown; status?: unknown };
  return (
    typeof result.type === "string" &&
    resultTypes.has(result.type) &&
    typeof result.status === "number"
  );
}

export function json<T>(value: T, status = 200): JsonResult<T> {
  if (!Number.isInteger(status) || status < 200 || status > 299) {
    throw new TypeError(`JSON response status must be 2xx: ${status}`);
  }
  return Object.freeze({ type: "json", status, data: value });
}

export const data = json;

export function text(
  value: string,
  options?: Readonly<{ status?: number; contentType?: string }>,
): TextResult {
  return Object.freeze({
    type: "text",
    status: assertStatus(options?.status ?? 200),
    body: value,
    contentType: assertHeaderValue(
      options?.contentType ?? "text/plain; charset=utf-8",
      "content type",
    ),
  });
}

export function file(
  body: BodyInit | null,
  options: FileOptions,
): FileResult {
  return Object.freeze({
    type: "file",
    status: assertStatus(options.status ?? 200),
    body,
    contentType: assertHeaderValue(options.contentType, "content type"),
    ...(options.filename === undefined
      ? {}
      : { filename: assertHeaderValue(options.filename, "filename") }),
    ...(options.cache === undefined ? {} : { cache: freezeFileCache(options.cache) }),
  });
}

export function stream(
  value: ReadableStream<Uint8Array>,
  contentType: string,
  status = 200,
): StreamResult {
  if (!(value instanceof ReadableStream)) {
    throw new TypeError("Invalid response stream");
  }
  return Object.freeze({
    type: "stream",
    status: assertStatus(status),
    stream: value,
    contentType: assertHeaderValue(contentType, "content type"),
  });
}

export function empty(status: number): EmptyResult {
  return Object.freeze({ type: "empty", status: assertStatus(status) });
}

export function redirect(status: 301 | 302, location: string): RedirectResult {
  if (status !== 301 && status !== 302) {
    throw new TypeError(`Invalid redirect status: ${String(status)}`);
  }
  return Object.freeze({
    type: "redirect",
    status,
    location: assertInternalRedirectLocation(location),
  });
}

export function redirectExternal(status: 301 | 302, location: string): RedirectResult {
  if (status !== 301 && status !== 302) {
    throw new TypeError(`Invalid redirect status: ${String(status)}`);
  }
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    throw new TypeError("Redirect location must be an HTTPS URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || /[\r\n]/.test(location)) {
    throw new TypeError("Redirect location must be an HTTPS URL without credentials");
  }
  return Object.freeze({ type: "redirect", status, location: url.href });
}

export function parseRequestPart<T>(
  schema: Schema<unknown, T>,
  value: unknown,
  part: RequestPart,
  failFn: RequestContext["fail"],
): T {
  if (!requestParts.has(part)) {
    throw new TypeError(`Invalid request part: ${String(part)}`);
  }
  if (!schema || typeof schema.safeParse !== "function") {
    throw new TypeError(`Invalid schema for ${part}`);
  }
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issues = Object.freeze(
    parsed.issues.map((issue) =>
      Object.freeze({
        path: issue.path.map(String).join("."),
        code: issue.code,
        message: issue.message,
      }),
    ),
  );
  return failFn(
    400,
    "invalid_input",
    "Invalid input",
    Object.freeze({ part, issues }),
  );
}

export function writeContextHeader(
  target: Headers,
  name: string,
  value: string,
) {
  const normalizedName = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!headerNamePattern.test(normalizedName)) {
    throw new TypeError(`Invalid header name: ${String(name)}`);
  }
  if (normalizedName === "set-cookie") {
    throw new TypeError("Cannot set Set-Cookie via ctx.header; use ctx.cookie instead");
  }
  if (typeof value !== "string" || /[\r\n]/.test(value)) {
    throw new TypeError(`Invalid header value for ${normalizedName}`);
  }
  target.set(normalizedName, value);
}

export function throwContextFailure(
  requestId: string,
  headers: Headers,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): never {
  if (!Number.isInteger(status) || status < 400 || status > 599) {
    throw new TypeError(`Failure status must be 4xx or 5xx: ${status}`);
  }
  if (typeof code !== "string" || !errorCodePattern.test(code)) {
    throw new TypeError(`Invalid failure code: ${String(code)}`);
  }
  if (typeof message !== "string" || !message.trim()) {
    throw new TypeError("Failure message is required");
  }
  throw new ServiceFailure({
    status,
    code,
    message,
    requestId,
    headers,
    ...(details === undefined ? {} : { details }),
  });
}

export { ndjson };

function assertStatus(status: number) {
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    throw new TypeError(`Invalid response status: ${status}`);
  }
  return status;
}

function assertHeaderValue(value: string, label: string) {
  if (typeof value !== "string" || !value.trim() || /[\r\n]/.test(value)) {
    throw new TypeError(`Invalid ${label}`);
  }
  return value;
}

function assertInternalRedirectLocation(location: string) {
  if (
    typeof location !== "string" ||
    !location.startsWith("/") ||
    location.startsWith("//") ||
    location.includes("\\") ||
    /[\r\n]/.test(location)
  ) {
    throw new TypeError("Redirect location must be an internal path starting with a single '/'");
  }
  return location;
}

function freezeFileCache(cache: FileCache): FileCache {
  for (const value of [
    cache.browserTtlSeconds,
    cache.sharedTtlSeconds,
    cache.staleWhileRevalidateSeconds,
  ]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError("Invalid file cache lifetime");
    }
  }
  if (cache.surrogateKeys.some((key) => !/^[A-Za-z0-9:_./-]+$/.test(key))) {
    throw new TypeError("Invalid file cache tag");
  }
  return Object.freeze({
    ...cache,
    surrogateKeys: Object.freeze([...cache.surrogateKeys]),
  });
}
