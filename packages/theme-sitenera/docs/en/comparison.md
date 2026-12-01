---
title: WordPress and Sitenera performance
description: Review the Japanese homepage concurrency, caching, SQL, post-save, and process recovery measurements, and the 2-vCPU, 4-GB VPS baseline.
---

**Start production with a 2-vCPU, 4-GB VPS.** Nginx handles incoming traffic. Sitenera runs on standalone Node.js or in containers, and WordPress runs through PHP-FPM. The measurements below specify the resource limits used in each test. [VPS deployment guide](/en/docs/deployment/)

The latest November 30 dynamic retest used one Nginx gateway, MySQL 8.4, and Redis. WordPress 7.1.5 used Elementor 4.4.2 and Polylang 3.9.2 under PHP 8.4 FPM with OPcache enabled. Sitenera used Node.js 22. Each backend ran two execution processes with its own 2 vCPUs and 768 MiB. Sitenera allowed one active render and 128 waiting requests per process. [Current dynamic retest](/reports/native-elementor-ssr-2026-11-30.json)

## Dynamic concurrency for the plain URL

The Japanese WordPress homepage was rebuilt independently with native Elementor containers, image, heading, text, button, icon list, and video widgets. Checks covered nine main sections, seven main headings, 43 product URLs, all 88 distinct original link targets, 51 actual image URLs, the search entry point, and the video. The fixture supplies its own menu and carousel interactions. Each application generated its own HTML. Pixel-level layout and business integrations such as chat were outside the comparison.

Object and Payload caches were warm, and full-page HTML caches were bypassed. Application tracing was disabled on both backends. Nginx upstream connection reuse was disabled for both. Response buffering used a 32 KiB initial buffer, eight 32 KiB buffers, a 64 KiB busy buffer, and no temporary-file spill. The client preconnected HTTP/1.1 sockets and requested plain `/ja-jp` with identity encoding. WordPress used its canonical trailing slash. Backends alternated within each tier. A complete HTTP 200 Japanese page within 15 seconds counted as a success. TTFB percentiles describe successful requests.

| Requests per burst | WordPress TTFB p50 / p95 (ms) | Sitenera TTFB p50 / p95 (ms) | WordPress success/sent · 503 · timeout · other | Sitenera success/sent · 503 · timeout · other | Sitenera − WordPress p95 (ms) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 55.2 / 60.4 | 17.4 / 26.1 | 12/12 · 0 · 0 · 0 | 12/12 · 0 · 0 · 0 | −34.3 |
| 2 | 55.9 / 56.1 | 17.4 / 38.9 | 12/12 · 0 · 0 · 0 | 12/12 · 0 · 0 · 0 | −17.2 |
| 4 | 85.5 / 118.1 | 28.1 / 46.7 | 20/20 · 0 · 0 · 0 | 20/20 · 0 · 0 · 0 | −71.4 |
| 8 | 145.3 / 237.9 | 50.7 / 138.1 | 32/32 · 0 · 0 · 0 | 32/32 · 0 · 0 · 0 | −99.8 |
| 16 | 259.9 / 459.8 | 96.5 / 227.8 | 48/48 · 0 · 0 · 0 | 48/48 · 0 · 0 · 0 | −232.0 |
| 32 | 482.7 / 908.0 | 231.4 / 448.5 | 96/96 · 0 · 0 · 0 | 96/96 · 0 · 0 · 0 | −459.4 |
| 64 | 978.4 / 1,880.2 | 612.1 / 1,118.9 | 192/192 · 0 · 0 · 0 | 192/192 · 0 · 0 · 0 | −761.3 |
| 128 | 1,932.9 / 3,688.5 | 1,176.0 / 2,177.6 | 384/384 · 0 · 0 · 0 | 384/384 · 0 · 0 · 0 | −1,510.9 |
| 254 | 3,726.1 / 7,040.6 | 2,449.6 / 4,449.7 | 762/762 · 0 · 0 · 0 | 762/762 · 0 · 0 · 0 | −2,590.9 |

Both backends completed all 1,558 requests across the full ladder, with zero 503 responses or timeouts. At 254 concurrent requests, TTFB p95 was 7.04 seconds on WordPress and 4.45 seconds on Sitenera, a gap of 2.59 seconds. MySQL recorded 757–761 SQL statements per burst for WordPress and zero for Sitenera at that tier. These results describe local requests with warm data. [Per-burst results and MySQL statements](/reports/native-elementor-ssr-2026-11-30.json)

### Earlier queue and render-slot tracing

The traces below used the earlier, smaller WordPress fixture, the old gateway settings, and application instrumentation. They describe what happened in that run.

Across three preconnected plain-URL bursts, median WordPress application work was 66.4 ms, with about 0.5 ms in SQL. The median Sitenera render occupied a slot for 19.6 ms, used zero SQL, and had a render-slot queue p95 of 3,832.8 ms. The phase traces covered 762 requests on each backend. The PHP-FPM queue lacks a comparable complete trace. Subtracting percentiles of end-to-end and application timings does not measure its queue latency.

The tracking-parameter experiment retained two processes on each backend and issued three waves of 254 requests at each setting. It varied Sitenera rendering concurrency per process. Both stacks recorded zero 503 responses and timeouts at all settings.

| Sitenera render slots per process | WordPress TTFB p50 / p95 (ms) | Sitenera TTFB p50 / p95 (ms) | WordPress · Sitenera success/sent |
| ---: | ---: | ---: | ---: |
| 1 | 4,301.4 / 8,111.2 | 2,596.6 / 4,697.6 | 762/762 · 762/762 |
| 2 | 4,330.4 / 8,174.2 | 2,648.9 / 4,621.3 | 762/762 · 762/762 |
| 4 | 4,550.8 / 8,702.5 | 2,658.6 / 4,826.9 | 762/762 · 762/762 |

## Full-page cache hits

The earlier cache test used one Nginx gateway to serve already-cached HTML. Single visits used each backend's generated body. At 32 and 254 concurrent requests both paths served the same 38,851 B gzip body, with the SHA-256 verified on every response. Every measured request hit the gateway cache and bypassed both the application and database.

| Scenario | WordPress TTFB p50 / p95 (ms) | Sitenera TTFB p50 / p95 (ms) | WordPress · Sitenera success/sent | SQL, both stacks |
| --- | ---: | ---: | ---: | ---: |
| Own HTML body, single visit | 0.6 / 0.7 | 0.6 / 0.8 | 8/8 · 8/8 | 0 / 0 |
| Matched gzip body, 32 concurrent | 1.9 / 3.7 | 2.0 / 2.4 | 96/96 · 96/96 | 0 / 0 |
| Matched gzip body, 254 concurrent | 7.9 / 15.3 | 9.8 / 14.2 | 762/762 · 762/762 | 0 / 0 |

## Cold data and the first visit after a save

This section uses the earlier WordPress fixture. These measurements bypassed the full-page cache. The harness cleared each isolated Redis database before cold waves. Save trials used a real Japanese page edit and verified the new content in the response. SQL counts are database statements per wave, with ranges across waves. The warm single-visit test used the tracking parameter. Cold and post-save requests used the plain URL.

| Scenario | WordPress TTFB p50 / p95 (ms) | Sitenera TTFB p50 / p95 (ms) | SQL per wave, WordPress / Sitenera | WordPress · Sitenera success/sent |
| --- | ---: | ---: | ---: | ---: |
| Warm data, single visit | 64.2 / 66.8 | 22.4 / 28.5 | 3 / 0 | 10/10 · 10/10 |
| Cold data, first single visit | 920.3 / 932.3 | 65.3 / 125.9 | 99 / 40 | 3/3 · 3/3 |
| Cold data, 254 concurrent | 5,143.7 / 9,000.4 | 2,485.3 / 4,500.4 | 937–950 / 40 | 762/762 · 762/762 |
| After save, first single visit | 201.0 / 248.3 | 27.3 / 33.2 | 30–31 / 0 | 3/3 · 3/3 |
| After save, 254 concurrent | 4,427.8 / 8,337.4 | 2,539.4 / 4,533.3 | 812–824 / 0 | 762/762 · 762/762 |

In each 254-request cold-data wave, Sitenera built route data once and issued 40 SQL statements in that build. The other 759 requests across three waves issued zero application SQL. Each Sitenera save created a new snapshot before returning. Visitors reused it, and all measured responses on both stacks verified the new content. The six saves on each backend took a median 130.1 ms on WordPress and 274.5 ms on Sitenera. Save time is separate from visitor TTFB. Both stacks had zero 503 responses and timeouts in these 254-request tests. [Cache-state samples and build counts](/reports/performance-retest-2026-11-30.json)

### Process restart

The database and Redis containers stayed running. Each backend restarted twice with its isolated cache cleared. A gateway probe checked listener readiness, then the harness timed the first dynamic request. These are two-run restart observations per backend.

| Stack | Process launch to listener readiness (ms) | First dynamic TTFB after readiness (ms) | Launch to first response byte (ms) |
| --- | ---: | ---: | ---: |
| WordPress | 57.8–58.8 | 1,233.9–1,259.7 | 1,291.7–1,318.6 |
| Sitenera | 668.3–675.6 | 242.2–242.9 | 910.5–918.5 |

## Losing one of three Web containers

Each trial ran one stack at a time in local Docker. Its three Web replicas, the same Nginx gateway, MySQL, and Redis shared two logical CPUs and container memory limits totaling 4 GiB. Each WordPress replica had one PHP-FPM child, and each Sitenera replica had one Node.js process with one render slot. Both used the Japanese `/ja-jp` content and the native Elementor rebuild, with warm data and full-page caching bypassed. The test covered public HTTP traffic. Nginx used the same buffering, upstream timeouts, and GET retry policy. One passive failure temporarily suppressed a peer for one second.

Each stack ran three trials at 30 requests per second. After an eight-second baseline, the test killed one Web container with `SIGKILL`, verified it was stopped, waited two seconds, and started it with `docker start`. Recovery was the first complete, validated page Nginx returned from the restarted container. All three upstreams served traffic after recovery. The fault window ran from issuing the kill command to recovery. The fault window includes requests already in flight when the kill command was issued. Each p95 pools successful requests for that window. Recovery durations are the three-trial median and range. Kill to recovery includes the Docker kill command and the fixed two-second hold.

| Application | Before OK/sent | During OK/sent | Failures | Before p95 (ms) | During p95 (ms) | p95 change (ms) | Kill to three replicas (s) | Start to recovery (s) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WordPress + Elementor + Polylang | 677/677 | 551/553 | 2 | 947.7 | 4,352.9 | +3,405.2 | 4.83 (3.21–8.91) | 1.10 (1.07–2.50) |
| Sitenera | 720/720 | 392/392 | 0 | 36.7 | 256.6 | +219.9 | 4.31 (3.91–4.77) | 2.17 (1.65–2.65) |

Both stacks eventually completed all 180 requests issued during the approximately two seconds when the container was confirmed stopped. Over the full fault window, Nginx attempted multiple upstreams on 21 WordPress requests and 9 Sitenera requests. WordPress had two interrupted responses. In the eight seconds after three replicas resumed serving, WordPress completed 719/722 requests with three HTTP 504s and a p95 of 4,666.9 ms. Sitenera completed 721/721 with a p95 of 36.4 ms. The slowest WordPress trial took 8.91 seconds, including 5.84 seconds spent running Docker's kill command. The table reports start to recovery separately. [Per-trial and request records](/reports/three-web-replicas-failover-2026-11-30.json)

## Historical data

The November 29 overload results and November 28 plugin matrix remain available with their original test conditions. [November 29 archive](/reports/delivery-retest-2026-11-29.json) · [WordPress plugin matrix](/reports/wordpress-elementor-polylang-2026-11-28.csv)

The public probes and R2 timings from the existing Workers environment remain archived. The November 29 Tokyo probe took a median 209 ms for the combined R2 pointer and body reads. This records the retrieval cost of published HTML when it must be read from storage. [Historical probe data](/reports/performance-retest-2026-11-30.json)
