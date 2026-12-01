# Service Background Processing Timeliness

## Description

Background task timeliness depends on queue transport, concurrency, and heartbeat; it is not a public-page throughput metric. See [Queue](service-queue.md), [Events](service-event.md), and [Scheduling](service-schedule.md) for task semantics.

## How It Works

Standalone and container heartbeats default to 60 seconds and can be configured with `BACKGROUND_HEARTBEAT_SECONDS`; Workers use a one-minute Cron. Heartbeat processes due schedules and records needing recovery or redelivery. Persistent jobs whose delay exceeds the transport's 12-hour limit remain recorded until a heartbeat near the execution time dispatches them, so execution time depends on heartbeat interval and backlog.

Migration `0013_background_due_indexes` indexes job and event delivery candidates by status and availability time. Catch-up applies fairness ordering to eligible rows. Backlog counts use the same eligibility range, and recovery checks dispatched work separately from running leases. Catch-up first reads up to 100 rows in availability, creation and ID order. If each job key or event subscriber has at most 25 rows, it uses the page directly. Otherwise it reruns the fair ranking query. Migration `0014_background_dispatch_order` extends the status index with the full ordering key so MySQL can merge bounded prefixes from the three ready states. After selection, catch-up claims the candidate primary keys in batches. The update rechecks ready status, availability and job expiry. Only records owned by the current claim are sent.

The background coordination lock is not renewed; processing stops claiming more work at 85% of its lease. When the standalone in-memory queue backlog exceeds four times concurrency, catch-up claims pause to prevent claimed records waiting too long in process. See [Environment Variables](environment.md) for concurrency settings.

## Diagnose latency and backlog

Public page timings and browser metrics are covered separately. [CMS page performance](cms-performance.md)

Catch-up reads the first 100 due records in availability, creation, and ID order. If a job type or subscriber exceeds 25 candidates, the scheduler applies fair ordering. Claims recheck state and availability and send only the rows successfully claimed. The lock does not renew and stops taking work at 85% of its lease. Shared memory catch-up uses four times consumer concurrency as its capacity target and alternates jobs and events. Dispatch recovery uses a two-minute window from the later of status update and availability. It retains the original availability. Admin backlog includes due records still in dispatch.

A failed queue send excludes that queue from further catch-up in the same heartbeat. Another heartbeat can retry it. Schedule settlement counts claims, successes, and failures separately. A settled run can have its clock advanced on a later tick without rerunning the handler. Workers Cron advances the schedule using the platform's scheduled time and uses actual time for job and event readiness unless a reference time was explicitly supplied.

| Logs | What to check |
| --- | --- |
| `queue / execute`, `queue / workers-batch` | Handler duration, execution ID, request or upstream trace, attempt, Workers batch size, concurrency, retry, and dead letters |
| `scan-limited`, `recovery-limited`, `catchup-limited` | Platform limits and the phase reached. Completed work and confirmed counts remain recorded |
| `catchup-send`, `catchup-settlement`, `catchup-settlement-recovery` | Send failures, claim IDs, acknowledgments, and compensation |
| `event / publish-settlement`, `event / replay-settlement` | Event ID or replay batch, trace, and reconciliation after enqueue |
| `schedule / workers-cycle-skipped`, `schedule / backlog-unavailable`, `schedule / clock-repair-limited` | Incomplete stages, stale backlog data, or a limit repairing invalid clocks |
| `queue / redis-configured`, `queue / redis-consumers-ready` | Matching `APP_NAME` prefix, database, and queue names on producers and consumers |
| `database / mysql-slow-pool-acquire`, `database / mysql-slow-commit` | Separate acquisition and commit tails above 250 ms |
| `database / mysql-connection-error`, `mysql-rollback-failed` | Connection phase and discarded connections. Logs omit SQL, parameters, and addresses |

Node production startup owns the consumer loop. Standalone HTTP and startup share the memory queue. Container HTTP uses Redis. Shutdown stops background processing before closing the database.

## Local benchmark

Use an isolated database, fixed site and Admin builds, and a local session file. The script sends writes and triggers a schedule. Run one environment at a time. For Node URLs using `127.0.0.1`, bind that host in both the build's `SITE_HOSTS` and the test site.

```bash
node apps/sitenera/scripts/benchmarks/background-http.mjs \
  --site http://127.0.0.1:19482 --admin http://127.0.0.1:19481 \
  --admin-shell http://127.0.0.1:19484 --session /tmp/local-bench-session \
  --count 10000 --concurrency 64 > /tmp/background-10000.ndjson
```

The script emits NDJSON with status, latency, request IDs, event-loop delay, and background states before, during, and after each stage. `--count`, `--concurrency`, and `--stage-seconds` set the load. Each 250-request window stops issuing new work at 2% failures or 5% requests over three seconds. `result.stopWindow` records the trigger. The stage timeout cancels pending client requests.

Drain and verification each default to 20 seconds, configurable with `--drain-seconds`. `drain.pending` and `result.monitoringFailures` report backlog and observation errors. The script queries `job-list?view=verification` from `createdFrom` and pages by cursor, matching one completed job to each confirmed schedule request ID. Missing, duplicate, or incompletely scanned jobs fail verification. Inspect `job-verification` and `job_verification_time_budget` for time limits. Payment events and browser rendering require separate tests.

The benchmark reports `clientEventLoopDelay` in its progress and final result. Correlate failures with `x-request-id`. An explicit `host=127.0.0.1` API query can succeed even when SSR returns 404 because the benchmark build or site has not bound that host. A Workers heartbeat with `backlogUnavailable: true` did not produce a current final backlog measurement. For event replay, `dispatched` and `dispatchFailed` describe the transport result. The legacy `0034_queue_job_created_index` adds the job-key, creation-time, and ID index used by cursor verification.

## Entry Points

- `apps/sitenera/src/service/background.ts`: heartbeat and coordination lock.
- `packages/platform/queue/timing.ts`: heartbeat and transport timing constants.
- `packages/service/common/queue/maintenance.ts`, `packages/service/common/event/maintenance.ts`: recovery and redelivery.
