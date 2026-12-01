# Service Enums

## Description

`app.enum()` reads database-backed enum catalogs and entries and manages catalog settings. Fixed reference data for countries, regions, languages, and currencies is bundled with Admin rather than stored in this enum database; Admin generates time-zone options at runtime.

## How It Works

`list` returns active entries in a catalog and can filter by parent or root entries. `listPublic` returns only `public` catalogs. Individual catalog reads use cache; catalog listings query the database directly. Catalog writes update the cache; direct table edits do not refresh it automatically.

`setCatalog` creates or updates a catalog. New catalogs default to private; supplying `expectedRevision` checks the revision. The service contract and validators define the exact fields and constraints.

## Example

```ts
const enums = await app.enum();
const catalog = await enums.list(key);
await enums.setCatalog({ key, expectedRevision: catalog?.revision });
```

Public reads use `GET /_/public/enum/get`; Admin catalog and entry queries are under `/_/admin/enum/`.

## Entry Points

- `packages/service/common/enum/service.ts`, `contracts.ts`: catalog and entry reads and cache.
- `packages/service/common/enum/validator.ts`, `route.ts`: requests and routes.
- `packages/service/common/enum/tables.ts`: catalog and entry tables.
- `apps/admin/src/enums`: Admin's fixed reference data.
