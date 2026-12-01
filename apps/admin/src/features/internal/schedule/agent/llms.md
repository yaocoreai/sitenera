# Scheduled jobs

Use `/internal/schedule` to manage scheduled jobs. `registry-read` returns `scheduleKey`, versions, and registered `cron` expressions. `runtime-read` shows clocks and `nextRunAt`. Filter `run-list` by schedule key and status. Use a listed `id` as `runId` for `run-read`.

The `stats.total` and `stats.byStatus` fields cover every matching run. `limit` and `nextCursor` paginate details only. The assistant can verify the scope and totals through the read-only detail report.

- **Enable or disable a clock.** Send `{scheduleKey, enabled}` to `POST /_/admin/schedule/clock-update`. The result reports the actual enabled state. This affects future automatic runs. Re-enabling recalculates the next run time. Verify with `runtime-read`.
- **Run manually.** Send `scheduleKey` to `POST /_/admin/schedule/run-trigger`, optionally with a timezone-qualified ISO 8601 `scheduledAt`. The request time is the default. The handler runs in the request. Run identity depends on schedule key and scheduled time. Check `accepted`, then read the returned `runId` or inspect the rejection `status`.
- **Replay.** Send `statuses` to `POST /_/admin/schedule/run-replay` and restrict scope with `runId`, `runIds`, or `scheduleKey`. `runIds` takes precedence over `runId`. Replay uses original schedule times, processes at most 20 runs, and may match across jobs when filtered only by status. Inspect `replayed`, `skipped`, `failed`, and `remaining`, then verify the target run.
