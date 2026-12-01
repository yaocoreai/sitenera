import type { RequestContext, RouteResult } from "./controller.ts";
import { isPlainObject, registryNamePattern } from "./mate.ts";

export type RouteMiddleware = (
  context: RequestContext<any>,
  next: () => Promise<RouteResult>,
) => RouteResult | Promise<RouteResult>;

export type NamedRouteMiddleware = Readonly<{
  kind: "named-route-middleware";
  name: string;
  handler: RouteMiddleware;
}>;

export type RouteMiddlewareStep = string | RouteMiddleware;

export function defineRouteMiddleware(
  name: string,
  middleware: RouteMiddleware,
): NamedRouteMiddleware;
export function defineRouteMiddleware(
  middleware: RouteMiddleware,
): RouteMiddleware;
export function defineRouteMiddleware(
  first: string | RouteMiddleware,
  second?: RouteMiddleware,
): NamedRouteMiddleware | RouteMiddleware {
  if (typeof first === "string") {
    if (!registryNamePattern.test(first)) {
      throw new TypeError(`Invalid route middleware name: ${first}`);
    }
    if (typeof second !== "function") {
      throw new TypeError(`Invalid route middleware handler: ${first}`);
    }
    return Object.freeze({
      kind: "named-route-middleware" as const,
      name: first,
      handler: second,
    });
  }
  if (typeof first !== "function" || second !== undefined) {
    throw new TypeError("Invalid route middleware");
  }
  return first;
}

export function defineRouteMiddlewares(
  middlewares: readonly NamedRouteMiddleware[],
): readonly NamedRouteMiddleware[];
export function defineRouteMiddlewares(
  middlewares: Readonly<Record<string, RouteMiddleware>>,
): readonly NamedRouteMiddleware[];
export function defineRouteMiddlewares(
  middlewares: readonly NamedRouteMiddleware[] | Readonly<Record<string, RouteMiddleware>>,
): readonly NamedRouteMiddleware[] {
  if (Array.isArray(middlewares)) return freezeNamedMiddlewares(middlewares);
  if (!isPlainObject(middlewares)) {
    throw new TypeError("Route middlewares must be an array or an object");
  }
  const named: NamedRouteMiddleware[] = [];
  for (const [name, handler] of Object.entries(middlewares)) {
    if (!registryNamePattern.test(name)) {
      throw new TypeError(`Invalid route middleware name: ${name}`);
    }
    if (typeof handler !== "function") {
      throw new TypeError(`Invalid route middleware: ${name}`);
    }
    named.push(
      Object.freeze({
        kind: "named-route-middleware" as const,
        name,
        handler,
      }),
    );
  }
  return freezeNamedMiddlewares(named);
}

function freezeNamedMiddlewares(
  middlewares: readonly NamedRouteMiddleware[],
): readonly NamedRouteMiddleware[] {
  const names = new Set<string>();
  for (const item of middlewares) {
    if (!isNamedRouteMiddleware(item)) {
      throw new TypeError("Route middleware registry only accepts named middlewares");
    }
    if (!registryNamePattern.test(item.name) || typeof item.handler !== "function") {
      throw new TypeError(`Invalid route middleware: ${item.name}`);
    }
    if (names.has(item.name)) {
      throw new TypeError(`Duplicate route middleware: ${item.name}`);
    }
    names.add(item.name);
  }
  return Object.freeze([...middlewares]);
}

export function isNamedRouteMiddleware(value: unknown): value is NamedRouteMiddleware {
  if (!value || typeof value !== "object") return false;
  return (value as { kind?: unknown }).kind === "named-route-middleware";
}

export const globalScopeKey = "global";

export type RouteScopeMiddlewares = Readonly<{
  kind: "route-scope-middlewares";
  global: readonly RouteMiddleware[];
  audiences: Readonly<Record<string, readonly RouteMiddleware[]>>;
  keys: readonly string[];
}>;

const emptyMiddlewareList: readonly RouteMiddleware[] = Object.freeze([]);

export const emptyRouteScopeMiddlewares: RouteScopeMiddlewares = Object.freeze({
  kind: "route-scope-middlewares",
  global: emptyMiddlewareList,
  audiences: Object.freeze({}),
  keys: Object.freeze([globalScopeKey]),
});

export function defineRouteScopeMiddlewares(
  registry: readonly NamedRouteMiddleware[],
  scopes: Readonly<Record<string, readonly RouteMiddlewareStep[]>>,
): RouteScopeMiddlewares {
  if (!Array.isArray(registry)) {
    throw new TypeError("Route middlewares must be an array");
  }
  if (!isPlainObject(scopes)) {
    throw new TypeError("Route scope middlewares must be an object");
  }
  const keys = new Set<string>([globalScopeKey]);
  for (const key of Object.keys(scopes)) {
    if (!registryNamePattern.test(key)) {
      throw new TypeError(`Invalid route scope middleware key: ${key}`);
    }
    if (!Array.isArray(scopes[key])) {
      throw new TypeError(`Route scope middlewares must be an array: ${key}`);
    }
    keys.add(key);
  }
  const handlers = new Map<string, RouteMiddleware>();
  for (const item of registry) {
    if (!isNamedRouteMiddleware(item) || typeof item.handler !== "function") {
      throw new TypeError("Route middleware registry only accepts named middlewares");
    }
    if (keys.has(item.name)) {
      throw new TypeError(`Scope middleware key cannot be a named middleware: ${item.name}`);
    }
    if (handlers.has(item.name)) {
      throw new TypeError(`Duplicate route middleware: ${item.name}`);
    }
    handlers.set(item.name, item.handler);
  }
  const resolveStep = (key: string, step: RouteMiddlewareStep): RouteMiddleware => {
    if (typeof step === "string") {
      if (keys.has(step)) {
        throw new TypeError(
          `Scope middleware is applied by key and cannot be referenced: ${key} -> ${step}`,
        );
      }
      if (!registryNamePattern.test(step)) {
        throw new TypeError(`Invalid route middleware: ${key} -> ${step}`);
      }
      const handler = handlers.get(step);
      if (!handler) throw new TypeError(`Unknown route middleware: ${key} -> ${step}`);
      return handler;
    }
    if (isNamedRouteMiddleware(step) || typeof step !== "function") {
      throw new TypeError(`Invalid route middleware: ${key}`);
    }
    return step;
  };
  let globalMiddlewares = emptyMiddlewareList;
  const audiences: Record<string, readonly RouteMiddleware[]> = {};
  for (const [key, steps] of Object.entries(scopes)) {
    const resolved = Object.freeze(steps.map((step) => resolveStep(key, step)));
    if (key === globalScopeKey) {
      globalMiddlewares = resolved;
      continue;
    }
    audiences[key] = resolved;
  }
  return Object.freeze({
    kind: "route-scope-middlewares",
    global: globalMiddlewares,
    audiences: Object.freeze(audiences),
    keys: Object.freeze([...keys]),
  });
}

function isMiddlewareList(value: unknown): value is readonly RouteMiddleware[] {
  return Array.isArray(value) && value.every((item) => typeof item === "function");
}

export function isRouteScopeMiddlewares(value: unknown): value is RouteScopeMiddlewares {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RouteScopeMiddlewares>;
  if (candidate.kind !== "route-scope-middlewares") return false;
  if (!isMiddlewareList(candidate.global)) return false;
  if (!Array.isArray(candidate.keys) || candidate.keys.some((item) => typeof item !== "string")) {
    return false;
  }
  if (!isPlainObject(candidate.audiences)) return false;
  return Object.values(candidate.audiences).every((item) => isMiddlewareList(item));
}
