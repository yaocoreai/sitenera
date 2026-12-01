# Service Scheduling

## Description

`app.schedule()` triggers registered scheduled tasks and processes due schedules and background maintenance during heartbeat. It shares a runtime with queue and events.

## How It Works

Schedules are supplied by background modules registered in `packages/service/app/background-modules.ts`. Definition synchronization projects schedules into the database and disables schedules no longer registered. `trigger` executes a specified schedule once with source `cron`, `manual`, or `recovery`; `runDue` processes due schedules, redelivery, and cleanup.

In the Admin schedule overview, use the Clock switch to pause or resume an individual task. New tasks start enabled. Definition sync preserves a pause. Resuming starts at the next Cron time without replaying missed periods. Runs already claimed, manual runs, and replays are unaffected.

Successful persistent jobs, events and schedule runs, along with cancelled jobs, become eligible for cleanup at settlement. Every five minutes, `queue.clean-completed` reads one page each of jobs and events from their `cleanup_due_at` indexes, up to 100 rows per page. Deleting a success adds it to the historical completion count in the same transaction. Cancellations do not count as completions. Keyed jobs and events retain their identities and clear the cleanup timestamp during compaction. Scheduled slots are retained until the schedule cursor advances. Failed, expired and unknown outcomes remain available for investigation.

The `schedule.repair-clocks` fallback becomes due at minute 43 of each UTC hour. It resets invalid job and event delivery availability times to the execution time and disables schedules with invalid clocks. Each run processes up to ten batches of 100 rows per record type. Remaining rows wait for the next run. Each ordinary heartbeat still dispatches due work and recovers expired leases.

Standalone and containers default to a 60-second heartbeat, configurable with `BACKGROUND_HEARTBEAT_SECONDS`; Workers use a one-minute Cron. A coordination lock limits the instances performing full maintenance at the same time. Full maintenance is not claimed when definition versions or checksums are incompatible with the database. See [Background Processing Timeliness](service-performance.md) for timing and recovery limits.

## Example

```ts
const schedule = await app.schedule();
const accepted = await schedule.trigger({
  schedule: "storage.cleanup-expired-upload-sessions",
  scheduledAt,
  triggerSource: "manual",
  traceId,
});
```

An accepted trigger returns `runId`; periodic scanning uses `runDue`.

### Replay strategy snapshots

A scheduled run stores its replay policy when claimed. Recovery checks the claim ID and applies that policy when a lease expires. Historical records without a snapshot use the current definition. Use current database migrations before deploying a version that uses the snapshot column.

The historical migration for replay-setting snapshots is `0033_background_attempt_replay_safety`. Where consolidated, follow the current release's baseline and migration registration.

## Entry Points

- `packages/service/app/background-modules.ts`: schedule contribution registration.
- `packages/service/common/schedule`: definition synchronization, triggering, and due scans.
- `apps/sitenera/src/service/background.ts`: Node heartbeat and coordination lock.
- `apps/sitenera/src/service/workers-entry.ts`: Workers scheduled entry point.
