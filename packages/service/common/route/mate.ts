import type { RequestContext } from "./controller.ts";

export const httpMethods = ["GET", "POST", "PUT", "PATCH", "DELETE", "ANY"] as const;
export type HttpMethod = (typeof httpMethods)[number];

const httpMethodSet = new Set<string>(httpMethods);
const namePattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*){2,}$/;
const reservedAudience = "global";
const fieldPattern = /^[A-Za-z][A-Za-z0-9]*$/;
const reservedFields = new Set(["name", "method", "audience", "module", "action", "path"]);

export const registryNamePattern = /^[a-z][a-z0-9-]*$/;

export type RouteMate = Readonly<{
  name: string;
  audience: string;
  module: string;
  action: string;
  method: HttpMethod;
  path: string;
  [key: string]: unknown;
}>;

export type RouteMatePatch = Readonly<Record<string, unknown>>;
export type RouteMateFunction = (
  context: RequestContext<any>,
) => RouteMatePatch | Promise<RouteMatePatch>;
export type RouteMateStep = RouteMatePatch | RouteMateFunction;

export type PreparedMateStep =
  | Readonly<{ kind: "patch"; patch: RouteMatePatch }>
  | Readonly<{ kind: "function"; run: RouteMateFunction }>;

export function defineRouteMate(step: RouteMateFunction): RouteMateFunction;
export function defineRouteMate(step: RouteMatePatch): RouteMatePatch;
export function defineRouteMate(
  step: RouteMatePatch | RouteMateFunction,
): RouteMatePatch | RouteMateFunction {
  if (typeof step === "function") return step;
  assertMatePatch(step);
  return Object.freeze({ ...step });
}

export function createRouteMate(method: HttpMethod, name: string): RouteMate {
  if (!httpMethodSet.has(method)) throw new TypeError(`Invalid route method: ${method}`);
  if (!namePattern.test(name)) throw new TypeError(`Invalid route name: ${name}`);
  const parts = name.split(".");
  const audience = parts[0] ?? "";
  if (audience === reservedAudience) throw new TypeError(`Invalid route audience: ${name}`);
  const action = parts[parts.length - 1] ?? "";
  const module = parts.slice(1, -1).join(".");
  const modulePath = module.split(".").join("/");
  const path = `/${audience}/${modulePath}/${action}`;
  return Object.freeze({ name, audience, module, action, method, path });
}

export function assertMatePatch(
  patch: unknown,
  routeName?: string,
): asserts patch is RouteMatePatch {
  if (!isPlainObject(patch)) {
    throw new TypeError(
      routeName ? `Route mate must return attributes: ${routeName}` : "Invalid route mate",
    );
  }
  for (const key of Object.keys(patch)) {
    const label = routeName ?? "route mate";
    if (!fieldPattern.test(key)) {
      throw new TypeError(`Invalid route mate field: ${label} -> ${key}`);
    }
    if (reservedFields.has(key)) {
      throw new TypeError(`Route mate cannot change ${key}${routeName ? `: ${routeName}` : ""}`);
    }
  }
}

export function applyMatePatch(mate: RouteMate, patch: RouteMatePatch): RouteMate {
  assertMatePatch(patch, mate.name);
  const next: Record<string, unknown> = { ...mate };
  for (const [key, value] of Object.entries(patch)) {
    next[key] = value;
  }
  return Object.freeze(next) as RouteMate;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
