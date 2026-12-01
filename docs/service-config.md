# Service Configuration

## Description

`app.config()` reads and writes JSON configuration by key. The database is authoritative; individual and batch reads use cache, and lists query the database directly. Configuration bodies are not stored in object storage.

## How It Works

`get` and `getPublic` read and populate the cache on a miss; public reads return only `public` records. `getMany` and `getManyPublic` return records in input order. They read the cache in a batch, then query the database for the misses and write the found rows back, at most 80 keys per query. An empty list does not touch the cache or the database. `getManyPublic` returns only public records, and payment driver keys are always empty. New records default to `private`, and updates retain the existing visibility when omitted. Writes advance the version and update the cache after commit; deletion soft-deletes the database record and updates the cache. Direct table changes do not refresh the cache automatically.

`prepareSet` and `prepareDelete` produce plans that can be committed with other database statements and accept an expected version. Version `0` for `prepareSet` permits only creation or restoration of a deleted record. After a successful batch, pass the corresponding result slice to each plan's `complete`. Cache updates occur after database commit and cannot roll it back. Ordinary `set` and the management update endpoint do not accept a caller-supplied expected version.

Public reads use `GET /_/public/config/get?key=...`; management endpoints are under `/_/admin/config/`. Email accounts, AI provider credentials, and payment driver credentials are never returned by the public endpoint even if marked public. Payment driver settings must be managed through payment settings.

## Example

```ts
const config = await app.config();
const record = await config.get("email.account");
const [account, theme] = await config.getMany(["email.account", "site.theme"]);
await config.set("email.account", { value: account?.value ?? {}, visibility: "private" });
```

## Entry Points

- `packages/service/common/config/service.ts`: configuration, versions, and cache.
- `packages/service/common/config/contracts.ts`: capability interface and commit plans.
- `packages/service/common/config/controller.ts`, `validator.ts`, `route.ts`: public and management endpoints.
- `packages/service/common/config/tables.ts`: configuration table.
