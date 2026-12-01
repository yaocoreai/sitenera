import type { RouteDefinition } from "./definition.ts";
import { assertMatePatch, type RouteMateStep } from "./mate.ts";
import { isNamedRouteMiddleware, type RouteMiddlewareStep } from "./middleware.ts";

const moduleSegmentPattern = /^[a-z][a-z0-9-]*$/;
const moduleKeyPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;

export type RouteModule = Readonly<{
  key: string;
  mates: readonly RouteMateStep[];
  middlewares: readonly RouteMiddlewareStep[];
  routes: readonly RouteDefinition[];
}>;

export type RouteModuleExport =
  | RouteModule
  | Readonly<{ default: RouteModule }>;

export type RouteModuleLoader = () => RouteModuleExport | Promise<RouteModuleExport>;

export type RouteModuleRegistration = Readonly<{
  key: string;
  load: RouteModuleLoader;
}>;

export type RouteModuleEntry = RouteModule | RouteModuleRegistration;

export function defineRouteModule(
  key: string,
  loader: RouteModuleLoader,
): RouteModuleRegistration;
export function defineRouteModule(
  key: string,
  source: Readonly<{
    mates?: readonly RouteMateStep[];
    middlewares?: readonly RouteMiddlewareStep[];
    routes: readonly RouteDefinition[];
  }>,
): RouteModule;
export function defineRouteModule(
  key: string,
  sourceOrLoader:
    | RouteModuleLoader
    | Readonly<{
        mates?: readonly RouteMateStep[];
        middlewares?: readonly RouteMiddlewareStep[];
        routes: readonly RouteDefinition[];
      }>,
): RouteModule | RouteModuleRegistration {
  assertModuleKey(key);
  if (typeof sourceOrLoader === "function") {
    return Object.freeze({
      key,
      load: sourceOrLoader,
    });
  }
  if (!sourceOrLoader || typeof sourceOrLoader !== "object" || !Array.isArray(sourceOrLoader.routes)) {
    throw new TypeError(`Invalid route module: ${key}`);
  }
  if (!sourceOrLoader.routes.length) {
    throw new TypeError(`Route module must declare at least one route: ${key}`);
  }
  const mates = sourceOrLoader.mates ?? [];
  for (const step of mates) {
    if (typeof step !== "function") {
      assertMatePatch(step, key);
    }
  }
  const middlewares = sourceOrLoader.middlewares ?? [];
  for (const step of middlewares) {
    if (isNamedRouteMiddleware(step)) {
      throw new TypeError(`Named route middleware must be referenced by name in module: ${key}`);
    }
  }
  for (const route of sourceOrLoader.routes) {
    if (route.mate.module !== key) {
      throw new TypeError(`Route is outside its module: ${route.mate.name} -> ${key}`);
    }
    for (const step of route.middlewares) {
      if (isNamedRouteMiddleware(step)) {
        throw new TypeError(
          `Named route middleware must be referenced by name in route: ${route.mate.name}`,
        );
      }
    }
  }
  return Object.freeze({
    key,
    mates: Object.freeze([...mates]),
    middlewares: Object.freeze([...middlewares]),
    routes: Object.freeze([...sourceOrLoader.routes]),
  });
}

export function defineRouteModules(
  modules: readonly RouteModuleEntry[],
): readonly RouteModuleEntry[] {
  if (!Array.isArray(modules)) {
    throw new TypeError("Route modules must be an array");
  }
  const keys = new Set<string>();
  for (const module of modules) {
    if (!module || typeof module !== "object") {
      throw new TypeError("Invalid route module entry");
    }
    assertModuleKey(module.key);
    if (!isRouteModule(module) && !isRouteModuleRegistration(module)) {
      throw new TypeError(`Invalid route module entry: ${module.key}`);
    }
    if (keys.has(module.key)) {
      throw new TypeError(`Duplicate route module: ${module.key}`);
    }
    keys.add(module.key);
  }
  return Object.freeze([...modules]);
}

export function isRouteModule(value: unknown): value is RouteModule {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RouteModule>;
  return (
    typeof candidate.key === "string" &&
    Array.isArray(candidate.routes) &&
    Array.isArray(candidate.mates) &&
    Array.isArray(candidate.middlewares)
  );
}

export function isRouteModuleRegistration(
  value: unknown,
): value is RouteModuleRegistration {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RouteModuleRegistration>;
  return typeof candidate.key === "string" && typeof candidate.load === "function";
}

export async function resolveRouteModuleEntry(
  entry: RouteModuleEntry,
): Promise<RouteModule> {
  if (isRouteModule(entry)) return entry;
  const exported = await entry.load();
  const unwrapped =
    exported && typeof exported === "object" && "default" in exported
      ? exported.default
      : exported;
  if (!isRouteModule(unwrapped)) {
    throw new TypeError(`Loaded route module is invalid: ${entry.key}`);
  }
  if (unwrapped.key !== entry.key) {
    throw new TypeError(
      `Route module key mismatch: expected ${entry.key}, got ${unwrapped.key}`,
    );
  }
  return unwrapped;
}

export function matchModuleKey(
  segments: readonly string[],
  keys: ReadonlySet<string>,
): string | undefined {
  let matched: string | undefined;
  let prefix = "";
  for (const [index, segment] of segments.entries()) {
    if (!segment || !moduleSegmentPattern.test(segment)) return undefined;
    prefix = prefix.length === 0 ? segment : `${prefix}.${segment}`;
    if (!keys.has(prefix)) continue;
    if (segments.length - (index + 1) === 1) matched = prefix;
  }
  return matched;
}

export function assertModuleKey(key: string) {
  if (typeof key !== "string" || !moduleKeyPattern.test(key)) {
    throw new TypeError(`Invalid route module: ${String(key)}`);
  }
}
