# Service HTTP

## Description

The public site's Astro entry points pass `/_` and `/_/[...path]` to the gateway, which removes the `/_` prefix and passes the request to the Service runtime. In-process calls share the route execution chain but do not perform HTTP body parsing.

## How It Works

Service matches and loads a module from the path, then checks origin and method. A request with an `Origin` must satisfy the allowed-origin configuration; a request without one proceeds. `OPTIONS` on a matched path returns 204. Other requests match the specific method first, then `ANY`; `HEAD` can use `GET` and has no response body. Missing paths return 404 and disallowed methods return 405.

Origin checks belong to the HTTP transport; business authorization remains the responsibility of [middleware](service-middleware.md). The remote bridge uses `POST /_/internal/bridge/exec`; see [Remote Bridge](service-bridge.md) for availability and signatures.

## Example

```ts
const { result, headers } = await runtime.call("GET public.config.get", {
  query: { key: "site.theme" },
});
```

The caller needs an available Service runtime. The configuration key must exist and be public or the route returns 404. Direct calls must specify the registered method; `ANY` must also be explicit.

## Entry Points

- `apps/sitenera/astro.config.mjs`: injects HTTP routes.
- `apps/sitenera/src/service/pages/_/[...path].ts`, `apps/sitenera/src/service/gateway.ts`: HTTP entry and response conversion.
- `packages/service/common/route/http.ts`: route matching, origin checks, and execution.
- `packages/platform/service/origins.ts`: allowed-origin resolution.
