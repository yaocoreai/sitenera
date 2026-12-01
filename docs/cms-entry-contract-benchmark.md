# CMS Entry Contract Storage Benchmark

Repeatable script: [cms-entry-contract.mjs](../apps/sitenera/scripts/benchmarks/cms-entry-contract.mjs).

The script copies a local database into a temporary directory with the SQLite Backup API and opens the source read-only. It queries the installed entity entry service for the `product` module and reads search text from `cms_entry_product` and `cms_index_search`. When `product-cate` exists, it reads categories as well. Those results fill the read-only prototype tables `bench_products` and the category relation table; loading is excluded from query timings. It then alternates the entity service and the prototype on the same query input, checks list, detail, keyword, and category results, and records the median, p95, SQL call count, and largest parameter count. Each timed case is warmed up three times.

```sh
node --import ./apps/sitenera/tests/register-alias.mjs apps/sitenera/scripts/benchmarks/cms-entry-contract.mjs --iterations=30 --output=/tmp/cms-entry-entity.local.json
```

`--database=/absolute/path/to/site.sqlite` selects another local SQLite database. The database must already contain a `product` module; `product-cate` is optional. `--keyword=widget` changes the search term. `--iterations` defaults to 20 and accepts 5 through 1000. The result file does not include entry content.

## Entity read batching

The entity driver places the list page and its count in one database `batch`. Entry lookup across models, page lookup, module counts, and translation reconciliation limit each compound SQL statement to five models and group at most 20 statements into one batch. This reduces database round trips, not rows scanned, and does not establish production latency. [Cloudflare D1 batching guidance](https://developers.cloudflare.com/d1/observability/find-expensive-queries/)
