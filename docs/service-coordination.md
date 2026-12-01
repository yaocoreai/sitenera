# Service Coordination

## Description

`app.coordination()` claims resources for a limited time to coordinate work across execution instances, including the background heartbeat.

## How It Works

`claim(resourceName, ttlMs)` returns `true` on success and `false` while the resource is held. It can be claimed again after expiry. The interface has no renewal or explicit release operation. `diagnostics()` describes only claims and counters observed by the current runtime instance, not cross-instance statistics.

Standalone defaults to process memory and uses Redis when `COORDINATION_REDIS_URL` is configured; containers use Redis and Workers use the `COORDINATION` Durable Object binding. `SERVICE_REMOTE_PROXY` uses remote coordination. Redis keys have the `{APP_NAME}:coordination:` prefix and are isolated from cache keys.

## Example

```ts
const coordination = await app.coordination();
const claimed = await coordination.claim("background:heartbeat", 60_000);
```

Resource names and TTLs are validated at driver entry points. Applications sharing Redis should use different `APP_NAME` values.

## Entry Points

- `packages/platform/coordination/contracts.ts`: coordination interface.
- `packages/platform/coordination/index.ts`: driver selection.
- `packages/platform/coordination/durable-object.ts`: Workers resource claims.
- `apps/sitenera/src/service/background.ts`: heartbeat coordination usage.
