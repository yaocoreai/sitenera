# Service Database

## Description

`app.database()` opens the default database, and `db(name)` opens a configured additional database. Business code uses a common prepared-statement and batch interface; Platform selects the driver for the runtime.

## How It Works

Standalone and containers support SQLite, Postgres, and MySQL; Workers use D1. `SERVICE_REMOTE_PROXY` routes database access remotely. See [Environment Variables](environment.md) for connection settings, named databases, and default paths. Connections are reused after the application opens them; business requests do not close application-owned databases.

The interface provides `prepare`, `bind`, `first`, `all`, `run`, and `batch`. `batch` collects statements before executing them together to follow the D1 contract; `paginate` places count and page queries in one batch. Constraint conflicts use database error types. Each business context maintains its own `tables.ts`; `database/schema.ts` assembles the complete schema for migrations, seeds, synchronization, and tests, while the production entry point does not load the complete graph. See [Commands](commands.md) for migration and synchronization endpoints.

## Example

```ts
import { orm } from "@platform/database/builder.ts";

const database = await app.database();
const db = orm(database);
const row = await db.table("config_records").select("key").where("key", key).first();
const archive = database.db("archive");
```

`archive` must be configured first; `database.names` lists additional databases only, excluding the default.

## Notes

D1 syntax and behavior are the reference for shared SQL. Integers bound as JavaScript numbers use the safe integer range. Exact integers outside that range are outside this contract.

A batch is not an interactive transaction in which later statements can be decided from intermediate reads. MySQL may implicitly commit table creation and alteration, so migration failure rollback boundaries differ from other drivers.

## Service table definitions

Each Service module declares its current tables with `schema.define`. Return the columns, indexes and constraints from the callback so that `db.table(memberAccountTable)` can infer field types. The `database/schema.ts` registry combines modules with `schema.catalog` and checks for name collisions. Versioned migrations use `schema.create` and `schema.alter` to preserve the schema at each version.

## TypeScript migrations

Add `NNNN_name.ts` under `database/migrations/` using the next four-digit version. Use the same filename convention under `database/seeds/` for seed modules. Seeds have their own version sequence. This example updates redirects matching a specific path.

```ts
import { db } from "@platform/database/builder.ts";

export default [
  db.table("cms_route_redirects").where("from_path", "/old-catalog").update({ status_code: 301 }),
];
```

Migration steps execute in array order. Use `schema.create(name, t => { ... })` to create tables, `schema.alter` to add columns, and `schema.drop` to remove tables. Seeds use the same `db.table()` builder. Checksums cover the generated statements and bound values. Add subsequent changes in a new version.

A functional migration can export `async function migrate(database)` to inspect existing state and build ORM statements. Use `insertFrom` for copying query results within the database. Prepared statements and version registration commit together where the database supports it. Functional migrations are checksummed by file content. With implicitly committed MySQL DDL, a retry must inspect partial completion before continuing.

### Rebaseline workflow

A database rebaseline consolidates incrementals into a new `0000_baseline.ts`. Prepare with the old, fully applied chain and validate the target's migration history and schema before taking over with the new baseline. The takeover archives old registration records and preserves business data. SQLite and D1 use the embedded SQLite fingerprint. PostgreSQL and MySQL require a fresh same-dialect reference database. See [Commands](commands.md#migration-baseline-takeover) and [rebaseline implementation](../apps/sitenera/scripts/db/rebaseline.ts).

## Entry Points

- `packages/service/common/database/capability.ts`, `open.ts`: database opening and reuse.
- `packages/platform/database/index.ts`: driver selection.
- `packages/platform/database/builder.ts`, `packages/platform/database/error.ts`: pagination and constraint errors.
- `database/schema.ts`, `database/migrations`: complete schema and migrations.
