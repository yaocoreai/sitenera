import { attachModuleMiddlewares, middlewareLabel } from "./registry.ts";

type RouteDefinition = Readonly<{ mate: Readonly<{ module: string; name: string }> }>;

export type RouteModule = Readonly<{
  key: string;
  mates: readonly unknown[];
  middlewares: readonly unknown[];
  routes: readonly RouteDefinition[];
}>;

export type RouteModuleRegistration = Readonly<{
  key: string;
  load: () => unknown;
}>;

function assertKey(key: string) {
  if (typeof key !== "string" || !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(key)) {
    throw new TypeError(`Invalid route module: ${String(key)}`);
  }
}

function namedMiddleware(step: unknown) {
  return Boolean(
    step &&
      typeof step === "object" &&
      (step as { kind?: unknown }).kind === "named-route-middleware",
  );
}

export function defineRouteModule(
  key: string,
  sourceOrLoader:
    | (() => unknown)
    | Readonly<{
        mates?: readonly unknown[];
        middlewares?: readonly unknown[];
        routes: readonly RouteDefinition[];
      }>,
): RouteModule | RouteModuleRegistration {
  assertKey(key);
  if (typeof sourceOrLoader === "function") {
    return Object.freeze({ key, load: sourceOrLoader });
  }
  if (!sourceOrLoader || !Array.isArray(sourceOrLoader.routes) || sourceOrLoader.routes.length === 0) {
    throw new TypeError(`Route module must declare at least one route: ${key}`);
  }
  const middlewares = Object.freeze([...(sourceOrLoader.middlewares ?? [])]);
  for (const step of middlewares) {
    if (namedMiddleware(step)) {
      throw new TypeError(`Named route middleware must be referenced by name in module: ${key}`);
    }
  }
  const names = middlewares.map(middlewareLabel);
  for (const route of sourceOrLoader.routes) {
    const record = attachModuleMiddlewares(route, names);
    if (record.mate.module !== key) {
      throw new TypeError(`Route is outside its module: ${record.mate.name} -> ${key}`);
    }
    for (const step of record.routeMiddlewareNames) {
      if (namedMiddleware(step)) {
        throw new TypeError(`Named route middleware must be referenced by name in route: ${record.mate.name}`);
      }
    }
  }
  return Object.freeze({
    key,
    mates: Object.freeze([...(sourceOrLoader.mates ?? [])]),
    middlewares,
    routes: Object.freeze([...sourceOrLoader.routes]),
  });
}

export function defineRouteModules(modules: readonly (RouteModule | RouteModuleRegistration)[]) {
  if (!Array.isArray(modules)) throw new TypeError("Route modules must be an array");
  const keys = new Set<string>();
  for (const module of modules) {
    assertKey(module?.key);
    if (keys.has(module.key)) throw new TypeError(`Duplicate route module: ${module.key}`);
    keys.add(module.key);
  }
  return Object.freeze([...modules]);
}

export function isRouteModule(value: unknown): value is RouteModule {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RouteModule>;
  return typeof candidate.key === "string" && Array.isArray(candidate.routes);
}

export async function resolveRouteModuleEntry(entry: RouteModule | RouteModuleRegistration) {
  if (isRouteModule(entry)) return entry;
  const exported = await entry.load();
  const unwrapped =
    exported && typeof exported === "object" && "default" in exported
      ? (exported as { default: unknown }).default
      : exported;
  if (!isRouteModule(unwrapped)) {
    throw new TypeError(`Loaded route module is invalid: ${entry.key}`);
  }
  if (unwrapped.key !== entry.key) {
    throw new TypeError(`Route module key mismatch: expected ${entry.key}, got ${unwrapped.key}`);
  }
  return unwrapped;
}
