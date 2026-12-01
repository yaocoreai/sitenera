import { applyConnectionIpHeader } from "@platform/geo/connection.ts";
import { bindGeoRequest } from "../geo/service.ts";
import { errorText, log } from "@platform/log/index.ts";
import type { RawFile } from "@platform/schema/index.ts";
import type { ServiceApplication } from "../app/application.ts";
import type { AppContext } from "../app/context.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import {
  empty,
  file,
  isRouteResult,
  json,
  ndjson,
  parseRequestPart,
  redirect,
  redirectExternal,
  stream,
  text,
  throwContextFailure,
  writeContextHeader,
  type RequestContext,
  type RequestPart,
  type RouteResult,
  type RouteTransport,
} from "./controller.ts";
import { createRequestCookies } from "./cookie.ts";
import {
  parseRouteSpecification,
  type PreparedRoute,
  type RouteDefinition,
  type RouteSpecification,
} from "./definition.ts";
import { compileRoutes, matchRoutes, type CompiledRoutes } from "./match.ts";
import {
  applyMatePatch,
  assertMatePatch,
  createRouteMate,
  isPlainObject,
  registryNamePattern,
  type RouteMate,
  type RouteMateStep,
} from "./mate.ts";
import {
  isNamedRouteMiddleware,
  type RouteMiddleware,
  type RouteMiddlewareStep,
} from "./middleware.ts";
import {
  isRouteModule,
  matchModuleKey,
  resolveRouteModuleEntry,
  type RouteModule,
  type RouteModuleEntry,
} from "./module.ts";

const maximumTextBytes = 1024 * 1024;
const maximumMultipartBytes = 16 * 1024 * 1024;
const maximumMultipartParts = 32;
const anyAllowedMethods = "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS";
const audiencePattern = /^[a-z][a-z0-9-]*$/;
const emptyQuery: Readonly<Record<string, readonly string[]>> = Object.freeze({});
const emptyFiles: readonly RawFile[] = Object.freeze([]);
const neverAbortedSignal = new AbortController().signal;

const emptyMiddlewareList: readonly RouteMiddleware[] = Object.freeze([]);
const applicationModuleCache = new WeakMap<ServiceApplication, Map<string, Promise<CompiledRoutes>>>();

export type CallQueryInput = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

export type CallOptions = Readonly<{
  query?: CallQueryInput;
  body?: unknown;
  rawBody?: Uint8Array;
  files?: readonly RawFile[];
  headers?: HeadersInit;
  signal?: AbortSignal;
  requestId?: string;
  cf?: Readonly<Record<string, unknown>>;
  expectedPrincipal?: Pick<NonNullable<RequestContext["state"]["auth"]>, "audience" | "accountId" | "sessionId">;
}>;

export type CallOutcome = Readonly<{
  result: RouteResult;
  headers: Headers;
}>;

export type HttpOutcome = Readonly<{
  requestId: string;
  status: number;
  headers: Headers;
  head?: boolean;
  result?: RouteResult;
}>;

export function createHttpHandler(application: ServiceApplication) {
  const middlewareRegistry = new Map<string, RouteMiddleware>();
  for (const item of application.middleware) {
    if (!registryNamePattern.test(item.name) || typeof item.handler !== "function") {
      throw new TypeError(`Invalid middleware name: ${item.name}`);
    }
    middlewareRegistry.set(item.name, item.handler);
  }
  const scopeKeys = new Set(application.scopes.keys);
  const composedMiddlewares = new WeakMap<PreparedRoute, readonly RouteMiddleware[]>();

  function middlewaresFor(route: PreparedRoute): readonly RouteMiddleware[] {
    const cached = composedMiddlewares.get(route);
    if (cached) return cached;
    const recorded = application.scopes.audiences[route.mate.audience];
    const audience =
      Object.hasOwn(application.scopes.audiences, route.mate.audience) && recorded
        ? recorded
        : emptyMiddlewareList;
    const composed = Object.freeze([
      ...application.scopes.global,
      ...audience,
      ...route.middlewareSteps.map((step) =>
        resolveMiddleware(step, route.mate.name, middlewareRegistry, scopeKeys),
      ),
    ]);
    composedMiddlewares.set(route, composed);
    return composed;
  }

  const moduleEntries = new Map<string, RouteModuleEntry>();
  for (const entry of application.modules) {
    moduleEntries.set(entry.key, entry);
  }
  const moduleKeys = new Set(moduleEntries.keys());

  function loadModule(key: string): Promise<CompiledRoutes> | undefined {
    const entry = moduleEntries.get(key);
    if (!entry) return undefined;

    let byApplication = applicationModuleCache.get(application);
    if (!byApplication) {
      byApplication = new Map();
      applicationModuleCache.set(application, byApplication);
    }
    let pending = byApplication.get(key);
    if (!pending) {
      pending = Promise.resolve()
        .then(async () => {
          const resolved = await resolveRouteModuleEntry(entry);
          return prepareModuleRoutes(resolved);
        })
        .catch((error: unknown) => {
          byApplication?.delete(key);
          throw error;
        });
      byApplication.set(key, pending);
    }
    return pending;
  }

  const handler = {
    async handle(request: Request, app: AppContext<any>): Promise<HttpOutcome> {
      const requestId = normalizeRequestId(request.headers.get("x-request-id"));
      let transportHeaders = new Headers();
      try {
        const url = new URL(request.url);
        const moduleKey = extractModuleKeyFromPath(url.pathname, moduleKeys);
        const modulePromise = moduleKey ? loadModule(moduleKey) : undefined;
        if (!modulePromise) fail(404, "route_not_found", "Not found");
        const compiled = await raceAbort(request.signal, modulePromise);
        const matches = matchRoutes(url.pathname, compiled);
        if (!matches.length) fail(404, "route_not_found", "Not found");

        const method = request.method.toUpperCase();
        transportHeaders = corsHeaders(request, app, matches);
        if (method === "OPTIONS") {
          return { requestId, status: 204, headers: transportHeaders };
        }
        const matched = selectRouteForMethod(matches, method);
        if (!matched) {
          fail(405, "method_not_allowed", "Method is not allowed", {
            allow: allowedMethods(matches),
          });
        }
        const query = searchParamsToRecord(url.searchParams);
        const payload = await raceAbort(request.signal, readRequestPayload(request, method, matched.rawBody));
        const cf = readCloudflareProperties(request);
        const requestHeaders = applyConnectionIpHeader(new Headers(request.headers), request);
        const outcome = await raceAbort(request.signal, executeRoute({
          app,
          route: matched,
          middlewares: middlewaresFor(matched),
          requestId,
          method,
          transport: "http",
          signal: request.signal,
          query,
          body: payload.body,
          ...(payload.rawBody === undefined ? {} : { rawBody: payload.rawBody }),
          files: payload.files,
          requestHeaders,
          ...(payload.contentType === undefined ? {} : { contentType: payload.contentType }),
          ...(cf ? { cf } : {}),
          request,
          callRoute: (specification, options) => handler.call(specification, app, options),
          transportHeaders,
        }));
        return {
          requestId,
          status: outcome.result.status,
          headers: outcome.headers,
          ...(method === "HEAD" ? { head: true } : {}),
          result: outcome.result,
        };
      } catch (error) {
        throw attachFailure(error, requestId, transportHeaders);
      }
    },

    async call(
      specification: RouteSpecification,
      app: AppContext<any>,
      options?: CallOptions,
    ): Promise<CallOutcome> {
      const { method, name } = parseRouteSpecification(specification);
      createRouteMate(method, name);
      let requestId = normalizeRequestId(null);
      const transportHeaders = new Headers();
      try {
        if (options !== undefined && !isPlainObject(options)) {
          throw new TypeError("Invalid call options");
        }
        const requestHeaders = new Headers(options?.headers);
        requestId = normalizeRequestId(
          options?.requestId ?? requestHeaders.get("x-request-id"),
        );
        if (options?.signal !== undefined && !(options.signal instanceof AbortSignal)) {
          throw new TypeError("Call signal must be an AbortSignal");
        }
        const query = normalizeCallQuery(options?.query);
        const files = normalizeCallFiles(options?.files);
        const contentType = requestHeaders.get("content-type") ?? undefined;
        const signal = options?.signal ?? neverAbortedSignal;

        const moduleKey = extractModuleKeyFromName(name, moduleKeys);
        const modulePromise = moduleKey ? loadModule(moduleKey) : undefined;
        if (!modulePromise) fail(404, "route_not_found", "Not found");
        const compiled = await raceAbort(signal, modulePromise);
        const named = compiled.byName.get(name);
        if (!named?.length) fail(404, "route_not_found", "Not found");
        const route = named.find((item) => item.mate.method === method);
        if (!route) {
          fail(405, "method_not_allowed", "Method is not allowed", {
            allow: named.map((item) => item.mate.method).join(", "),
          });
        }

        if (route.rawBody && !(options?.rawBody instanceof Uint8Array)) {
          fail(400, "invalid_input", "Raw body is required for this route");
        }
        if (route.rawBody && (options?.body !== undefined || options?.files !== undefined)) {
          fail(400, "invalid_input", "Parsed body and files are not accepted for this route");
        }
        if (options?.rawBody !== undefined && !route.rawBody) {
          fail(400, "invalid_input", "Raw body is not accepted for this route");
        }
        if (options?.rawBody && options.rawBody.byteLength > maximumTextBytes) {
          fail(413, "input_too_large", "Input is too large");
        }

        return await raceAbort(signal, executeRoute({
          app,
          route,
          middlewares: middlewaresFor(route),
          requestId,
          method: route.mate.method,
          transport: "direct",
          signal,
          query,
          body: options?.body,
          ...(options?.rawBody === undefined ? {} : { rawBody: options.rawBody.slice() }),
          files,
          requestHeaders,
          ...(contentType === undefined ? {} : { contentType }),
          ...(options?.cf ? { cf: options.cf } : {}),
          ...(options?.expectedPrincipal ? { expectedPrincipal: options.expectedPrincipal } : {}),
          transportHeaders,
        }));
      } catch (error) {
        throw attachFailure(error, requestId, transportHeaders);
      }
    },
  };
  return handler;
}

async function executeRoute(input: Readonly<{
  app: AppContext<any>;
  route: PreparedRoute;
  middlewares: readonly RouteMiddleware[];
  requestId: string;
  method: string;
  transport: RouteTransport;
  signal: AbortSignal;
  query: Readonly<Record<string, readonly string[]>>;
  body: unknown;
  rawBody?: Uint8Array;
  files: readonly RawFile[];
  requestHeaders: Headers;
  contentType?: string;
  cf?: Readonly<Record<string, unknown>>;
  request?: Request;
  callRoute?: RequestContext["callRoute"];
  expectedPrincipal?: CallOptions["expectedPrincipal"];
  transportHeaders: Headers;
}>): Promise<CallOutcome> {
  const responseHeaders = new Headers();
  const cookieBag = createRequestCookies(input.requestHeaders, input.app.platform.mode);

  const collectContextHeaders = () => {
    const collected = new Headers(responseHeaders);
    cookieBag.applyTo(collected);
    return collected;
  };

  const failFn: RequestContext["fail"] = (status, code, message, details) =>
    throwContextFailure(
      input.requestId,
      collectContextHeaders(),
      status,
      code,
      message,
      details,
    );

  const expected = input.expectedPrincipal;
  const assertExpectedPrincipal: RequestContext["assertExpectedPrincipal"] = expected ? (principal) => {
    if (!principal || principal.audience !== expected.audience ||
        principal.accountId !== expected.accountId || principal.sessionId !== expected.sessionId) {
      failFn(401, "auth_session_changed", "The authenticated session changed");
    }
  } : undefined;

  const headerFn: RequestContext["header"] = (name, value) =>
    writeContextHeader(responseHeaders, name, value);

  const parseFn = <T>(
    schema: Parameters<RequestContext["parse"]>[0],
    value: unknown,
    part: RequestPart,
  ): T => parseRequestPart(schema, value, part, failFn) as T;

  const makeContext = (mate: RouteMate): RequestContext<any> => {
    const context = {
      app: input.app,
      requestId: input.requestId,
      method: input.method,
      transport: input.transport,
      signal: input.signal,
      query: input.query,
      body: input.body,
      ...(input.rawBody === undefined ? {} : { rawBody: input.rawBody }),
      files: input.files,
      headers: input.requestHeaders,
      ...(input.contentType === undefined ? {} : { contentType: input.contentType }),
      ...(input.cf ? { cf: input.cf } : {}),
      cookie: cookieBag.cookie,
      mate,
      state: {},
      ...(input.callRoute ? { callRoute: input.callRoute } : {}),
      ...(assertExpectedPrincipal ? { assertExpectedPrincipal } : {}),
      parse: parseFn,
      fail: failFn,
      header: headerFn,
      json,
      text,
      file,
      stream,
      ndjson,
      empty,
      redirect,
      redirectExternal,
    };
    if (input.request) bindGeoRequest(context, input.request);
    return Object.freeze(context);
  };

  let mate = input.route.mate;
  for (const step of input.route.steps) {
    if (step.kind === "patch") {
      mate = applyMatePatch(mate, step.patch);
      continue;
    }
    const patch = await step.run(makeContext(mate));
    if (isRouteResult(patch)) {
      throw new TypeError(`Route mate cannot return a response: ${input.route.mate.name}`);
    }
    if (!isPlainObject(patch)) {
      throw new TypeError(`Route mate must return attributes: ${input.route.mate.name}`);
    }
    mate = applyMatePatch(mate, patch);
  }

  const finalContext = makeContext(mate);
  const runLayer = async (index: number): Promise<RouteResult> => {
    const layer = input.middlewares[index];
    if (!layer) {
      assertExpectedPrincipal?.(finalContext.state.auth);
      return assertResult(await input.route.handler(finalContext), input.route.mate.name);
    }
    return assertResult(
      await layer(finalContext, () => runLayer(index + 1)),
      input.route.mate.name,
    );
  };

  const result = await runLayer(0);
  const headers = mergeHeaders(input.transportHeaders, collectContextHeaders());
  return Object.freeze({ result, headers });
}

function selectRouteForMethod(
  matches: readonly PreparedRoute[],
  method: string,
): PreparedRoute | undefined {
  if (method === "HEAD") {
    return (
      matches.find((route) => route.mate.method === "GET") ??
      matches.find((route) => route.mate.method === "ANY")
    );
  }
  return (
    matches.find((route) => route.mate.method === method) ??
    matches.find((route) => route.mate.method === "ANY")
  );
}

function extractModuleKeyFromPath(
  pathname: string,
  keys: ReadonlySet<string>,
): string | undefined {
  if (!pathname.startsWith("/")) return undefined;
  const trimmed = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (trimmed === "/") return undefined;
  const segments = trimmed.slice(1).split("/");
  if (segments.length < 2 || segments.some((segment) => !segment)) return undefined;
  const [audience, ...modulePath] = segments;
  if (!isRouteAudience(audience)) return undefined;
  return matchModuleKey(modulePath, keys);
}

function extractModuleKeyFromName(
  name: string,
  keys: ReadonlySet<string>,
): string | undefined {
  if (typeof name !== "string") return undefined;
  const parts = name.split(".");
  if (parts.length < 3) return undefined;
  const audience = parts[0];
  if (!isRouteAudience(audience)) return undefined;
  const moduleKey = parts.slice(1, -1).join(".");
  return keys.has(moduleKey) ? moduleKey : undefined;
}

function normalizeCallQuery(
  input: CallQueryInput | undefined,
): Readonly<Record<string, readonly string[]>> {
  if (input === undefined) return emptyQuery;
  if (!isPlainObject(input)) {
    throw new TypeError("Call query must be a plain object");
  }
  const output: Record<string, readonly string[]> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (typeof value === "string") {
      defineSafe(output, key, Object.freeze([value]));
      continue;
    }
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      defineSafe(output, key, Object.freeze([...value]));
      continue;
    }
    throw new TypeError(`Invalid query value for ${key}`);
  }
  return Object.freeze(output);
}

function normalizeCallFiles(
  files: readonly RawFile[] | undefined,
): readonly RawFile[] {
  if (files === undefined) return emptyFiles;
  if (!Array.isArray(files)) {
    throw new TypeError("Call files must be an array");
  }
  return Object.freeze([...files]);
}

function searchParamsToRecord(
  params: URLSearchParams,
): Readonly<Record<string, readonly string[]>> {
  const grouped = new Map<string, string[]>();
  for (const [key, value] of params.entries()) {
    let values = grouped.get(key);
    if (!values) {
      values = [];
      grouped.set(key, values);
    }
    values.push(value);
  }
  if (grouped.size === 0) return emptyQuery;
  const output: Record<string, readonly string[]> = {};
  for (const [key, values] of grouped.entries()) {
    defineSafe(output, key, Object.freeze(values));
  }
  return Object.freeze(output);
}

async function readRequestPayload(
  request: Request,
  method: string,
  rawBody: boolean,
): Promise<Readonly<{
  body: unknown;
  rawBody?: Uint8Array;
  files: readonly RawFile[];
  contentType?: string;
}>> {
  const rawContentType = request.headers.get("content-type") ?? undefined;
  if (rawBody) {
    const bytes = await readBoundedBytes(request, maximumTextBytes);
    return {
      body: undefined,
      rawBody: bytes,
      files: emptyFiles,
      ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
    };
  }
  if (method === "GET" || method === "HEAD") {
    return {
      body: undefined,
      files: emptyFiles,
      ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
    };
  }

  const type = mediaType(request.headers);
  const declaredLength = parseContentLength(request.headers.get("content-length"));
  if (!type) {
    if (request.body === null || declaredLength === 0) {
      return { body: undefined, files: emptyFiles };
    }
    return {
      body: Object.freeze({
        body: request.body,
        contentType: "application/octet-stream",
      }),
      files: emptyFiles,
    };
  }

  if (type === "application/json") {
    assertUtf8Charset(request.headers.get("content-type"));
    const bytes = await readBoundedBytes(request, maximumTextBytes);
    if (bytes.byteLength === 0) {
      return {
        body: undefined,
        files: emptyFiles,
        ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
      };
    }
    const textValue = decodeUtf8(bytes);
    try {
      return {
        body: JSON.parse(textValue),
        files: emptyFiles,
        ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
      };
    } catch (error) {
      fail(400, "invalid_input", "Invalid JSON input", undefined, error);
    }
  }

  if (type.startsWith("text/")) {
    assertUtf8Charset(request.headers.get("content-type"));
    const bytes = await readBoundedBytes(request, maximumTextBytes);
    return {
      body: decodeUtf8(bytes),
      files: emptyFiles,
      ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
    };
  }

  if (type === "application/x-www-form-urlencoded") {
    assertUtf8Charset(request.headers.get("content-type"));
    const bytes = await readBoundedBytes(request, maximumTextBytes);
    const decoded = decodeUtf8(bytes);
    return {
      body: searchParamsToRecord(new URLSearchParams(decoded)),
      files: emptyFiles,
      ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
    };
  }

  if (type === "multipart/form-data") {
    assertUtf8Charset(request.headers.get("content-type"));
    const bytes = await readBoundedBytes(request, maximumMultipartBytes);
    const parsed = parseMultipartBody(bytes, rawContentType ?? "");
    return {
      body: parsed.fields,
      files: parsed.files,
      ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
    };
  }

  if (request.body === null || declaredLength === 0) {
    return {
      body: undefined,
      files: emptyFiles,
      ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
    };
  }

  return {
    body: Object.freeze({
      body: request.body,
      contentType: type,
    }),
    files: emptyFiles,
    ...(rawContentType === undefined ? {} : { contentType: rawContentType }),
  };
}

function parseContentLength(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = parseContentLength(request.headers.get("content-length"));
  if (declared !== undefined && declared > maxBytes) {
    fail(413, "input_too_large", "Input is too large");
  }
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined);
        fail(413, "input_too_large", "Input is too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function parseMultipartBody(
  bytes: Uint8Array,
  contentTypeHeader: string,
): Readonly<{
  fields: Readonly<Record<string, readonly string[]>>;
  files: readonly RawFile[];
}> {
  const boundaryMatch = /;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(
    contentTypeHeader,
  );
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  if (!boundary) {
    fail(400, "invalid_input", "Invalid multipart input");
  }

  const encoder = new TextEncoder();
  const dashBoundary = encoder.encode(`--${boundary}`);
  const crlfDashBoundary = encoder.encode(`\r\n--${boundary}`);
  const headerTerminator = encoder.encode("\r\n\r\n");

  const firstBoundaryIndex = indexOfBytes(bytes, dashBoundary, 0);
  if (firstBoundaryIndex !== 0) {
    fail(400, "invalid_input", "Invalid multipart input");
  }

  let cursor = dashBoundary.byteLength;
  let partCount = 0;
  let totalTextBytes = 0;
  const fieldGroups = new Map<string, string[]>();
  const files: RawFile[] = [];
  let sawClosingBoundary = false;

  while (cursor < bytes.byteLength) {
    if (bytes[cursor] === 0x2d && bytes[cursor + 1] === 0x2d) {
      cursor += 2;
      if (bytes[cursor] === 0x0d && bytes[cursor + 1] === 0x0a) {
        cursor += 2;
      }
      if (cursor !== bytes.byteLength) {
        fail(400, "invalid_input", "Invalid multipart input");
      }
      sawClosingBoundary = true;
      break;
    }

    if (bytes[cursor] !== 0x0d || bytes[cursor + 1] !== 0x0a) {
      fail(400, "invalid_input", "Invalid multipart input");
    }
    cursor += 2;

    const headerEnd = indexOfBytes(bytes, headerTerminator, cursor);
    if (headerEnd === -1) {
      fail(400, "invalid_input", "Invalid multipart input");
    }
    const headerBlock = decodeUtf8(bytes.subarray(cursor, headerEnd));
    const bodyStart = headerEnd + 4;
    const nextBoundaryIndex = findMultipartBoundary(bytes, crlfDashBoundary, bodyStart);
    if (nextBoundaryIndex === -1) {
      fail(400, "invalid_input", "Invalid multipart input");
    }
    const partBody = bytes.slice(bodyStart, nextBoundaryIndex);
    cursor = nextBoundaryIndex + crlfDashBoundary.byteLength;

    partCount += 1;
    if (partCount > maximumMultipartParts) {
      fail(413, "input_too_large", "Input is too large");
    }

    const partHeaders = parsePartHeaders(headerBlock);
    const disposition = partHeaders.get("content-disposition");
    const dispositionParams = disposition ? parseContentDisposition(disposition) : undefined;
    if (!dispositionParams) {
      fail(400, "invalid_input", "Invalid multipart input");
    }
    const fieldName = dispositionParams.get("name");
    if (!fieldName) {
      fail(400, "invalid_input", "Invalid multipart input");
    }

    const hasFilename = dispositionParams.has("filename");
    const partContentType = partHeaders.get("content-type");
    if (hasFilename) {
      const rawFilename = dispositionParams.get("filename") ?? "";
      const sanitizedFilename = sanitizeFilename(rawFilename);
      const normalizedType =
        partContentType?.split(";", 1)[0]?.trim().toLowerCase() ||
        "application/octet-stream";
      files.push(
        Object.freeze({
          field: fieldName,
          bytes: partBody,
          contentType: normalizedType,
          ...(sanitizedFilename ? { filename: sanitizedFilename } : {}),
        }),
      );
    } else {
      assertUtf8Charset(partContentType ?? null);
      totalTextBytes += partBody.byteLength;
      if (totalTextBytes > maximumTextBytes) {
        fail(413, "input_too_large", "Input is too large");
      }
      const value = decodeUtf8(partBody);
      let list = fieldGroups.get(fieldName);
      if (!list) {
        list = [];
        fieldGroups.set(fieldName, list);
      }
      list.push(value);
    }
  }

  if (!sawClosingBoundary) {
    fail(400, "invalid_input", "Invalid multipart input");
  }

  const fields: Record<string, readonly string[]> = {};
  for (const [key, values] of fieldGroups.entries()) {
    defineSafe(fields, key, Object.freeze(values));
  }
  return Object.freeze({
    fields: Object.freeze(fields),
    files: Object.freeze(files),
  });
}

function parsePartHeaders(headerBlock: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of headerBlock.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) {
      fail(400, "invalid_input", "Invalid multipart input");
    }
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers.set(name, value);
  }
  return headers;
}

function parseContentDisposition(disposition: string): Map<string, string> | undefined {
  const firstSemicolon = disposition.indexOf(";");
  const typeToken = (firstSemicolon === -1 ? disposition : disposition.slice(0, firstSemicolon))
    .trim()
    .toLowerCase();
  if (typeToken !== "form-data") return undefined;

  const params = new Map<string, string>();
  if (firstSemicolon === -1) return params;

  let index = firstSemicolon + 1;
  while (index < disposition.length) {
    while (index < disposition.length && /[\s;]/.test(disposition[index]!)) {
      index += 1;
    }
    if (index >= disposition.length) break;

    const eqIndex = disposition.indexOf("=", index);
    if (eqIndex === -1) return undefined;
    const key = disposition.slice(index, eqIndex).trim().toLowerCase();
    if (!key) return undefined;
    index = eqIndex + 1;
    while (index < disposition.length && /\s/.test(disposition[index]!)) {
      index += 1;
    }
    if (disposition[index] === '"') {
      index += 1;
      let value = "";
      let closed = false;
      while (index < disposition.length) {
        const ch = disposition[index]!;
        if (ch === "\\") {
          index += 1;
          if (index >= disposition.length) return undefined;
          value += disposition[index]!;
          index += 1;
          continue;
        }
        if (ch === '"') {
          closed = true;
          index += 1;
          break;
        }
        value += ch;
        index += 1;
      }
      if (!closed) return undefined;
      params.set(key, value);
    } else {
      const nextSemi = disposition.indexOf(";", index);
      const end = nextSemi === -1 ? disposition.length : nextSemi;
      params.set(key, disposition.slice(index, end).trim());
      index = end;
    }
  }
  return params;
}

function sanitizeFilename(raw: string): string | undefined {
  const segment = raw.split(/[\\/]/).pop()?.trim() ?? "";
  if (!segment || segment === "." || segment === ".." || /[\r\n\0]/.test(segment)) {
    return undefined;
  }
  return segment;
}

function findMultipartBoundary(
  haystack: Uint8Array,
  crlfDashBoundary: Uint8Array,
  fromIndex: number,
): number {
  let searchFrom = fromIndex;
  while (searchFrom <= haystack.byteLength - crlfDashBoundary.byteLength) {
    const index = indexOfBytes(haystack, crlfDashBoundary, searchFrom);
    if (index === -1) return -1;
    const after = index + crlfDashBoundary.byteLength;
    const b0 = haystack[after];
    const b1 = haystack[after + 1];
    if (
      (b0 === 0x0d && b1 === 0x0a) ||
      (b0 === 0x2d && b1 === 0x2d)
    ) {
      return index;
    }
    searchFrom = index + 2;
  }
  return -1;
}

function indexOfBytes(
  haystack: Uint8Array,
  needle: Uint8Array,
  fromIndex: number,
): number {
  const limit = haystack.byteLength - needle.byteLength;
  outer: for (let i = fromIndex; i <= limit; i += 1) {
    for (let j = 0; j < needle.byteLength; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    fail(415, "unsupported_media_type", "Charset must be UTF-8", undefined, error);
  }
}

function assertUtf8Charset(contentTypeHeader: string | null) {
  const match = contentTypeHeader
    ? /;\s*charset\s*=\s*(?:"([^"]*)"|([^;\s]*))/i.exec(contentTypeHeader)
    : undefined;
  if (!match) return;
  const charset = (match[1] ?? match[2] ?? "").trim().toLowerCase();
  if (charset !== "utf-8") {
    fail(415, "unsupported_media_type", "Charset must be UTF-8");
  }
}

function readCloudflareProperties(
  request: Request,
): Readonly<Record<string, unknown>> | undefined {
  const cf = (request as Request & { cf?: unknown }).cf;
  if (!cf || typeof cf !== "object" || Array.isArray(cf)) return undefined;
  return cf as Readonly<Record<string, unknown>>;
}

function mediaType(headers: Headers) {
  return headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() || undefined;
}

function assertResult(value: unknown, routeName: string): RouteResult {
  if (!isRouteResult(value)) {
    throw new TypeError(`Route did not return a response: ${routeName}`);
  }
  return value;
}

function corsHeaders(
  request: Request,
  app: AppContext<any>,
  routes: readonly PreparedRoute[],
) {
  const origin = request.headers.get("origin");
  const allow = allowedMethods(routes);
  const headers = new Headers({ allow });
  if (!origin) return headers;
  if (!app.configuration.allowedOrigins.includes(origin)) {
    fail(403, "origin_forbidden", "Origin is not allowed");
  }
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-credentials", "true");
  headers.set("access-control-allow-methods", allow);
  headers.set(
    "access-control-allow-headers",
    "Authorization, Content-Type, Accept, X-Request-Id",
  );
  headers.set("access-control-expose-headers", "X-Request-Id");
  headers.set("access-control-max-age", "600");
  headers.set("vary", "Origin");
  return headers;
}

function allowedMethods(routes: readonly PreparedRoute[]) {
  if (routes.some((route) => route.mate.method === "ANY")) {
    return anyAllowedMethods;
  }
  const methods = new Set<string>(routes.map((route) => route.mate.method));
  if (methods.has("GET")) methods.add("HEAD");
  methods.add("OPTIONS");
  return [...methods].join(", ");
}

function normalizeRequestId(value: string | null) {
  return value && /^[A-Za-z0-9._:-]{1,128}$/.test(value)
    ? value
    : crypto.randomUUID();
}

async function raceAbort<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal === neverAbortedSignal) return work;
  void work.catch(() => {});
  if (signal.aborted) throw abortError(signal);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error && reason.name === "AbortError") return reason;
  return new DOMException("The operation was aborted", "AbortError");
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function attachFailure(
  error: unknown,
  requestId: string,
  transportHeaders: Headers,
): ServiceFailure {
  if (error instanceof ServiceFailure) {
    return new ServiceFailure({
      status: error.status,
      code: error.code,
      message: error.message,
      requestId,
      headers: mergeHeaders(transportHeaders, error.headers),
      ...(error.details === undefined ? {} : { details: error.details }),
      cause: error,
    });
  }
  if (isAbortError(error)) {
    return new ServiceFailure({
      status: 499,
      code: "request_aborted",
      message: "Request aborted",
      requestId,
      headers: new Headers(transportHeaders),
      cause: error,
    });
  }
  log.error({ module: "http", feature: "request", message: `requestId=${requestId}`, error: errorText(error) });
  return new ServiceFailure({
    status: 500,
    code: "internal_error",
    message: "Internal server error",
    requestId,
    headers: new Headers(transportHeaders),
    cause: error,
  });
}

export function mergeHeaders(left: Headers, right?: Headers): Headers {
  const headers = new Headers(left);
  if (!right) return headers;
  right.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower === "set-cookie") return;
    if (lower === "vary") {
      headers.set("vary", mergeVary(headers.get("vary"), value));
      return;
    }
    headers.set(name, value);
  });
  for (const cookie of right.getSetCookie()) {
    headers.append("set-cookie", cookie);
  }
  return headers;
}

export function mergeVary(existing: string | null, incoming: string): string {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const source of [existing, incoming]) {
    if (!source) continue;
    for (const raw of source.split(",")) {
      const token = raw.trim();
      if (!token) continue;
      if (token === "*") return "*";
      const key = token.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        ordered.push(token);
      }
    }
  }
  return ordered.join(", ");
}

function defineSafe(target: Record<string, unknown>, key: string, value: unknown) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: false,
    writable: false,
  });
}

function fail(
  status: number,
  code: string,
  message: string,
  details?: unknown,
  cause?: unknown,
): never {
  throw new ServiceFailure({
    status,
    code,
    message,
    ...(details === undefined ? {} : { details }),
    ...(cause === undefined ? {} : { cause }),
  });
}

function isRouteAudience(audience: string | undefined) {
  return audience !== undefined && audience !== "global" && audiencePattern.test(audience);
}

function prepareModuleRoutes(module: RouteModule): CompiledRoutes {
  if (!module.routes.length) {
    throw new TypeError(`Route module must declare at least one route: ${module.key}`);
  }
  const routes: PreparedRoute[] = [];
  for (const route of module.routes) {
    if (route.mate.module !== module.key) {
      throw new TypeError(`Route is outside its module: ${route.mate.name} -> ${module.key}`);
    }
    routes.push(prepareRoute(module, route));
  }
  return compileRoutes(routes);
}

function prepareRoute(module: RouteModule, route: RouteDefinition): PreparedRoute {
  const steps = [...module.mates, ...route.mates].map((step) =>
    resolveMateStep(step, route.mate.name),
  );
  for (const step of steps) {
    if (step.kind === "patch") assertMatePatch(step.patch, route.mate.name);
  }
  return Object.freeze({
    mate: route.mate,
    rawBody: route.rawBody,
    steps: Object.freeze(steps),
    middlewareSteps: Object.freeze([...module.middlewares, ...route.middlewares]),
    handler: route.handler,
  });
}

function resolveMateStep(
  step: RouteMateStep,
  routeName: string,
) {
  if (typeof step === "function") {
    return Object.freeze({ kind: "function" as const, run: step });
  }
  if (!isPlainObject(step)) {
    throw new TypeError(`Invalid route mate: ${routeName}`);
  }
  return Object.freeze({ kind: "patch" as const, patch: step });
}

function resolveMiddleware(
  step: RouteMiddlewareStep,
  routeName: string,
  middleware: ReadonlyMap<string, RouteMiddleware>,
  scopeKeys: ReadonlySet<string>,
) {
  if (typeof step === "string") {
    if (scopeKeys.has(step)) {
      throw new TypeError(
        `Scope middleware is applied by key and cannot be referenced: ${routeName} -> ${step}`,
      );
    }
    if (!registryNamePattern.test(step)) {
      throw new TypeError(`Invalid route middleware: ${routeName} -> ${step}`);
    }
    const resolved = middleware.get(step);
    if (!resolved) {
      throw new TypeError(`Unknown route middleware: ${routeName} -> ${step}`);
    }
    return resolved;
  }
  if (isNamedRouteMiddleware(step) || typeof step !== "function") {
    throw new TypeError(`Invalid route middleware: ${routeName}`);
  }
  return step;
}
