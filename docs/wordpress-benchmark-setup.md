# Reproduce the WordPress benchmark

The isolated benchmark runs WordPress, MariaDB, Redis, and Nginx. See the [report](wordpress-benchmark-report.md) for measurements and [scripts](../scripts/benchmarks/wordpress/) for the workload.

## Start the environment

Use Docker Engine with Compose v2, Bash, Python 3.10+, curl, and shasum. The original run used ARM64. Confirm the pinned image digests support the host architecture. If images change, record the version changes. Start the baseline in a new Compose project with empty volumes and reserve ports 18765 and 18766.

```sh
cd scripts/benchmarks/wordpress
export COMPOSE_PROJECT_NAME=wordpress-bench-replay
./prepare.sh
docker compose config -q
docker compose up -d
docker compose ps
```

The preparation script downloads and verifies WP-CLI 2.12.0, Elementor 4.4.2, Polylang 3.9.2, Redis Object Cache 3.0.2, and the WordPress 7.1.5 Simplified Chinese language pack. It mounts the downloads read-only. HTTP binds to loopback. MariaDB and Redis stay on the Compose network. Cold samples flush the Compose project's dedicated Redis database. Stop the project with `docker compose stop` to retain volumes for inspection.

## Run the samples

```sh
./run.sh
python3 sample.py polylang redis-warm /elementor/ /zh/elementor-zh/
./wp redis status
```

The baseline installs WordPress, loads the measurement plugin, and adds the native block page, static Elementor pages with 8 and 40 components, and corresponding Chinese translations. It samples no Redis, cold Redis, and warmed Redis before measuring Nginx page caching. The baseline run rewrites `results.jsonl` and expects 32 groups from 202 samples. Run the optional sampler on the completed baseline.

Keep the environment free of other traffic during these commands.

```sh
bash extended.sh > extended.jsonl
python3 extended.py opcache-on /elementor/ /elementor-large/ >> extended.jsonl
bash query.sh > query.jsonl
python3 assets.py > assets.jsonl
python3 matrix.py
```

The extended run measures gzip, Elementor element caching, and OPcache. It restores settings on exit. The query run compares reading metadata per row with prefetching metadata for 1, 10, and 40 records. The asset run measures jQuery and Elementor CSS with gzip and conditional requests. The combined HTML matrix expects 64 groups and 320 samples, with assets kept in `assets.jsonl`.

For query plans, confirm the page IDs in [query-plan.sql](../scripts/benchmarks/wordpress/query-plan.sql) match the current fixture.

```sh
docker compose exec -T db sh -c \
  'MYSQL_PWD="$MARIADB_PASSWORD" mariadb -u"$MARIADB_USER" "$MARIADB_DATABASE"' \
  < query-plan.sql > query-plan.tsv
```

## Check request paths and measurements

- Port 18765 goes directly to WordPress. Port 18766 goes through Nginx. Page caching applies to the two designated anonymous Elementor paths.
- `X-Bench` reports SQL, PHP, object cache data, and the page ID. Send `X-Bench-Trace: 1` to the origin to include SQL verbs, table names, and component classifications.
- `X-Bench-OPcache` records the Web PHP setting. CLI PHP can use a different configuration.
- `X-Page-Cache` records MISS, HIT, or BYPASS. `X-Origin-Metrics` is provided on a MISS.
- Request the same Nginx path twice without cookies, authorization, or a query string. An empty cache should transition from MISS to HIT. Wait for expiry or recreate only the isolated proxy to check a cold page-cache sample.

If paths return 404, check `./wp rewrite list`, the container's rewrite file, and the configured Polylang locales. If counters differ unexpectedly, verify Redis drop-in state and isolate background traffic. Preserve raw timings and compare SQL counts, Redis commands, bytes, and request duration independently.
