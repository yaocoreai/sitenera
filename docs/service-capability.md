# Service Capabilities

## Description

Capabilities are asynchronous methods attached to the application context `app`. Business code uses them to access the database, cache, and other services; Platform selects the actual drivers for the environment.

## How It Works

`defineCapability` declares a name and factory, and `defineCapabilities` collects definitions and checks for duplicate names. A capability initializes on its first call: concurrent calls share the in-flight result, successful instances are reused, and failures can be retried on the next call. Factories may call other capabilities; circular dependencies fail. Names must follow the identifier rules; `platform`, `configuration`, `secrets`, and `databases` are reserved.

The application currently registers `database`, `cache`, `coordination`, `geo`, `bot`, `crypto`, `auth`, `config`, `email`, `challenge`, `enum`, `translation`, `queue`, `event`, `schedule`, `storage`, `telemetry`, `ai`, and `payment`. See the [Service index](service.md) for individual capabilities.

## Example

```ts
const cache = await app.cache();
const value = await cache.get(key);
```

To add a capability, register its factory in `packages/service/app/capabilities.ts` and declare the matching method in `AppCapabilityMethods` in `packages/service/common/app/context.ts`. Type checking requires registration and the port to match.

## Entry Points

- `packages/service/common/capability/index.ts`: definitions, lazy loading, and cycle checks.
- `packages/service/app/capabilities.ts`: application capability registration.
- `packages/service/common/app/context.ts`: application context and capability port.
