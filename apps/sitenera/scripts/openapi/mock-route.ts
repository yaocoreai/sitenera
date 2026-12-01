import { createRouteMate, httpMethods, type HttpMethod } from "@service/common/route/mate.ts";
import {
  callerRouteFile,
  middlewareLabel,
  noteStub,
  rememberRoute,
} from "./registry.ts";

const methods = new Set<string>(httpMethods);

export { noteStub };

export function defineRoute(
  specification: string,
  route: Readonly<{
    rawBody?: boolean;
    mates?: readonly unknown[];
    middlewares?: readonly unknown[];
    handler: (...args: never[]) => unknown;
  }>,
) {
  if (typeof specification !== "string") throw new TypeError("Invalid route specification");
  const parts = specification.split(" ");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new TypeError(`Invalid route specification: ${specification}`);
  }
  const [method, name] = parts;
  if (!methods.has(method)) throw new TypeError(`Invalid route method: ${method}`);
  if (!route || typeof route.handler !== "function") {
    throw new TypeError(`Invalid route handler: ${name}`);
  }
  if (route.rawBody !== undefined && typeof route.rawBody !== "boolean") {
    throw new TypeError(`Invalid rawBody option: ${name}`);
  }
  const mate = createRouteMate(method as HttpMethod, name);
  const middlewares = Object.freeze([...(route.middlewares ?? [])]);
  const defined = Object.freeze({
    mate,
    rawBody: route.rawBody === true,
    mates: Object.freeze([...(route.mates ?? [])]),
    middlewares,
    handler: route.handler,
  });
  rememberRoute(defined, {
    mate,
    rawBody: defined.rawBody,
    routeMiddlewareNames: middlewares.map(middlewareLabel),
    moduleMiddlewareNames: [],
    routeFile: callerRouteFile(),
    handlerName: route.handler.name,
    parameters: [],
    failures: [],
    successes: [],
    headers: [],
    requestHeaders: [],
  });
  return defined;
}
