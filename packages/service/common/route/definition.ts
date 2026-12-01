import type { RouteHandler } from "./controller.ts";
import {
  assertMatePatch,
  createRouteMate,
  httpMethods,
  type HttpMethod,
  type PreparedMateStep,
  type RouteMate,
  type RouteMateStep,
} from "./mate.ts";
import type { RouteMiddlewareStep } from "./middleware.ts";

const httpMethodSet = new Set<string>(httpMethods);

export type RouteSpecification = `${HttpMethod} ${string}`;

export function parseRouteSpecification(
  specification: string,
): Readonly<{ method: HttpMethod; name: string }> {
  if (typeof specification !== "string") {
    throw new TypeError("Invalid route specification");
  }
  const parts = specification.split(" ");
  if (
    parts.length !== 2 ||
    !parts[0] ||
    !parts[1] ||
    /\s/.test(parts[0]) ||
    /\s/.test(parts[1])
  ) {
    throw new TypeError(`Invalid route specification: ${specification}`);
  }
  const [method, name] = parts;
  if (!httpMethodSet.has(method)) {
    throw new TypeError(`Invalid route method: ${method}`);
  }
  return { method: method as HttpMethod, name };
}

export type RouteDefinition = Readonly<{
  mate: RouteMate;
  rawBody: boolean;
  mates: readonly RouteMateStep[];
  middlewares: readonly RouteMiddlewareStep[];
  handler: RouteHandler;
}>;

export type PreparedRoute = Readonly<{
  mate: RouteMate;
  rawBody: boolean;
  steps: readonly PreparedMateStep[];
  middlewareSteps: readonly RouteMiddlewareStep[];
  handler: RouteHandler;
}>;

export function defineRoute(
  specification: string,
  route: Readonly<{
    rawBody?: boolean;
    mates?: readonly RouteMateStep[];
    middlewares?: readonly RouteMiddlewareStep[];
    handler: RouteHandler;
  }>,
): RouteDefinition {
  const { method, name } = parseRouteSpecification(specification);
  if (!route || typeof route !== "object") {
    throw new TypeError(`Invalid route definition: ${specification}`);
  }
  if ("method" in route || "name" in route) {
    throw new TypeError(`Route definition cannot override method or name: ${specification}`);
  }
  const mate = createRouteMate(method, name);
  if (typeof route.handler !== "function") {
    throw new TypeError(`Invalid route handler: ${name}`);
  }
  if (route.rawBody !== undefined && typeof route.rawBody !== "boolean") {
    throw new TypeError(`Invalid rawBody option: ${name}`);
  }
  const mates = route.mates ?? [];
  for (const step of mates) {
    if (typeof step !== "function") {
      assertMatePatch(step, mate.name);
    }
  }
  return Object.freeze({
    mate,
    rawBody: route.rawBody === true,
    mates: Object.freeze([...mates]),
    middlewares: Object.freeze([...(route.middlewares ?? [])]),
    handler: route.handler,
  });
}
