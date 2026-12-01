# Service Events

## Description

`app.event()` publishes events and delivers them to registered subscribers. Background modules provide events and subscribers; transport uses the shared [queue](service-queue.md).

## How It Works

`persistent` events store the event and a delivery record per subscriber; heartbeat can redeliver after dispatch failure. `direct` events store no such records and cannot be redelivered after process interruption. Persistent events support `dedupeKey`: publishing the same key returns the existing event without new deliveries. Direct events cannot use the key.

Consumers dispatch according to event and subscriber definitions. Subscribers with a manual replay safety policy are not automatically replayed when an execution lease expires with an unknown outcome. Cleanup retains identifiers for successful events with deduplication keys while clearing payloads and delivery details to preserve deduplication; successful records without keys are removed.

A persistent delivery commits its terminal state and event aggregation in one transaction. Once every subscriber has finished, an unknown outcome takes precedence over failure, followed by successful completion.

The fallback schedule `event.reconcile-terminal` is due at minute 17 of every UTC hour. The next full heartbeat runs it and repairs up to 1,000 event summaries.

A persistent event can specify `firstAttempt: "inline"` to execute subscribers immediately after persistence. The caller waits for that first attempt; failed deliveries use queue retries, and heartbeat recovers interruptions or dispatch failures. Subscribers must still handle duplicate execution according to their replay policy.

## Example

```ts
const events = await app.event();
const published = await events.publish({ event, payload, dedupeKey });
```

`event` must be a registered persistent event definition; `published.deliveries` is the number of newly created deliveries.

### Subscriber compatibility and replay

A subscriber's `queueKey` defaults to `default`. Explicit keys must be registered. Define `compatiblePayloads` for earlier payload versions and retain subscriber keys referenced by outstanding deliveries. The schema should produce the handler's current input. Durable claims snapshot their replay strategy. Recovery uses that snapshot, and manual-only attempts with an expired lease retain an unknown outcome. Older attempts without a snapshot use the current subscriber definition. Successful events with deduplication keys retain their identity while clearing payload and delivery details.

The historical migration for replay-setting snapshots is `0033_background_attempt_replay_safety`. Where consolidated, follow the current release's baseline and migration registration.

## Entry Points

- `packages/service/app/background-modules.ts`: background-module registration.
- `packages/service/common/event/service.ts`: publication and consumption.
- `packages/service/common/event/maintenance.ts`: delivery recovery.
- `packages/service/common/event/tables.ts`: event and delivery records.
