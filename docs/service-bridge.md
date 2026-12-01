# Service Remote Bridge

## Description

The remote bridge executes signed capability calls remotely through `POST /_/internal/bridge/exec`. With `SERVICE_REMOTE_PROXY` enabled, local database, cache, coordination, queue production, object storage, and email drivers use the bridge; geolocation remains local.

## How It Works

Remote drivers package calls as a capability name and sequential steps. Database statements carry SQL and parameters; object bytes use a binary body with metadata in request headers. The remote runtime opens the capability and returns a result or error, which the caller reconstructs. The queue bridge permits only `send` and `sendBatch`; a remote-proxy process does not start consumers.

Requests use `OPS_KEY` to sign the method, path, timestamp, nonce, body digest, and binary metadata. The remote side verifies the time window, signature, and digest and uses coordination to prevent nonce replay. Multiple processes need a shared coordination backend. The bridge returns 404 if the remote itself uses a remote proxy, a verification key is unavailable, or OPS access is closed.

After an administrator exists remotely, OPS access must be enabled in Admin. A valid configured OPS key takes precedence over environment `OPS_KEY`. Before initial installation, bridge initialization is allowed when no administrator exists or required tables do not yet exist. The target comes from `REMOTE_SERVICE_ORIGIN`, defaulting to the first `SERVICE_ORIGINS` entry.

## Example

```ts
const cache = await app.cache();
const value = await cache.get("example");
```

With `SERVICE_REMOTE_PROXY=true`, the remote driver executes the call remotely. See [Commands](commands.md) for maintenance-tool endpoints.

## Notes

The OPS key appears only in its generation response; reading credentials returns a mask. Remote database constraint errors and Service failures are reconstructed at the caller so business code can use the same error handling.

## Entry Points

- `packages/service/common/bridge/route.ts`, `middleware.ts`: route, signature verification, and replay prevention.
- `packages/service/common/bridge/service.ts`, `outbound.ts`: executing and sending calls.
- `packages/service/features/admin/ops-access.ts`: OPS access and verification-key selection.
- `packages/platform/remote`: shared remote-driver configuration.
- `packages/platform/database/remote.ts`, `packages/platform/storage/remote.ts`: remote-driver examples.
