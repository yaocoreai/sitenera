# Service Cache

## Description

`app.cache()` provides a string cache with read, write, delete, and key-listing operations. Service and public page documents share the platform cache capability; business databases remain authoritative for persistent data.

## How It Works

Standalone defaults to file cache and uses Redis when `CACHE_REDIS_URL` is configured; containers use Redis and Workers use the `SERVICE_CACHE` KV binding. `SERVICE_REMOTE_PROXY` routes cache operations remotely. Redis keys use the `{APP_NAME}:cache:` prefix, isolated from coordination and queues. See [Environment Variables](environment.md).

`get` reads one key. `getMany` reads keys in input order. Redis uses `MGET`. The remote cache fetches every key in one call. KV reads up to 20 keys concurrently. File cache reads keys concurrently. An empty list does not touch the backend.

`put` accepts an `expirationTtl` in seconds. Management routes list, read, delete, and clear entries; clearing Redis affects only the current cache prefix. File-cache listings cannot list old files without key records until rewritten, and expired entries are excluded.

Listing and clearing reject symbolic-link shard directories. Listing also rejects symbolic links with cache filenames; clearing deletes the link itself without following its target. Clearing may have deleted files in other shards before encountering an error.

## Example

```ts
const cache = await app.cache();
await cache.put(key, value, { expirationTtl: 300 });
const stored = await cache.get(key);
await cache.delete(key);
```

Management endpoints are under `/_/admin/cache/`; see [Commands](commands.md) for command-line maintenance.

## Entry Points

- `packages/platform/cache/contracts.ts`: cache interface.
- `packages/service/common/cache/route.ts`: management routes.
- `packages/platform/cache/index.ts`: driver selection.
- `packages/platform/cache`: file, Redis, KV, and remote implementations.
