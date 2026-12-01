import type { Catalog, CatalogRoute } from "./catalog.ts";

const methodOrder = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const audienceOrder = ["public", "admin", "guest", "member", "internal"];

export type OverviewModule = Readonly<{
  name: string;
  routes: number;
  withSchema: number;
  auth: number;
}>;

export type Overview = Readonly<{
  selected: string | null;
  routes: number;
  modules: number;
  withSchema: number;
  auth: number;
  dynamic: number;
  codes: number;
  methods: readonly { method: string; count: number }[];
  audiences: readonly { audience: string; count: number }[];
  index: readonly OverviewModule[];
}>;

export function overviewMarkdown(overview: Overview) {
  const scope = overview.selected ? [`- **Module:** ${overview.selected}`] : [`- **Modules:** ${overview.modules}`];
  return [
    `- **Routes:** ${overview.routes}`,
    ...scope,
    `- **With schema:** ${overview.withSchema}`,
    `- **Auth:** ${overview.auth}`,
    `- **Runtime codes:** ${overview.dynamic}`,
    `- **Error codes:** ${overview.codes}`,
    "",
    "### Methods",
    "",
    ...overview.methods.map((item) => `- **${item.method}:** ${item.count}`),
    "",
    "### Audiences",
    "",
    ...overview.audiences.map((item) => `- **${item.audience}:** ${item.count}`),
  ].join("\n");
}

export function buildOverview(catalog: Catalog, selected?: string): Overview {
  const routes = selected ? catalog.routes.filter((route) => route.mate.module === selected) : catalog.routes;
  return {
    selected: selected ?? null,
    ...summarize(routes),
    modules: new Set(catalog.routes.map((route) => route.mate.module)).size,
    index: moduleIndex(catalog.routes),
  };
}

function summarize(routes: readonly CatalogRoute[]) {
  const methods = new Map<string, number>();
  const audiences = new Map<string, number>();
  const codes = new Set<string>();
  let withSchema = 0;
  let auth = 0;
  let dynamic = 0;
  for (const route of routes) {
    methods.set(route.mate.method, (methods.get(route.mate.method) ?? 0) + 1);
    audiences.set(route.mate.audience, (audiences.get(route.mate.audience) ?? 0) + 1);
    if (route.schemas.length) withSchema += 1;
    if (route.middlewares.some((name) => name.endsWith("-auth"))) auth += 1;
    if (route.failures.some((failure) => failure.dynamic && !failure.code)) dynamic += 1;
    for (const failure of route.failures) if (failure.code) codes.add(failure.code);
  }
  return {
    routes: routes.length,
    withSchema,
    auth,
    dynamic,
    codes: codes.size,
    methods: ordered(methods, methodOrder).map(([method, count]) => ({ method, count })),
    audiences: ordered(audiences, audienceOrder).map(([audience, count]) => ({ audience, count })),
  };
}

function moduleIndex(routes: readonly CatalogRoute[]) {
  const modules = new Map<string, { routes: number; withSchema: number; auth: number }>();
  for (const route of routes) {
    const current = modules.get(route.mate.module) ?? { routes: 0, withSchema: 0, auth: 0 };
    current.routes += 1;
    if (route.schemas.length) current.withSchema += 1;
    if (route.middlewares.some((name) => name.endsWith("-auth"))) current.auth += 1;
    modules.set(route.mate.module, current);
  }
  return [...modules.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, counts]) => ({ name, ...counts }));
}

function ordered(counts: ReadonlyMap<string, number>, preferred: readonly string[]) {
  const names = [...counts.keys()].sort((left, right) => {
    const leftIndex = preferred.indexOf(left);
    const rightIndex = preferred.indexOf(right);
    if (leftIndex === -1 && rightIndex === -1) return left.localeCompare(right);
    if (leftIndex === -1) return 1;
    if (rightIndex === -1) return -1;
    return leftIndex - rightIndex;
  });
  return names.map((name) => [name, counts.get(name) ?? 0] as const);
}
