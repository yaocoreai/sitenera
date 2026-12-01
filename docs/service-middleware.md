# Service Middleware

## Description

Middleware wraps route handlers for request-level concerns such as authentication. Middleware can be registered by name or attached to a module or route as a function.

## How It Works

After a route matches, middleware runs from outermost to innermost in global scope, audience scope, module, and route order, followed by the handler. Middleware calls `next()` to continue. `global` is a scope rather than an audience; an audience scope matches the first segment of the route name.

Currently `admin` has Agent and administrator authentication in that order, while `guest` and `member` have their own authentication. `global` and `public` have no scoped middleware by default. Public routes may declare authentication individually. The principal is stored in `ctx.state.auth`, and handlers can read it through `requirePrincipal(ctx, realm)`. See [Authentication](service-auth.md) for credentials and sessions.

Origin checks belong to the [HTTP transport](service-http.md), independently of business middleware.

## Example

```ts
export const appMiddlewares = defineRouteMiddlewares({
  trace: defineRouteMiddleware(async (_ctx, next) => next()),
});
export const appScopeMiddlewares = defineRouteScopeMiddlewares(appMiddlewares, {
  global: ["trace"],
  public: [],
});
```

This illustrates registration; the entry point below contains the application's actual configuration.

## Entry Points

- `packages/service/app/middlewares.ts`: named middleware and scope registration.
- `packages/service/common/route/middleware.ts`: middleware definitions.
- `packages/service/common/route/http.ts`: execution-chain composition.
- `packages/service/common/auth/principal.ts`: authenticated principal access.
