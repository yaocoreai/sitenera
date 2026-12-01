# Deployment

## Description

For production Sitenera sites, start with a VPS with 2 vCPUs and 4 GB of RAM, with Nginx handling HTTPS. Run the public site on Node.js directly or in containers, and keep the database, cache, and published HTML local to the origin or in the same data center. Workers deployment instructions cover existing installations.

The public site supports `standalone`, `container`, and Cloudflare builds; the Cloudflare runtime identifier is `workers`. Admin is built and deployed independently, and Cloudflare browsers upload directly to R2 using presigned URLs. See [Environment Variables](environment.md) for configuration and [Commands](commands.md) for migration and synchronization.

## How It Works

Astro reads `.env.<mode>` according to `--mode`, with existing process variables taking precedence. Standalone and container use the Node adapter; Cloudflare uses the Workers adapter, except that development with the remote proxy enabled uses the Node adapter. The public site and Admin are separate artifacts, and Admin accesses data through the public site's HTTP APIs.

| Target | Public site artifact | Admin | Object storage |
| --- | --- | --- | --- |
| `standalone` | `deploy/standalone/sitenera` | `deploy/standalone/admin` | Filesystem or S3, with optional local S3 emulator |
| `container` | `deploy/container/sitenera/dist` | Separate container | Persistent filesystem or external S3 |
| `cloudflare` | `deploy/cloudflare/sitenera` | Separate static asset Worker | R2 with S3 API uploads |

Without the remote proxy, Node can use SQLite, Postgres, or MySQL, while Workers use D1. Containers use Redis for cache, coordination, and queues; Workers use KV, a Durable Object, and Queues respectively. Node's `SERVICE_ROLE` selects `web`, `worker`, or `all`; Workers queue and Cron handlers have separate exports.

The default container deployment runs two Web instances with `SERVICE_ROLE=all`. Both serve HTTP, consume queues, and run the scheduler against shared MySQL and Redis. Set `SERVICE_ROLE=web` for both Web instances when running a separate worker. During release, Nginx drains one Web instance before it is replaced and checks the updated instance before routing traffic to it. The first successful release from the previous three-Web layout stops the retired third container after draining traffic.

The rolling release writes the host Nginx `sitenera_web` upstream under `NGINX_INCLUDE`. Its shared zone lets Nginx workers share passive failure state. When the upstream has multiple peers, one failed attempt suppresses that peer for one second. Docker restarts an exited Web container according to the Compose restart policy.

In the public virtual host's proxy location that uses `proxy_pass http://sitenera_web`, include `deploy/container/nginx/web-failover.conf` by absolute path from the deployed checkout. Replace duplicate directives in that location, then run `nginx -t` and reload. The snippet sets a 350 ms connect timeout and permits at most three upstream attempts within a two-second retry window. Leave `non_idempotent` out of the retry policy so Nginx cannot replay a POST after forwarding it. The existing response read timeout remains in effect.

## Local development

Run `npm ci` and use the [README setup command](../README.md#local-development) to create the environment file and generate `APP_KEY` and `THEME_KEY`. For Container or Cloudflare, substitute the matching example and destination filenames. Run one development suite at a time. Each uses port 3000 for the public site and 3001 for Admin. The local S3 emulator uses port 3002 when enabled.

| Command | Local services and configuration |
| --- | --- |
| `npm run dev` | Reads `.env.standalone` and uses the default local SQLite database. |
| `npm run dev:container` | Reads `.env.container`. Start Redis first. To match the Compose database, set `DATABASE_DRIVER=mysql` and point `DATABASE_URL` to a reachable test MySQL instance. |
| `npm run dev:cloudflare` | Reads `.env.cloudflare` and uses the local bindings from `env.cloudflare` in `wrangler.jsonc`. |

The suite migrates and seeds the selected local database before launching the public site and Admin. The development Container suite runs the Node processes on the host. Use Docker images and Compose to verify the packaged Container deployment. Complete [first-time Admin installation](admin-install.md) on an empty database, then check the public site.

The first `SERVICE_ORIGINS` entry is the public origin that Admin uses. Include the Admin origin in the public site's allowed origins. A corresponding `.env.<mode>.local` file overrides the base file. For alternate ports, start the applications individually with matching origins and ports. The theme-only demo runs independently. [Theme Demo](theme-demo.md)

The `ops`, `ops:container`, and `ops:cloudflare` commands connect to a remote site through the [remote bridge](service-bridge.md). Local Admin calls `http://localhost:3000` and the local stack does not consume queues. The bridge supplies the public storage base. An older bridge uses the deployment file's storage base when it lists the connected site, otherwise assets use the site's storage route.

## Build and run deployment artifacts

For the default Standalone SQLite database, create `.env.standalone` as above and run the local migration before starting the built site. Run the two start commands in separate terminals.

```bash
npm run db -- migrate local:standalone --yes
npm run build:standalone
npm run build:standalone --prefix apps/admin
npm start
npm run start:standalone --prefix apps/admin
```

`npm run pack:container` packs the container release source; `npm run deploy:container` builds the public-site and Admin images on the target machine and rolls them out with `deploy/container/docker-compose.yml`. The Cloudflare public site and Admin use `npm run deploy:cloudflare` and `npm run deploy:cloudflare --prefix apps/admin`, respectively. Before database migration, confirm the target endpoint in [Commands](commands.md).

### Local Docker Desktop validation

Compose persists Redis under `deploy/container/redis/data` by default. Set `REDIS_DIR` to select a different host directory. For a fresh macOS smoke test, use a named MySQL volume so MySQL initializes on the Linux filesystem managed by Docker. Add this override after the base Compose file and use an isolated Compose project name. Supply the base file’s required environment variables, including `MYSQL_DIR`, because Compose interpolates each file before applying the override.

```yaml
services:
  mysql:
    volumes:
      - mysql-local:/var/lib/mysql
volumes:
  mysql-local:
```

### Small container hosts

For a 2-vCPU, 4-GiB deployment, build the images elsewhere and append `deploy/container/compose.2c4g.yml` to the existing Compose file list. It limits the project MySQL buffer pool to 256 MiB, MySQL connections to 48, and the SQL pool in each Web process to eight connections. Each Web process uses a 384-MiB V8 old-generation heap budget. DuckDB uses one query thread and a 192-MiB buffer budget, with up to 1 GiB for temporary files on its writable data volume. Process RSS includes memory outside these internal budgets. Monitor the complete host when co-locating databases or other services.

The override sends publication caching to a separate Redis service with a 384-MiB `maxmemory` budget and `volatile-lru`, while queue, coordination, and general cache keep their existing endpoints. The publication service has persistence disabled. Use a persistent publication Redis instead when the installation requires publication state to survive Redis restarts. Switch all Web processes, workers, and tooling to the same publication Redis in one coordinated cutover.

The [public snapshot budget script](../deploy/container/scripts/public-snapshot-budget.sh) can additionally trim expiring public-page snapshot values. Run it with `--dry-run` first and target the publication service and DB 0 when using the override. The snapshot budget is checked per run and permits transient growth between runs.

## Notes

Cloudflare bindings are in `wrangler.jsonc` under `env.cloudflare` and are not inherited from the top level. The current configuration declares D1, KV, R2, queues, and the coordination Durable Object; Analytics Engine is bound as `TELEMETRY_SITE_TRAFFIC_V2`; SQL queries also require the account ID and a read-only query secret. Check resources, bindings, and Durable Object migration state before deployment.

`deploy:cloudflare` publishes the public site and non-secret R2 S3 API configuration. Configure `APP_KEY`, `THEME_KEY`, `CRYPTO_DOMAIN_*`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `TELEMETRY_API_TOKEN` separately as Worker secrets. `TELEMETRY_ACCOUNT_ID` is published with the public-site configuration. Browsers upload directly to R2 using presigned URLs; bucket CORS allows the Admin origin. Configure custom domains and DNS separately.

The Cloudflare adapter stores local preview variables in `server/.dev.vars` inside the public-site output; this file may contain secrets. The build restricts its permissions to `600`. It is outside the public assets directory and excluded by asset upload rules. Exclude it when sharing or archiving build directories; deployed secrets remain configured as Worker secrets.

In the container, the Admin entry document uses `no-cache`, hashed `/assets/` files are cached for a long time, and a missing Admin asset uses `no-store`. The Cloudflare Admin build writes `_headers` that set only `/index.html` to `no-cache` and `/assets/*` to a long cache. Workers still attach the default `max-age=0, must-revalidate` to static responses that are not listed separately. When a lazy-loaded script fails, the page requests the entry document again with a new query and removes that query before the application script runs. The same entry document is requested again automatically only once. The error page loads with the router module, so retry remains available when a route script is missing, and that retry also uses a new query.

### Build the operation skill package

Run `npm run build:operation` from the repository root with Node.js, project dependencies, and `zip` installed. It generates Admin OpenAPI and packages `operation/generated/admin-openapi.json`, the CLI, configuration templates, and installation instructions into `deploy/operation/sitenera-operation-skill.zip`. The production template uses the first two `SERVICE_ORIGINS` from the process environment for Service and Admin. Development uses ports 3000 and 3001. Both templates leave the Agent token empty. [Installation](operation-install.md)

Build the demo separately with `npm run build:demo` into `deploy/demo/`. Production builds and release packaging exclude Demo and theme mocks and reject marked demo files, including renamed copies. [Theme Demo](theme-demo.md)

### Cloudflare Pages

The product website and bilingual user guides in `packages/theme-sitenera/` build through Theme Demo. From the repository root, install dependencies with `npm ci`, then build, preview, or deploy the site to an existing Pages Direct Upload project.

```sh
npm run build:pages -- theme-sitenera
npm run preview:pages -- theme-sitenera
npm run deploy:pages -- theme-sitenera theme-sitenera main
```

The commands accept a directory under `packages/`. A standalone Astro configuration builds to the package's `dist/`, and a theme with a manifest builds to `deploy/theme-mocks/<theme>/`. Use `--mock` to select Theme Demo explicitly. The build runs the package's `verify.mjs` when present. Preview serves the existing output on port 4388 by default. The deployment arguments identify the package, Pages project, and target branch. Authenticate Wrangler first and use the project's production branch to publish a production deployment.

Set `DEMO_SITE` to the canonical HTTPS origin for a mock build or `SITENERA_SITE_URL` for a standalone site that reads it. The deploy command defaults to the project's `pages.dev` origin. See [Theme Demo](theme-demo.md) and the [product website README](../packages/theme-sitenera/README.md).

### Cloudflare document cache

`npm run deploy:cloudflare -- --dry-run` validates release inputs. For a real public Worker deployment, set `CLOUDFLARE_DEPLOY_ORIGIN` to the exact HTTPS origin verified in Cloudflare. It must match the first `SERVICE_ORIGINS` entry. Set it on the dry run as well to validate the target. The private Wrangler profile supplies the Worker name and bindings. Worker deployment keeps existing dashboard environment variables and applies explicitly supplied updates.

With `CLOUDFLARE_CACHE_ZONE_IDS` and `CLOUDFLARE_CACHE_PURGE_TOKEN`, theme and document writes refresh origin cache before purging matching Cache-Tags in each configured zone. Page and locale edits target their page ID across language URLs. Purge failures report that the content was saved and expose the CDN error. Without both settings, the origin refresh still runs. Existing untagged entries expire normally or can be cleared with the site warm-up operation.

For hosts rendered directly in Workers, `CLOUDFLARE_DOCUMENT_EDGE_HOSTS` enables Cache API snapshots partitioned by host, address, and consent state. Snapshots omit visitor cookies. `X-Sitenera-Edge-Cache: HIT` identifies an edge hit. The site, locale, and page Cache-Tags also apply to this layer. Use `cms_document_cache_miss` logs and `CF-Ray` to distinguish expiry, locale or document generation changes, edge miss, and edge unavailability. KV can retain expired snapshots for up to 60 seconds for diagnosis. They are ineligible for reuse after their validity window.

Container Admin serves the entry document with `no-cache`, long-caches hashed assets, and uses `no-store` for missing assets. Cloudflare emits matching entry and hashed-asset rules. Admin retries a failed lazy-load entry once with a fresh query. The container's `/healthz` checks readiness of the document process. Individual guide requests still authenticate through Service.

Filter Worker observability logs by `event = cms_document_cache_miss`. The miss reason can identify expiry, `locale_generation_changed`, `document_generation_changed`, `edge_miss`, or `edge_unavailable`. Edge unavailability still permits a KV lookup. If a consent-dependent snapshot has expired, diagnosis checks the prior snapshot before replacing it. The logged reason reflects evidence available in that request.

## Local Cloudflare artifact preview

To preview the built Cloudflare artifacts locally, prepare `.env.cloudflare` as described above, then run the migration and both builds. Run the two Wrangler commands in separate terminals. The public Worker uses the generated Wrangler configuration and the same repository-root `.wrangler/state` used by the local D1 migration.

```bash
npm run db -- migrate local:cloudflare --yes
npm run build:cloudflare
npm run build:cloudflare --prefix apps/admin

npm exec -- wrangler dev --config deploy/cloudflare/sitenera/server/wrangler.json --ip 127.0.0.1 --port 3000 --inspector-port 9230 --persist-to "$PWD/.wrangler/state"
npm exec -- wrangler dev --config apps/admin/wrangler.jsonc --ip 127.0.0.1 --port 3001 --inspector-port 9231
```

If the older local state directory under `apps/sitenera/.wrangler/state` contains data you need, back it up before migrating.

On macOS, local Wrangler polls for file changes once a second to avoid exhausting file descriptors. Set `CHOKIDAR_USEPOLLING=0` to use native file notifications. The registry defaults to `.wrangler/registry`. For direct Wrangler commands in a restricted environment, set `WRANGLER_LOG_PATH="$PWD/.wrangler/logs"` and `WRANGLER_REGISTRY_PATH="$PWD/.wrangler/registry"`. When running the public-site and Admin Workers side by side, give each process its own HTTP port and inspector port with `--port` and `--inspector-port`.

## Site-specific release configuration

Keep deployed origins, hostnames, storage addresses, and sender allowlists in private deployment configuration. The `.env.*.example` files provide local defaults. Cloudflare builds and maintenance prefer an ignored repository-root `wrangler.local.jsonc` when present. The checked-in Wrangler bindings use placeholder IDs for local simulation. Direct Cloudflare access and production deploys require the private config. Configure the target's resources there, including `EMAIL_FROM` and the restricted `EMAIL` binding if used. Keep site origins in the process environment or the ignored `.env.cloudflare.local`. Before a production release, verify the Worker bound to the requested hostname.

### Upgrading an existing public Worker

1. In Cloudflare, verify the custom domain or Worker route, active Worker version, and the production D1, KV, R2, queue, and Durable Object bindings. Match the resources and the existing Durable Object migration tags against the private Wrangler profile. A successful public HTTP request cannot identify the bindings.
2. Check database migration status and record a D1 Time Travel bookmark before applying pending migrations. On D1, `0007` adds nullable chat columns, `0008` installs document-version tracking, and `0009` and `0010` add translation publication tables. The MySQL-only object key migration is `0011`. Apply pending migrations before enabling the new Worker and verify `status` and `doctor` afterward. Use the release migration command to refresh document and Payload cache generations as described in [Commands](commands.md).
3. Keep the existing Worker, storage resources, and cache version epoch during the initial cutover. Add the `TRANSLATION_PUBLICATION` binding and apply its class migration if it is pending. New Durable Object classes can prevent rolling back to versions from before the class change. If an automatic code rollback is required, first establish and test a rollback version with the same active class set and bindings. A Worker rollback leaves D1, KV, R2, and Durable Object data in place. [Cloudflare rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) · [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
4. Verify the home page, a localized page, pagination, sitemap, robots, preview, Admin API, and one controlled publish through the queue on the upgraded release. Enable static delivery only after these checks and verify it first on an explicit URL. Preserve old hashed assets across the cutover and prefer the same-origin asset path unless the separate asset deployment is already configured and verified.

For container releases, export `SERVICE_ORIGINS` (first entry is the Admin API origin), `SITE_HOSTS`, `ROLL_SITE_HOST`, and `ROLL_PROJECT` from the private release profile. For an existing installation, use its current Compose project name and upstream configuration. The default source archive is `sitenera-source.tar.gz`. Set `SOURCE_ARCHIVE_NAME` consistently when keeping another name and `RELEASE_NODE_BIN` if the release host needs a custom Node path. `ROLL_HEALTH_PATH` defaults to `/` and must return HTTP 200 at the selected host. `pack-admin.sh` requires `SERVICE_ORIGINS` and the Docker build accepts it as a build argument. Publishing verifies the prebuilt Admin archive against both the source digest and the configured first Service origin. The browser release probe defaults to the first Service origin, accepts `RELEASE_PUBLIC_ORIGIN` for a different public HTTPS host, and can probe `RELEASE_PROBE_PATH` when configured.

`npm run sync:cloudflare-cutover` requires explicit `CUTOVER_SOURCE_ORIGIN`, `CUTOVER_TARGET_ORIGIN`, `CUTOVER_WORKER_NAME`, `CUTOVER_D1_ID`, and `CUTOVER_R2_BUCKET` for target checks. Its existing read-only and explicit write confirmations still apply.

## Entry Points

- `apps/sitenera/astro.config.mjs`, `package.json`: build targets and commands.
- `deploy/container/docker-compose.yml`, `deploy/container/sitenera/Dockerfile`: container orchestration and the public-site image.
- `deploy/container/scripts/release.sh`: container source packaging and target-machine release.
- `wrangler.jsonc`: Workers bindings and direct upload.
- `apps/sitenera/src/service/workers-entry.ts`: Workers queue and scheduled entry points.
- `apps/admin/package.json`, `apps/admin/wrangler.jsonc`: Admin build and deployment.
- `deploy/container/admin/default.conf.template`: cache policy for the Admin container entry and static assets.

## Static public documents pilot

Cloudflare Workers enables selected canonical HTTPS URLs through `CLOUDFLARE_STATIC_DOCUMENT_URLS`. The host must use `CLOUDFLARE_DOCUMENT_EDGE_HOSTS` and the private `STORAGE` R2 bucket. After a supported page save, the warm job builds a release, checks the page version, and switches the active pointer conditionally. The previous release keeps serving during generation. Preview tickets, fragment requests, and query strings use normal routing. The pilot covers writes that already schedule HTML warming.

For eligible regional static documents, `CLOUDFLARE_STATIC_DOCUMENT_EDGE_FIRST_URLS` uses the Cache API before reading R2. Set it to an HTTPS origin followed by `/*` for site-wide coverage, or list exact URLs for a limited rollout. URLs must also match `CLOUDFLARE_STATIC_DOCUMENT_URLS`. Configure `CLOUDFLARE_CACHE_ZONE_IDS` and `CLOUDFLARE_CACHE_PURGE_TOKEN`. Entries are keyed by region mode and encoding, with a 30-second TTL. Publishing, retiring, or switching the release purges all variants for that URL by tag. Use `remote:cloudflare` for changes to these releases so the Worker can purge the edge responses. A failed purge leaves the release pending for retry.

`CLOUDFLARE_STATIC_BROWSER_CONSENT_URLS` lets eligible URLs publish one HTML body and resolve consent in the browser. Workers Cache can serve these shared documents before executing the Worker. In the private profile, enable version-scoped caching for the Worker, bind exactly one custom domain, disable `workers_dev` and public preview URLs, and set `CLOUDFLARE_STATIC_WORKERS_CACHE_ORIGIN` to that domain's HTTPS origin. `CLOUDFLARE_STATIC_WORKERS_CACHE_RETURNING=true` additionally lets requests carrying only the recognized consent and analytics cookies share a loopback cache entry. Explicit cache bypasses use the current release pointer. The loopback returns a bodyless 304 when a visitor's ETag matches the selected document.

On the pilot host, check `CF-Cache-Status` for an anonymous document and `X-Sitenera-Static-Loopback-Cache` for an eligible returning request. `X-Sitenera-Static-Document` reports the application delivery path. Verify the changed body after publishing and after retiring a route. Keep requests from each Cloudflare location together when calculating latency and hit rates. Use Worker and R2 metrics for request counts and storage reads. With Workers Cache enabled, include requests to static assets and charged loopback invocations in the request budget. [Cloudflare Workers Cache](https://developers.cloudflare.com/workers/cache/) · [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)

Standalone and containers use `CMS_STATIC_DOCUMENT_URLS` and a private persistent `CMS_STATIC_DOCUMENT_DIR`. Compose replicas on the same host share the volume. Use `SERVICE_ROLE=all` for the replica that consumes jobs and renders in-process. Multi-host deployments need shared storage that supports locking and atomic rename.

```sh
npm run cache:static -- status local:cloudflare https://example.test/ja-jp
npm run cache:static -- rollback local:cloudflare https://example.test/ja-jp --yes
npm run cache:static -- disable local:cloudflare https://example.test/ja-jp --yes
npm run cache:static -- restore local:cloudflare https://example.test/ja-jp --yes
node --env-file=.env.standalone ./deploy/standalone/sitenera/server/static-documents.mjs status https://example.test/ja-jp
docker compose exec web node ./dist/server/static-documents.mjs rollback https://example.test/ja-jp --yes
```

Confirm the Worker bound to the hostname before using `direct:cloudflare`. Disable static delivery before removing, moving, or restricting a page or replacing theme assets. Retain assets referenced by current and previous releases. Rollback switches the HTML artifact while retaining current CMS content. Restore reactivates the preceding artifact or waits for the next warm job if none existed.

New releases publish gzip variants when compression is worthwhile. Worker edge cache keys include version, consent, and encoding. A matching conditional request can return 304 using pointer metadata without reopening the HTML artifact. Older releases still use their available artifacts.

Node can isolate publication data from the general cache via `CACHE_PUBLICATION_REDIS_URL`. Prefer a separate persistent instance when publication data must survive a general cache instance failure. Coordinate changes across web, workers, and tooling during maintenance.
