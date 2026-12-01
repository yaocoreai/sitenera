# Service Context

## Description

Service separates reusable application resources from per-request state: `app` holds the platform, configuration, secrets, and capabilities; `ctx` holds the current request, response, and middleware state.

## How It Works

`apps/sitenera/src/service/scope.ts` creates an application context from the host environment, passing `platform`, `configuration`, `secrets`, and registered capabilities to `createAppContext`. `platform.deployment` identifies `standalone`, `container`, or `workers`. Without injected databases, a context can be reused for the same host environment object and deployment mode; explicit database injection creates a separate context. Database, cache, and other capabilities initialize on demand; see [Capabilities](service-capability.md).

Query, body, files, headers, and cancellation signal belong to the current `ctx`. Authentication middleware puts the principal in `ctx.state.auth`; handlers can call `requirePrincipal(ctx, realm)`. Credential caches can lag behind database user information. Controllers parse requests and call business use cases, which need not depend on an HTTP context.

## Example

```ts
const cache = await ctx.app.cache();
const value = await cache.get(key);
return ctx.json(value);
```

## Entry Points

- `packages/service/common/app/context.ts`: application context and capability port.
- `apps/sitenera/src/service/scope.ts`: context creation and reuse.
- `packages/platform/service/host.ts`: runtime environment detection.
- `packages/service/common/route/controller.ts`: request context and result types.
