# Environment Variables and Bindings

The public site reads `.env.standalone`, `.env.container`, or `.env.cloudflare` according to Astro's `--mode`, with existing process variables taking precedence. Platform validates configuration and supplies it to Service; drivers read Workers bindings. See [Deployment](deployment.md) for run modes.

`dev`, `dev:container`, and `dev:cloudflare` start local development suites for their respective targets and adjust local port and sandbox configuration. Corresponding `ops` commands enable the remote proxy. `npm run dev:demo` previews only the theme and does not apply these overrides. Boolean settings accept `true`, `false`, `1`, and `0`; blank strings are treated as unset.

Development suites and maintenance commands also read optional `.env.<mode>.local` overrides on top of `.env.<mode>`. Store remote-development keys such as `OPS_KEY` in this ignored file rather than relying on temporary files. Both `dev:*` and `ops:*` set `NODE_ENV` to `development` after that merge, so the public site does not restrict the request host. Preview and share links both use the first merged `SERVICE_ORIGINS` entry. When unset, that list is `http://localhost:3000,http://localhost:3001`. `ops:*` appends the local public site and Admin origins when they are absent, and the Admin process always calls `http://localhost:3000`. The remote bridge target remains `REMOTE_SERVICE_ORIGIN`, defaulting to the first `SERVICE_ORIGINS` entry from before that addition. `ops:*` refuses to start when that target is the local server.

Relative `DATABASE_FILE`, named database files, `CACHE_DIR`, `TELEMETRY_DUCKDB_PATH`, `S3_DATA_DIR`, and `STORAGE_DIR` resolve from the repository root and do not follow the process working directory. Absolute paths stay unchanged. When the container image contains only the build and not the repository, those relative paths resolve from the working directory.

## Process, HTTP, and Keys

| Name | Default or requirement | Purpose |
| --- | --- | --- |
| `APP_NAME` | `sitenera` | Redis key prefix and session cookie names |
| `SERVICE_DEPLOYMENT` | `standalone` | Selects `standalone` or `container` in Node; Workers is identified by the host |
| `NODE_ENV` | `development` | Application mode: `development`, `production`, or `test` |
| `HOST`, `PORT` | Public site port `3000` | Node development and runtime listen address; Admin development port is `3001` |
| `SITE_HOSTS` | Set when building for Node | Comma-separated public hostnames, including aliases and recovery targets. Astro validates request hosts against this list. Rebuild when adding a hostname. |
| `SERVICE_ORIGINS` | Cloudflare template uses `http://localhost:3000,http://localhost:3001` | Comma-separated allowed origins; Admin uses the first as the public site address |
| `APP_KEY` | At least 32 UTF-8 bytes | Root key for encryption, session digests, and storage read signatures |
| `OPS_KEY` | At least 32 characters | Remote bridge signatures; a valid saved remote OPS key takes precedence |
| `THEME_KEY` | At least 32 characters | Theme editor tickets |
| `THEME_DIR` | `theme-lite` | Theme directory name under `packages` containing `manifest.ts` |
| `THEME_MOCK` | Unset | In development, `1` uses theme mock data and skips the page document cache |
| `NO_COLOR`, `FORCE_COLOR`, `TERM`, `CI` | Process environment | Control Node log colors; `NO_COLOR` takes precedence over forced color |
| `SERVICE_REMOTE_PROXY` | `false` | Forwards database, cache, coordination, queue production, object storage, and email to the remote. When true, installation status returns `ops: true` and Admin shows an OPS mark on the site icon |
| `REMOTE_SERVICE_ORIGIN` | First `SERVICE_ORIGINS` entry | Remote bridge target |
| `SERVICE_ROLE` | `all` | Node role: `all`, `web`, or `worker` |
| `QUEUE_CONSUMER_ENABLED` | Determined by environment and role | Controls queue consumption and heartbeat in applicable Node processes |
| `BACKGROUND_HEARTBEAT_SECONDS` | `60` | Node heartbeat interval; Workers use Cron |
| `WORKER_HEALTH_PORT` | Unset | Enables a health-check port for the background process when set |
| `ADMIN_SKIP_LOGIN` | `false` | Allows the installation status endpoint to issue a session for an active administrator after installation |
| `TRUST_PROXY` | `false` | When trusted, uses the last `X-Forwarded-For` hop; Workers prefer `CF-Connecting-IP` |
| `CLOUDFLARE_API_TOKEN` | Unset | Wrangler authentication for local Cloudflare direct commands |
| `CLOUDFLARE_DEPLOY_ORIGIN` | Required for public Worker deploys | Exact verified public HTTPS origin. Must match the first `SERVICE_ORIGINS` entry. |
| `CLOUDFLARE_CACHE_ZONE_IDS` | Unset | Comma-separated public site zone IDs, including zones for language hosts |
| `CLOUDFLARE_CACHE_PURGE_TOKEN` | Worker secret | Token authorized to purge the configured zones |
| `CLOUDFLARE_DOCUMENT_EDGE_HOSTS` | Unset | Comma-separated Worker-rendered hosts eligible for Cache API document snapshots |

`THEME_DIR` is read by the build, not by theme code. `@theme/*` in `apps/sitenera/tsconfig.json` points at `packages/theme-lite`; the build points `@theme` at the selected directory. See [Remote Bridge](service-bridge.md) for availability and key selection.

## Database

| Name | Default or requirement | Purpose |
| --- | --- | --- |
| `DATABASE_DRIVER` | `sqlite` | Node driver: `sqlite`, `postgres`, or `mysql` |
| `DATABASE_FILE` | `packages/platform/runtime/sqlite/default.sqlite` | SQLite file |
| `DATABASE_URL` | Required for non-SQLite | Postgres or MySQL connection URL |
| `DATABASE_POOL_MAX` | `20` | Connection pool maximum |
| `DATABASE_NAMES` | Unset | Comma-separated additional database names |
| `DATABASE_<NAME>_DRIVER`, `DATABASE_<NAME>_FILE`, `DATABASE_<NAME>_URL`, `DATABASE_<NAME>_POOL_MAX` | Per-database configuration | Named database driver, address, and pool |

Workers use `DB` for the default database and `DB_<NAME>` for additional databases. Use `(await app.database()).db(name)` to open an additional database.

## Cache, Coordination, Queue, and Geolocation

| Name | Default or requirement | Purpose |
| --- | --- | --- |
| `CACHE_DIR` | `packages/platform/runtime/cache` | Standalone file cache directory |
| `CACHE_REDIS_URL` | Required for containers | Redis cache URL; standalone uses Redis when set |
| `COORDINATION_REDIS_URL` | Required for containers | Redis coordination URL; standalone uses in-process coordination when unset |
| `QUEUE_REDIS_URL` | Required for containers and dispatch-only Node processes | Redis queue URL; standalone can use an in-memory queue when consuming in-process |
| `QUEUE_CONCURRENCY` | Memory `16`, Redis `32` | Node queue concurrency |
| `QUEUE_REDIS_CONCURRENCY` | Unset | Overrides Redis queue concurrency; otherwise uses `QUEUE_CONCURRENCY` or the default |
| `QUEUE_REDIS_CONSUMER_KEYS` | All registered queues | Comma-separated queue keys consumed by this Redis worker. Publishing and recovery can use all registered queues |
| `QUEUE_WORKERS_CONCURRENCY` | Unset | Workers process the entire batch concurrently. Set 1–100 to cap concurrency per batch |
| `GEOIP_COUNTRY_DB_PATH`, `GEOIP_CITY_DB_PATH`, `GEOIP_ASN_DB_PATH` | Searches the GeoLite2 data directory by default | Override individual geolocation database paths |

Container Redis requirements apply when the remote proxy is disabled. Workers use `SERVICE_CACHE` and `COORDINATION`. The default producer uses `QUEUE_DEFAULT` or `QUEUE`, and each named queue has its own `QUEUE_<KEY>` binding and consumer. Dead-letter delivery prefers `QUEUE_<KEY>_DLQ` and falls back to `QUEUE_DLQ` or the native consumer policy. Geolocation reads request `cf`.

## Telemetry and Digests

| Name | Default or requirement | Purpose |
| --- | --- | --- |
| `TELEMETRY_DUCKDB_PATH` | `packages/platform/runtime/duckdb/telemetry.duckdb` | Node detail database |
| `TELEMETRY_DUCKDB_MEMORY_LIMIT` | DuckDB default | Container telemetry buffer budget, for example `192MiB` |
| `TELEMETRY_DUCKDB_THREADS` | DuckDB default | Query threads for the container telemetry engine |
| `TELEMETRY_DUCKDB_MAX_TEMP_SIZE` | DuckDB default | Container telemetry temporary-file budget on the database volume, for example `1GiB` |
| `TELEMETRY_ACCOUNT_ID`, `TELEMETRY_API_TOKEN` | Required for Workers queries | Cloudflare SQL API query credentials |
| `CRYPTO_DOMAIN_<NAME>` | At least 32 UTF-8 bytes | Independent domain digest key; `CRYPTO_DOMAIN_ANALYTICS_IDENTITY` is used for analytics visitor digests |

Workers analytics writes also need the `TELEMETRY_SITE_TRAFFIC_V2` binding. Writes remain possible without query credentials. Standalone and container SMTP settings use private `email.account` configuration. Workers use the `EMAIL` binding and `EMAIL_FROM`. [Email](service-email.md)

## Object Storage

| Name | Default or requirement | Purpose |
| --- | --- | --- |
| `STORAGE_DRIVER` | `s3` | Node.js storage driver, `s3` or `filesystem` |
| `STORAGE_DIR` | Required for `filesystem` | Private persistent storage directory, relative to the repository root or absolute |
| `S3_ENDPOINT` | Standalone `http://localhost:3002` | S3 service URL; required for containers |
| `S3_PUBLIC_ENDPOINT` | Same as `S3_ENDPOINT` | Generates signed addresses |
| `S3_BUCKET` | Standalone `default` | Bucket name; required for containers |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Both `S3RVER` on standalone | S3 credentials; required for containers |
| `S3_REGION` | `us-east-1` | S3 region |
| `S3_FORCE_PATH_STYLE` | Enabled | Use path-style addresses |
| `S3_DATA_DIR` | `packages/platform/runtime/s3` | Local `dev:s3` data directory |
| `S3_LOG_REQUESTS` | Disabled | Local S3 request logging |
| `STORAGE_ORIGIN` | Unset | Public file delivery base URL, optionally with a path prefix (such as `https://example.com/storage`); uses the site read endpoint when unset or when Node.js uses filesystem storage |

Container S3 requirements apply with the S3 driver when the remote proxy is disabled. Filesystem uploads use `APP_KEY` and the first `SERVICE_ORIGINS` entry as the browser-facing upload origin. Workers use the `STORAGE` R2 binding for object access and multipart management. Browser uploads also require `S3_ENDPOINT`, `S3_BUCKET`, and the `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` secrets; an unset or blank `S3_REGION` defaults to `auto`. Signing also supports `S3_PUBLIC_ENDPOINT` and `S3_FORCE_PATH_STYLE`. Credentials must refer to the same bucket as the binding. Store local Wrangler credentials in Git-ignored `.env.cloudflare.local` so `.env.cloudflare` settings remain loaded and deployed credentials as Worker secrets. See [Object Storage](service-storage.md).

## Admin and Workers Configuration

Admin reads the corresponding `.env.*` by mode and writes the first `SERVICE_ORIGINS` entry into its build as the public site address. `dev:*` passes that same entry to the Admin process. The `ops:*` Admin process always calls `http://localhost:3000`. `ADMIN_SKIP_LOGIN` is read by the public site and is not an Admin secret.

Cloudflare development, builds, and deployment use `env.cloudflare` in `wrangler.jsonc`. D1, KV, R2, queues, Durable Objects, and Analytics Engine bindings must be declared in that named environment. `CLOUDFLARE_ENV` selects the environment; see [Commands](commands.md) for command-line endpoint behavior.

## Entry Points

- `packages/platform/environment`: configuration reading and validation.
- `apps/sitenera/src/service/scope.ts`: application context configuration and secrets.
- `packages/platform/database`, `cache`, `coordination`, `queue`, `geo`, `storage`, `telemetry`: respective driver configuration.
- `apps/sitenera/scripts/dev`, `apps/sitenera/scripts/maintenance/environment.ts`: development suite and maintenance command environments.
- `wrangler.jsonc`: Workers bindings.

## Publication and archive configuration

| Variable | Use |
| --- | --- |
| `CLOUDFLARE_DOCUMENT_ARCHIVE_HOSTS` | Comma-separated edge-cache hosts that also back up language HTML to the `DOCUMENT_ARCHIVE` Durable Object binding. |
| `CLOUDFLARE_DOCUMENT_VERSION_EPOCH` | Set in the private Wrangler environment's `vars` so the Worker and direct maintenance commands agree. Enables compact version records. Use at most 12 lowercase letters, digits, or hyphens. Copy existing versions before enabling, and bind `DOCUMENT_VERSION_PUBLICATION`. |
| `CLOUDFLARE_STATIC_DOCUMENT_URLS` | Comma-separated canonical HTTPS URLs or an HTTPS origin followed by `/*` for automatic publication of its eligible routes. Requires edge document host configuration and `STORAGE` R2. The scheduled inventory starts the initial build and saves queue the affected routes. Published canonical list pagination uses the active collection release. Filters, search, preview tickets, and pages without a published release use the dynamic route. |
| `CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS` | Subset of the static URLs that can publish one shared HTML representation and resolve visitor consent in the browser. |
| `CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN` | Exact HTTPS origin of the single custom domain in a version-scoped Workers Cache pilot. |
| `CLOUDFLARE_STATIC_DOCUMENT_EDGE_FIRST_URLS` | Comma-separated exact HTTPS URLs or HTTPS origins followed by `/*` for eligible regional SSG documents to serve from the Cache API before reading R2. Requires the Cloudflare zone purge token and zone IDs. Defaults to disabled. |
| `CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING` | Set to the string `true` to enable the returning-visitor loopback on the browser-consent URLs for that origin. Defaults to disabled. |
| `CLOUDFLARE_STATIC_DOCUMENT_HEAD_TTL_MS` | Optional in-memory release pointer TTL from 1 to 5000 milliseconds. Defaults to disabled. Workers Cache pilot fills and explicit cache bypasses read the current pointer. |
| `CLOUDFLARE_STATIC_DOCUMENT_BODY_TTL_MS` | Optional in-memory HTML TTL from 1 to 30000 milliseconds for eligible artifact sizes. Defaults to disabled. |
| `CMS_STATIC_DOCUMENT_URLS` | Comma-separated canonical HTTPS URLs or HTTPS origins ending in `/*` for eligible static publication on standalone Node and containers. |
| `CMS_STATIC_DOCUMENT_DIR` | Absolute private persistent artifact directory. Compose uses `/app/static-documents` and shares the volume among same-host replicas. |
| `CMS_NODE_RENDER_CONCURRENCY` | Per-process Node limit for public GET document renders after cache lookup. Defaults to 1 and accepts 0–64. Set 0 to disable render admission and its queue. |
| `CMS_NODE_RENDER_QUEUE_SIZE` | Number of pending renders allowed per Node process. Defaults to 128 and accepts 0–1,024. Pending requests wait for up to 12 seconds. A full queue or expired wait returns an uncached 503 with `Retry-After: 1`. Set 0 to reject overflow immediately. |
| `CACHE_PUBLICATION_REDIS_URL` | Optional Node Redis destination for public HTML, Payload, routing, release versions, and CMS caches needed to rebuild documents. |
