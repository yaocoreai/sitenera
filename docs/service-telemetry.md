# Telemetry

## Description

`app.telemetry()` stores queryable append-only detail records. Site analytics uses it for visit data and stores long-term totals in the application database; see [Site Analytics](service-analytics.md).

## How It Works

Standalone and containers use DuckDB, defaulting to `packages/platform/runtime/duckdb/telemetry.duckdb`; `TELEMETRY_DUCKDB_PATH` sets another path. The file is used with a single writer; connections are reused within a process and closed when idle. Workers use Cloudflare Analytics Engine: writes require the `TELEMETRY_SITE_TRAFFIC_V2` binding, and queries additionally require `TELEMETRY_ACCOUNT_ID` and `TELEMETRY_API_TOKEN`. Queries may be sampled and marked estimated. Without query credentials, writes still work but queries return empty results with a reason.

The container DuckDB service accepts `TELEMETRY_DUCKDB_MEMORY_LIMIT`, `TELEMETRY_DUCKDB_THREADS`, and `TELEMETRY_DUCKDB_MAX_TEMP_SIZE` as optional DuckDB settings. Temporary files use DuckDB's database-adjacent temporary directory on the data volume. The memory limit applies to DuckDB buffers. See [Small container hosts](deployment.md#small-container-hosts) for the Compose override.

A Dataset defines business fields and maps them to driver fields. Queries support count, distinct count, sum, filters, grouping, calendar-day grouping in a specified timezone, ordering, and result limits. Workers adjust count and sum for sampling intervals but do not adjust distinct count the same way. Detail is retained for 90 days: Cloudflare expires it automatically and a maintenance job cleans DuckDB. Changes to field meaning or order require a new Dataset version; queries do not merge old versions.

At minute 15 of each hour, `analytics.rollup` and `chat.activity.rollup` each submit a persistent closeout job. Each schedule submits once per scheduled instant. Consumers use the actual execution time to determine which days can close.

## Notes

Workers bindings belong under `env.cloudflare` in `wrangler.jsonc`; the current configuration binds `site_traffic_v2`. Configure an account-scoped token with `Account Analytics Read` permission as the `TELEMETRY_API_TOKEN` secret. The dataset may not be queryable until its first write; this is different from missing credentials. Detail records are not included in `npm run sync`. `npm run clean -- local:standalone --yes` removes the default DuckDB directory but not separately configured paths. See [Deployment](deployment.md) and [Commands](commands.md).

## Entry Points

- `packages/platform/telemetry`: Dataset, queries, and drivers.
- `packages/service/features/analytics/dataset.ts`: site-visit Dataset.
- `packages/service/features/analytics/background.ts`: analytics rollup and detail maintenance.
- `wrangler.jsonc`: Workers binding configuration.

Workers and DuckDB tables with imported sampling intervals weight count and sum using those intervals. DuckDB writes new points with weight one when the table contains sampling intervals. Distinct counts use values actually present in the sample. Recent detail is retained for 90 days. The hourly analytics and chat closeout jobs dispatch at minute 15 and deduplicate by schedule time. The consumer determines eligible dates at execution time. Chat reports query unsampled, unclosed dates with telemetry and indicate possible incompleteness when retained detail and final totals are both unavailable.
