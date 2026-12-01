# Background queues

Use `/internal/queue` to manage jobs in the current Service. `registry-read` returns queue keys, job definitions, and `replaySafety`. `runtime-read` reports backlog and consumers. Filter `job-list` by queue, job key, or status and paginate with `nextCursor`. Pass a listed `id` as `jobId` to `job-read` for the job and its attempts.

`GET /_/admin/queue/job-list` returns full records by default. Use an ISO 8601 `createdFrom` timestamp as an inclusive lower bound. `stats.total` and `stats.byStatus` cover all matches. `limit` and `nextCursor` paginate details only. The assistant can verify scope and totals through the detail report.

Use `view=verification` for a compact list with `id`, nullable `traceId`, `status`, and `createdAt`. The response includes `limit` and, when present, `nextCursor`. Use the default view for statistics.

- **Cancel.** Send `jobIds` to `POST /_/admin/queue/job-cancel`. Only `recorded`, `dispatching`, `dispatched`, and `running` can become `cancelled`. `data.cancelled` counts actual updates. Running jobs may already have produced side effects. Check records and affected objects.
- **Replay.** `POST /_/admin/queue/job-replay` requires `statuses` and accepts `jobId`, `queueKey`, or `jobKey` to narrow scope. Use `jobId` for one job. Status-only requests match candidates throughout the current Service. Check `replaySafety` and prior outcomes, especially `unknown_outcome`. Selected jobs return to `recorded`. Inspect `replayed`, `dispatched`, `dispatchFailed`, and `waiting`, then use `job-read` to verify the outcome.
