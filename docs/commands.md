# Maintenance Commands

## Description

`npm run db` manages migrations, seeds, status, and diagnostics; `npm run cache` deletes or clears cache; `npm run warm` rewrites permanent CMS payload cache entries from the database, then reads published paths to store references; `npm run sync` synchronizes databases and files between environments; `npm run clean` cleans by endpoint. See [Deployment](deployment.md) for local development and build commands. `npm run migrate` applies migrations and invalidates public CMS document caches during deployment.

## Endpoints and Confirmation

`db`, `migrate`, `cache`, `warm`, and `clean` use `{place}:{runtime}`: `local` is a development sandbox, `direct` connects from the local machine using the target environment file, and `remote` uses the [remote bridge](service-bridge.md). Runtime is `standalone`, `container`, or `cloudflare`. Commands read the corresponding `.env.<runtime>`; Cloudflare local and direct endpoints use `env.cloudflare` bindings in `wrangler.jsonc`.

For `direct:cloudflare`, the D1, KV, and R2 bindings explicitly connect to remote resources; `local:cloudflare` uses local simulated resources.

A terminal can interactively select missing arguments. Migrations, seeds, cache deletion, payload warming, and cleanup write data: `local` requires interactive confirmation and `remote` requires typing the full endpoint. Non-interactive writes to either require `--yes`. A `direct` endpoint explicitly supplied on the command line executes directly; status and diagnostics do not require confirmation. A command's own confirmation does not replace authorization for production or destructive operations.

## Databases and Synchronization

Installation and theme synchronization use the current `/_setting_` manifest. Add mode preserves existing definitions and values. Replacement can remove omitted fields and modules, but removing a field from a retained module preserves its entries. Incompatible field changes use a separate migration. See [Theme copies and synchronization](cms.md#theme-copies-and-synchronization).

Each module has a row in `cms_modules`. The `fixed_schema_json` column holds field definitions and `properties_json` holds the module’s own values. Entries use `cms_entry_<key>`. References and search use the shared indexes `cms_index_references` and `cms_index_search`. Site fields use Config and translations use property keys.

Run `npm run migrate -- <endpoint>` during deployment. It is equivalent to `db upgrade`. It applies pending database migrations in registry order and then invalidates cached layouts, templates, page content, locale slots, page translations, and rendered pages. The next request rebuilds them from the database. Session and other unrelated caches are retained. If invalidation fails after a migration commits, rerun the same command. Recorded migrations are skipped.

If Cloudflare already uses packed document versions, run `npm run migrate -- remote:cloudflare` through the live Worker OPS bridge. The direct endpoint provides D1 and KV access, while advancing the packed cache generation requires the Worker's `DOCUMENT_VERSION_PUBLICATION` binding.

`status` reports migration and seed registration, not whether business tables are complete. `doctor` checks whether current schema tables and columns exist, but not column types, indexes, or constraints. An existing database may lack tables or columns even with no pending migration; confirm the target and data-retention needs before acting.

`sync` supports only `local:*` and `remote:*`; source and target read their own environment files, and data passes through the local machine. Remote targets default to incremental and local targets to full; non-interactive writes require `--yes`. Incremental sync writes business rows and files that are missing or different on the target, and does not delete extra target data or clear sessions, queue jobs, events, schedule runs, verification challenges, and upload sessions. Full sync writes differing business rows by primary key and, when files are included, every source object. It then deletes rows and files absent from the source within that selection. Identical business rows are not rewritten. A full database sync also clears those runtime tables when `--tables` does not name specific tables. Cache and visit detail are neither copied nor cleared by sync. Execution is rejected when both endpoints use the same database or bucket, or migration records differ.

Before writing, database sync checks that selected tables' current columns can be queried at both ends. It does not validate types, indexes, or constraints and cannot guarantee later execution will succeed. `config_records` can contain private configuration including payment credentials; check the target and contents. Remote-bridge sync requires matching valid `OPS_KEY` values in the command environment and remote, with remote OPS access enabled.

Incremental file sync compares size first. It compares ETags only when both sides have one and the shape matches: both are whole-object ETags, or both are multipart ETags with the same part count. The part count is the integer after the final hyphen, and it is at least 1. The same size with a multipart ETag on one side and a whole-object ETag on the other counts as unchanged, and the body is not read. Full file sync writes every source object. Objects that are written are checked against the listing when the source provides size or ETag, and the actual byte count is checked before completion when size is known. Objects over 32 MiB are uploaded in parts, which requires multipart support at the target; failed writes attempt to abort unfinished multipart uploads. Remote reads stay on the response stream and are passed to that upload in chunks.

## Incremental migrations

Keep the registered `0000_baseline.ts` and existing incrementals. Append the next version. Run `status` from the release source and confirm the target, current version, and pending migrations. After applying them, verify that `currentVersion` is the expected final version, `pendingMigrations` is empty, and `doctor` passes.

```bash
npm run db -- status remote:container
npm run migrate -- remote:container --yes
npm run db -- status remote:container
npm run db -- doctor remote:container
```

Use a maintenance window for changes incompatible with old writers, with a database backup and business writes and workers paused. Keep an appropriate web instance available if using the OPS bridge. Migration invalidation advances the document cache generation so older requests can only refill older keys. The `0003` repair reconciles installations with the older `0001_cms_translation_sources`. If `0004` was interrupted after the old table was removed, rerunning verifies the new object's required schema before recording completion.

## Migration baseline takeover

1. With the old migration chain, bring every retained database to its final version. Verify readable backups of the database and migration registration.
2. Run `npm run db -- rebaseline-prepare <output-directory>` from the old chain. Review the generated `0000_baseline.ts` and `rebaseline.json`. Preparation replays the chain in memory and rejects lost tables, views, triggers, or initial records. Publish the new baseline separately and keep the matching manifest.
3. SQLite and D1 use the embedded schema fingerprint. For MySQL or PostgreSQL, apply the new baseline to a fresh reference database of the same dialect, then run `npm run db -- rebaseline-reference <reference-endpoint> <manifest>` to capture its structure. Verify ordinary columns and explicit indexes. Current manifests support different PostgreSQL schema names on reference and target.
4. From the new release run `npm run db -- rebaseline-check <endpoint> <manifest>`. Stop on an unknown version, checksum mismatch, missing registration, or structural mismatch. After verification and with the old migration runner stopped, run `npm run db -- rebaseline-apply <endpoint> <manifest> --yes`.

Takeover archives the old registration in `database_migration_history` and replaces the active registration with `0000` in the same transaction under the migration lock. It preserves business data. Recheck `status` and `doctor`. Start new incrementals at `0001` and use the same baseline on both sync endpoints. [Implementation](../apps/sitenera/scripts/db/rebaseline.ts)

### Migration locks and recovery

Migrations, seeds, and database scripts share a writer lock. The lock does not protect against old application writes. A concurrent runner is refused even after a legacy expiry timestamp. If release fails or the process was terminated, first verify the original owner and its database statements have stopped. Read `database_migration_lock`, then clear only the confirmed owner's lock before retrying. An empty initial registration or missing registration alongside existing migration artifacts is an error. Check partial DDL, especially on MySQL, before recovery.

`db exec <endpoint> <file>` runs SQL or a TypeScript ORM command array without adding a migration or refreshing caches. For applicable CMS data changes, use `warm` to refresh payload and `migrate` to invalidate rendered documents. Seed files live in `database/seeds/` and follow the migration numbering and command format. Run `example_*.ts` manually through `db exec` when appropriate.

## Examples

```bash
npm run migrate -- direct:standalone
npm run db -- status direct:standalone
npm run db -- doctor local:standalone
npm run db -- migrate remote:cloudflare --yes
npm run cache -- delete remote:container session --yes
npm run warm -- direct:standalone
npm run warm -- remote:cloudflare --yes
npm run clean -- local:standalone --yes
npm run sync -- --source remote:cloudflare --target local:standalone --only database,files --mode full --yes
```

For `sync`, `--only database,files` selects resources and `--mode incremental|full` selects incremental or overwrite. `--tables` takes comma-separated names and applies to both modes. Omitting it or passing `all` syncs every business table, and that full database sync then also clears sessions, queue jobs, events, schedule runs, verification challenges, and upload sessions. Naming specific tables limits the sync to those tables, and full mode does not clear those runtime tables. Check source, target, and mode before execution.

`--structure incremental|full` and `--data incremental|full` rebuild schema or data on their own. On endpoints they accept only a remote source, a local target, and `--only database`. Schema is reconstructed from the source project migrations and CMS models. Incremental structure adds missing tables, ordinary columns and indexes. Full data clears the selected tables before writing source rows; incremental data upserts every source row by primary key, including unchanged rows. Use `--tables table1,table2` to select tables. Omitting `--tables` or passing `all` on this rebuild includes every source table. Runtime tables are written from the source, rather than cleared as they are by endpoint `--mode full`. SQLite commits in one transaction. MySQL DDL commits implicitly.

To copy between two local databases, run `npm run sync -- --source-env source.env --target-env target.env --only database --structure full --data full --yes`. This path does not accept `--mode`. Omitting both `--structure` and `--data` rebuilds the schema and replaces the data. When `--tables` is also omitted, tables present only on the target are dropped. Each file specifies `DATABASE_DRIVER` with `DATABASE_FILE` for SQLite or a loopback `DATABASE_URL` for PostgreSQL and MySQL. Paths resolve from the project root where the command runs. Schema reconstruction uses that project’s migrations.

### Rebuild a local development database

`npm run sync:local -- --yes` can rebuild the local standalone database from the configured remote MySQL source. It pauses this workspace's managed standalone services, saves a SQLite backup in `packages/platform/runtime/sync-backups/`, copies data, clears local cache, checks integrity and foreign keys, and compares each table. If the remote changes during verification the command reports differing tables. On failure it attempts to restore services that were running and keeps the committed local data and the previous backup for inspection.

Structure and data rebuilds verify migration checksums and ordinary columns, excluding generated MySQL index columns. Active migration locks block copying. Partial copies that include migration registration require matching history and checksums. For the legacy `translation_ui_batch` table, SQLite copies require matching source schema definitions, with a full structure and data replacement allowed to replace an existing incompatible table. A full MySQL source rebuild can skip the retired table only after verifying its expected shape and that it is empty. Other modes and explicit table selections do not use that exception.

## Public page warm-up

Pass an absolute site URL to warm rendered public HTML. This mode discovers pages through `robots.txt`, the default `/sitemap.xml`, sitemap indexes, internal links, and published hreflang variants. It follows declared independent language hosts. Internal link discovery skips query strings. Sitemap and hreflang targets retain explicitly published queries.

```bash
npm run warm -- https://www.example.com/ --concurrency 4 --rate 2
```

Concurrency and request rate default to 4 and 2 and accept integers from 1 through 20. Discovery, page requests, and redirect follow-ups share these limits. Progress includes URL and outcome. The final summary groups successes by HTML language, lists failures, and exits with status 1 if any request fails or no page succeeds.

Admin also offers selected-page warm-up and document cache eviction by language. Endpoint-based CLI warm-up below refreshes Payload and reference keys. [Public Payload](cms-payload.md)

## Payload Warm

`warm` rewrites permanent cache entries from the database on every run and does not keep the previous values. The keys are the host, module catalog, theme, templates, injections, consent, site and module SEO, redirect catalog, site-file paths, manifest, entries, page content, page slots, page SEO, and locale SEO. Page content, page slots, page SEO, locale SEO, and entries are stored as empty when the row is gone. A missing host, theme, template, consent record, or site SEO document has its key deleted. The manifest key is also deleted when the manifest is missing or inactive. Rendered page documents stay. Asset, link, and survey references are removed first. Each published path whose entry is still active is then read, and the asset and survey references from that read are written again. References this run does not read stay absent and are loaded from the database on the next read. Each step prints progress as it starts: catalog phases, each record, references, the site config, and each path with its host. `path` requests each supported language; `host` requests only that domain's language. `local` builds its environment the same way as the local development suite: process variables override the environment file, and the sandbox overrides are applied after that. `direct` and `remote` Node endpoints read only the environment file. Local `dev:*` and `ops:*` suites set `NODE_ENV` to development. `direct:cloudflare` and `remote:cloudflare` use production because the deploy script sets the Worker's `NODE_ENV` to production. Development requests only the first independent domain in saved order and does not request alias domains. Every other mode expands each independent domain, and requests an alias domain only at `/`. Each independent domain that is requested also requests `/manifest.webmanifest`. A missing site record, an inactive site, or a site without a published theme does not request those paths. Records that remain in the database are still rewritten, and hosts and records that are gone are cleared as described above. Paths are read one at a time. The current page is still queried by `route_path`. Each module’s ordered membership and its direct-child lists are rebuilt from the database, including empty lists for active parent entries. Filtered results are computed on request. Site config cache is removed and written again from the database on the next read, and it still expires. Translation cache still expires. Script synchronization changes the database and does not update these keys.

## Cleanup Boundaries

`clean local:standalone` removes only the default `sqlite`, `cache`, `duckdb`, and `s3` directories under `packages/platform/runtime`; it does not read custom directory settings. Any target that is a symbolic link causes the whole operation to refuse. Stop running processes first or restart them afterward. Other endpoints use the same cache-clear path as `cache clear` and do not delete external databases, D1, R2, or remote buckets.

## Entry Points

- `apps/sitenera/scripts/db/command.ts`, `apps/sitenera/scripts/db/upgrade.ts`, `apps/sitenera/scripts/cache/command.ts`: database and cache commands.
- `apps/sitenera/scripts/maintenance/plan.ts`, `environment.ts`: endpoints, arguments, and environments.
- `apps/sitenera/scripts/sync/command.ts`, `plan.ts`: synchronization arguments and scope.
- `apps/sitenera/scripts/clean/command.ts`, `local.ts`: cleanup by endpoint.
- `apps/sitenera/scripts/warm/command.ts`, `environment.ts`, `requests.ts`, `run.ts`: rewrites permanent CMS payload cache entries from the database and writes references for published paths.
