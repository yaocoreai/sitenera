# Service Routes

## Description

Service routes map a method, audience, module, and action to a handler. HTTP and in-process calls use the same route definitions and middleware; routes have no path parameters.

## How It Works

For example, `GET public.config.get` maps to the Service path `/public/config/get`, with an `/_` prefix when accessed through the public-site HTTP gateway. The first route-name segment is the audience, the last is the action, and the middle segments form the module key. `public` is a public audience; `global` is reserved for middleware scope.

`packages/service/app/route-modules.ts` registers module keys and loaders. Once a request matches a module, its routes are loaded and compiled on demand; failed loads are not retained in the cache. HTTP matches the specific method and can fall back to `ANY`. `HEAD` prefers `GET` and returns no body. In-process `call` matches the full method and route name exactly, without falling back to `ANY`, and returns `{ result, headers }` on success.

## Example

The configuration module uses this definition:

```ts
defineRouteModule("config", {
  routes: [defineRoute("GET public.config.get", { handler: getConfig })],
});
```

A new module must also be registered in `packages/service/app/route-modules.ts`. See [HTTP](service-http.md), [Requests](service-request.md), [Responses](service-response.md), and [Middleware](service-middleware.md) for transport and authentication.

## Entry Points

- `packages/service/app/route-modules.ts`: module keys and loaders.
- `packages/service/common/route/definition.ts`, `module.ts`, `match.ts`: route declarations and module and route matching.
- `packages/service/common/route/http.ts`: execution chain for HTTP and in-process calls.
