# Service Queue

## Description

`app.jobPublisher()` prepares, enqueues, and dispatches registered jobs. `app.queue()` also exposes the full catalog and supports consumption. Persistent jobs keep records for recovery; direct jobs do not create job rows. Queue, event, and scheduling share the background runtime.

## How It Works

The job publisher loads the definition from the owning background namespace, and both the publisher and the consumer runtime share the transport within an app instance. The consumer runtime loads the full background catalog and opens handlers when needed. Node web processes begin opening the transport at startup.

The background runtime opens the database on demand. An instance that only sends or consumes direct jobs or events can start and handle messages without opening the database unless a handler accesses it. Persistent operations and heartbeat maintenance open the database on first use. Concurrent requests on the same app instance share that initialization.

A direct job makes one send attempt per enqueue. A direct event sends each queue batch once. Transports that only support individual sends attempt each message at most once. The caller receives the first send error, and deliveries already accepted by other queues can still execute.

For direct jobs and event subscribers, each runtime logs the first successful execution of each handler and then one per 100 further successes. Failures, persistent executions, and schedule executions retain full execution logging.

Queues and background modules are registered in `packages/service/app/background-modules.ts`; the default queue key is `default`. Job definitions identify handlers, and definition synchronization checks metadata versions and checksums.

Persistent jobs save records before dispatch. Jobs beyond the transport delay limit remain recorded until a heartbeat near their due time dispatches them. Heartbeat retries recoverable dispatch failures. Cleanup retains identifiers and clears payloads for successful jobs with idempotency keys so the same request returns the original job; successful records without keys are removed. Direct jobs have no record and cannot be redelivered by heartbeat.

A persistent job's `idempotencyKey` requires a stable `intentFingerprint`; the same key with a different intent conflicts. `dedupeKey` is mutually exclusive with it and reuses a job only while it is active or its result is unknown. Direct jobs cannot use `idempotencyKey`.

Standalone uses an in-memory queue when consuming in the same process without Redis; containers or a configured `QUEUE_REDIS_URL` use Redis, and Workers use Cloudflare Queues. A Node process that only dispatches requires Redis. The remote proxy forwards enqueue operations without consuming locally. See [Deployment](deployment.md) and [Environment Variables](environment.md) for roles and concurrency.

## Example

```ts
const publisher = await app.jobPublisher();
const receipt = await publisher.enqueue({ job, payload });
```

`job` must be a registered definition. To commit with business writes, use `prepare`, commit the `batch`, and then `dispatch`.

For persistent Jobs (log module `queue`) and Event deliveries (module `event`), `stale-recovery` counts successful database transitions by observed source and destination state. `catchup-send` counts messages by queue and observed source state: `accepted` means the transport acknowledged the send, while `unconfirmed` means the call failed and acceptance is unknown. `delivery-skipped` counts deliveries skipped at a terminal state or after an unsuccessful claim. A claim miss alone does not establish a duplicate. These log counts do not correlate a particular skipped delivery with a recovery send.

### Named queues and compatible payloads

Register default and named queues in the background composition. Jobs and subscribers can choose a registered `queueKey`. Redis consumers can use a comma-separated `QUEUE_REDIS_CONSUMER_KEYS` to handle only selected queues, with separate deployment concurrency. Producers and catch-up retain access to all registered queues. Memory transport uses one consumer pool for all logical queues. [Environment variables](environment.md)

A job can use `compatiblePayloads` to decode earlier versions into its current handler input. Producers still send the current `payloadVersion`. Increase the definition revision when compatibility changes. Synchronization checks unfinished versions against the new definition before applying it.

Use `defineQueue` to add a named queue and register it alongside `defaultQueueDefinition` in `defineQueues`. An omitted job `queueKey` uses its `defaultQueueKey`. Workers need the respective producer mapping and consumer. The default binding can be `QUEUE` or `QUEUE_DEFAULT`, and a named queue uses `QUEUE_<KEY>`.

## Entry Points

- `packages/service/app/background-modules.ts`: queue and background-module registration.
- `packages/service/common/queue`: jobs, dispatch, consumption, and recovery.
- `packages/platform/queue/index.ts`: transport driver selection.
- `apps/sitenera/src/service/background.ts`, `workers-entry.ts`: background process and Workers entry points.
