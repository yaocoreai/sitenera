# WordPress, Elementor, and Polylang benchmark

Measured November 28, 2026 on Docker Desktop with Linux ARM64 containers and serialized requests. There were 64 groups, 320 anonymous HTML samples, and 6 asset requests. See the [reproduction guide](wordpress-benchmark-setup.md).

WordPress 7.1.5 used Elementor 4.4.2, Polylang 3.9.2, and Redis Object Cache 3.0.2. The environment ran PHP 8.3.37 with Apache, MariaDB 11.4.13, Redis 7.4.12 with Predis 2.4.1, and Nginx 1.29.7. Each locale had a block page and Elementor pages with 8 or 40 static title and body components.

## Query and object cache counts

| Page and enabled plugins | SQL without Redis | Cold Redis SQL / commands | Warm Redis SQL / commands |
| --- | ---: | ---: | ---: |
| Native block page | 20 | 20 / 88 | 0 / 47 |
| Same block page with Elementor enabled | 66 | 67 / 201 | 1 / 67 |
| Monolingual Elementor page | 83 | 84 / 231 | 3 / 73 |
| Bilingual block page | 75 | 77 / 252 | 1 / 76 |
| Bilingual Elementor page | 92 | 94 / 282 | 3 / 82 |

The two locales had matching query and command counts for equivalent pages. The three remaining warm queries traced to Elementor and read `wp_options`, `wp_postmeta`, and `wp_posts`. The 8- and 40-component English variants had 1,645 / 52 and 1,693 / 52 request-local object cache hits / misses. Redis received 24,992 and 25,003 bytes and returned 142,013 and 155,641 bytes per request. The two Redis datasets had about 109 keys and 0.56–0.60 MB of dataset memory. MariaDB element cache values measured 2,630 and 11,725 bytes.

## Dynamic list prefetch

The bilingual block-page baseline used 75 SQL queries without Redis and 1 SQL query with 76 Redis commands when warm. The experiment rendered 1, 10, or 40 of 40 fixed records, disabled taxonomy prefetch and total counts, and toggled metadata prefetch.

| Rows | SQL per-row / prefetched, no Redis | Warm SQL / Redis commands per-row | Warm SQL / Redis commands prefetched |
| ---: | --- | --- | --- |
| 1 | 78 / 78 | 1 / 80 | 1 / 80 |
| 10 | 87 / 78 | 1 / 98 | 1 / 89 |
| 40 | 117 / 78 | 1 / 158 | 1 / 119 |

The no-cache per-row count followed `77 + N`. Warm Redis returned about 169 KB either way at 40 rows. In the example database plans, the type/status/date query used `type_status_date`. Adding the metadata join and `LIKE '%builder%'` caused a filesort. Plan rows are estimates from the fixture. See the [SQL examples](../scripts/benchmarks/wordpress/query-plan.sql).

## Page cache, runtime and transfer

- Nginx page cache MISS had 3 SQL queries and 83 Redis commands per locale, one sample each. HIT avoided PHP, SQL, and Redis entirely. Median HIT times were 3.11 ms for English and 2.76 ms for Chinese, with 7 samples per locale. The two Nginx cache files totaled 163,831 bytes, including metadata.
- Element caching left warm SQL and Redis command counts unchanged. HTTP timing variation made a stable speedup indeterminate in this run.
- Enabling OPcache changed median measured PHP CPU time from 4.50 s to 2.07 s for the 8-component English page and from 8.01 s to 2.24 s for the 40-component page. Observed shared memory was about 48.8 MB.
- HTML gzip reduced the 8-component English page from 80,895 to 14,864 bytes, and the 40-component page from 90,196 to 15,371 bytes. The 8-component reduction was about 82%. Gzip reduced jQuery from 87,553 to 30,368 bytes and the Elementor CSS from 54,666 to 7,271 bytes. Both conditional asset requests returned 304 with no body.

## Measurement limits

WordPress provides query counts through `wpdb->num_queries` and SQL elapsed times through `SAVEQUERIES`. Request-local object caching stays active without Redis. Redis results use server-wide counter differences with probe overhead removed, so network bytes are approximate. Cold Redis is cleared before sampling, while PHP and MariaDB stay running. Timings are medians and include probe overhead. Sample sizes were 8 for baseline monolingual groups, 5 for bilingual groups, and 3–5 for extended tests.

These results describe one theme, plugin set, and static fixture. The run did not measure authenticated views, editor interactions, carts, CDN, Brotli, images, frontend scheduling, high concurrency, or large datasets.
