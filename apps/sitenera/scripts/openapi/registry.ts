import type { RouteMate } from "@service/common/route/mate.ts";

export type RequestPart = "query" | "body" | "files";

export type FailureRecord = Readonly<{
  status: number;
  code?: string;
  message?: string;
  dynamic?: boolean;
  responseHeaders?: readonly ResponseHeaderFact[];
  detailFields?: readonly DetailFieldRecord[];
  detailsRequired?: boolean;
  detailsExact?: boolean;
}>;

export type ResponseHeaderFact = Readonly<{
  name: string;
  value?: string;
}>;

export type DetailFieldRecord = Readonly<{
  key: string;
  schema: Readonly<Record<string, unknown>>;
}>;

export type SuccessKind = "json" | "empty" | "file" | "text" | "stream" | "redirect";

export type SuccessRecord = Readonly<{
  status: number;
  kind: SuccessKind;
  contentType?: string;
  dynamicStatus?: boolean;
  dynamicContentType?: boolean;
  data?: Readonly<Record<string, unknown>>;
}>;

export type HeaderRecord = Readonly<{
  name: string;
  value: string;
}>;

export type RequestHeaderRecord = Readonly<{
  name: string;
  required: boolean;
}>;

export type ParameterRecord = Readonly<{
  part: RequestPart;
  key: string;
  binding: string;
  bindingFile: string;
  local?: string;
  owner?: string;
}>;

export type RouteRecord = {
  mate: RouteMate;
  rawBody: boolean;
  routeMiddlewareNames: string[];
  moduleMiddlewareNames: string[];
  routeFile: string;
  handlerName: string;
  parameters: ParameterRecord[];
  failures: FailureRecord[];
  successes: SuccessRecord[];
  headers: HeaderRecord[];
  requestHeaders: RequestHeaderRecord[];
};

const routes: RouteRecord[] = [];
const definitions = new WeakMap<object, RouteRecord>();
const stubs = new Set<string>();
let scopes: Readonly<Record<string, readonly string[]>> = {};

export function noteStub(url: string) {
  stubs.add(url);
}

export function stubbedUrls() {
  return [...stubs];
}

export function rememberRoute(definition: object, record: RouteRecord) {
  definitions.set(definition, record);
  routes.push(record);
}

export function routeRecords() {
  return routes;
}

export function attachModuleMiddlewares(definition: object, names: readonly string[]) {
  const record = definitions.get(definition);
  if (!record) {
    throw new TypeError("Route module received an unknown route");
  }
  record.moduleMiddlewareNames = [...names];
  return record;
}

export function setScopeMiddlewares(value: Readonly<Record<string, readonly string[]>>) {
  scopes = value;
}

export function scopeMiddlewares() {
  return scopes;
}

export function middlewareLabel(step: unknown) {
  if (typeof step === "string") return step;
  if (typeof step === "function" && step.name) return step.name;
  throw new TypeError("Route middleware has no readable name");
}

export function callerRouteFile() {
  const stack = new Error().stack ?? "";
  const match = stack.match(/\(?(file:\/\/[^)\s]+\/route\.ts)/);
  if (!match?.[1]) {
    throw new TypeError("Route definition was not called from a route module");
  }
  return match[1];
}

export function composedMiddlewares(record: RouteRecord) {
  const scopesForRoute = scopeMiddlewares();
  const names = [
    ...(scopesForRoute.global ?? []),
    ...(scopesForRoute[record.mate.audience] ?? []),
    ...record.moduleMiddlewareNames,
    ...record.routeMiddlewareNames,
  ];
  const seen = new Set<string>();
  return names.filter((name) => {
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}
