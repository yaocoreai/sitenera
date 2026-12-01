import type { PreparedRoute } from "./definition.ts";

export type CompiledRoutes = Readonly<{
  exact: ReadonlyMap<string, readonly PreparedRoute[]>;
  byName: ReadonlyMap<string, readonly PreparedRoute[]>;
}>;

export function compileRoutes(routes: readonly PreparedRoute[]): CompiledRoutes {
  const exact = new Map<string, PreparedRoute[]>();
  const byName = new Map<string, PreparedRoute[]>();
  const identities = new Set<string>();
  for (const route of routes) {
    const identity = `${route.mate.method} ${route.mate.path}`;
    if (identities.has(identity)) throw new TypeError(`Duplicate route: ${identity}`);
    identities.add(identity);
    const named = byName.get(route.mate.name) ?? [];
    named.push(route);
    byName.set(route.mate.name, named);
    const current = exact.get(route.mate.path) ?? [];
    current.push(route);
    exact.set(route.mate.path, current);
  }
  return Object.freeze({
    exact: new Map([...exact].map(([path, group]) => [path, Object.freeze(group)])),
    byName: new Map([...byName].map(([name, group]) => [name, Object.freeze(group)])),
  });
}

export function matchRoutes(path: string, compiled: CompiledRoutes): readonly PreparedRoute[] {
  return compiled.exact.get(normalizePath(path)) ?? [];
}

function normalizePath(path: string) {
  if (!path.startsWith("/")) return `/${path}`;
  return path.length > 1 ? path.replace(/\/+$/, "") : "/";
}
