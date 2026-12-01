import {
  defineRouteMiddlewares,
  emptyRouteScopeMiddlewares,
  isRouteScopeMiddlewares,
  type NamedRouteMiddleware,
  type RouteScopeMiddlewares,
} from "../route/middleware.ts";
import {
  defineRouteModules,
  type RouteModuleEntry,
} from "../route/module.ts";

export type ServiceApplication = Readonly<{
  modules: readonly RouteModuleEntry[];
  middleware: readonly NamedRouteMiddleware[];
  scopes: RouteScopeMiddlewares;
}>;

export function defineServiceApplication(
  application: Readonly<{
    modules: readonly RouteModuleEntry[];
    middleware?: readonly NamedRouteMiddleware[];
    scopes?: RouteScopeMiddlewares;
  }>,
): ServiceApplication {
  const modules = defineRouteModules(application.modules);
  const middleware = defineRouteMiddlewares(application.middleware ?? []);
  const scopes = application.scopes ?? emptyRouteScopeMiddlewares;
  if (!isRouteScopeMiddlewares(scopes)) {
    throw new TypeError("Invalid route scope middlewares");
  }
  for (const item of middleware) {
    if (scopes.keys.includes(item.name)) {
      throw new TypeError(`Scope middleware key cannot be a named middleware: ${item.name}`);
    }
  }
  return Object.freeze({
    modules,
    middleware,
    scopes,
  });
}
