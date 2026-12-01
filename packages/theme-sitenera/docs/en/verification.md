---
title: Sitenera verification report
description: Review the November 30, 2026 repository regression, static delivery checks, and archived experiments.
---

On November 30, `npm test` ran 2,581 tests on the current checkout. It recorded 2,562 passed, 19 skipped, and zero failures. The focused command for delivery, HTTP, references, forms, and storage passed 115 tests. [Current regression results](/reports/verification-2026-11-30.json)

The [latest performance comparison](/en/docs/comparison/) covers Japanese homepage concurrency, Nginx page-cache hits, cold data, the first visit after a save, three-replica container failover, and historical public probes. Each experiment records its own environment and sampling conditions.

## Current static delivery regression

- **Node.** The tests cover published files, dynamic render admission, and fallback for unreadable artifacts. After publishing on a VPS, the origin response reports `FILE` when the file path served the document.
- **Workers.** The regional edge-first test observes two R2 reads on the initial fill and zero R2 reads on a subsequent edge hit. It also verifies new publication, cache purge, and dynamic delivery after withdrawal. Separate tests cover SSR fallback for unreadable artifacts. These assertions use simulated bindings. [Delivery and troubleshooting](/en/docs/delivery/)

## Archived experiments

The November 29 SQLite container check recorded the SQL and Redis counts below. Each row is one observed request under that theme and cache configuration. The November 30 WordPress performance comparison uses MySQL.

| Request | SQL | Redis commands | Delivery path |
| --- | ---: | ---: | --- |
| Cold homepage | 53 | 66 | SSR |
| Forced homepage SSR after warming | 11 | 18 | SSR |
| Repeat homepage visit | 0 | 1 | Redis page cache |
| Listing page 1 | 35 | 46 | SSR |
| Listing page 2 | 37 | 52 | SSR |
| Published homepage | 0 | 0 | `FILE` |

The same archive records two Node replicas sharing one release directory, and 32 successful requests for published files on a single process with one render slot. An earlier Workerd run records storage operations. The regression above covers the current edge-first read behavior. [November 29 route archive](/reports/delivery-retest-2026-11-29.json) · [Earlier Worker storage records](/reports/matched-html-delivery-2026-11-28.json)

## Reproduce the regression checks

Run `npm test` from the repository root for the full suite. The following command selects delivery, HTTP, references, forms, and storage tests.

```sh
node --import ./apps/sitenera/tests/register-alias.mjs --test \
  apps/sitenera/tests/static-document-release.test.ts \
  apps/sitenera/tests/cms-page-html-warm.test.ts \
  apps/sitenera/tests/node-static-document-store.test.ts \
  apps/sitenera/tests/node-document-admission.test.ts \
  apps/sitenera/tests/service-http.test.ts \
  apps/sitenera/tests/cms-reference.test.ts \
  apps/sitenera/tests/survey-public.test.ts \
  apps/sitenera/tests/storage.test.ts \
  apps/sitenera/tests/public-storage-url.test.ts
```
