import { setScopeMiddlewares } from "./registry.ts";

const registryNames = new Set<string>();

export function defineRouteMiddleware(first: unknown, second?: unknown) {
  if (typeof first === "function") return first;
  if (typeof first === "string" && typeof second === "function") {
    return Object.freeze({ kind: "named-route-middleware" as const, name: first, handler: second });
  }
  throw new TypeError("Invalid route middleware");
}

export function defineRouteMiddlewares(
  middlewares: readonly { name: string; handler: unknown }[] | Readonly<Record<string, unknown>>,
) {
  if (Array.isArray(middlewares)) {
    for (const item of middlewares) registryNames.add(item.name);
    return Object.freeze([...middlewares]);
  }
  if (!middlewares || typeof middlewares !== "object") {
    throw new TypeError("Route middlewares must be an array or an object");
  }
  const named = [];
  for (const [name, handler] of Object.entries(middlewares)) {
    if (typeof handler !== "function") throw new TypeError(`Invalid route middleware: ${name}`);
    registryNames.add(name);
    named.push(Object.freeze({ kind: "named-route-middleware" as const, name, handler }));
  }
  return Object.freeze(named);
}

export function defineRouteScopeMiddlewares(
  _registry: unknown,
  scopes: Readonly<Record<string, readonly unknown[]>>,
) {
  if (!scopes || typeof scopes !== "object") {
    throw new TypeError("Route scope middlewares must be an object");
  }
  const recorded: Record<string, readonly string[]> = {};
  for (const [key, steps] of Object.entries(scopes)) {
    if (!Array.isArray(steps)) throw new TypeError(`Route scope middlewares must be an array: ${key}`);
    recorded[key] = Object.freeze(steps.map((step) => {
      if (typeof step !== "string" || !registryNames.has(step)) {
        throw new TypeError(`Unknown route middleware: ${key} -> ${String(step)}`);
      }
      return step;
    }));
  }
  setScopeMiddlewares(recorded);
  return Object.freeze({ kind: "route-scope-middlewares" as const, scopes: recorded });
}
