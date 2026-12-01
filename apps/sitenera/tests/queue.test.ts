import { background as scheduleMaintenance } from "@service/common/schedule/background.ts";
import { background as eventMaintenance } from "@service/common/event/background.ts";
import { createBackgroundDispatcher, type BackgroundExecutionLog } from "@service/common/queue/dispatcher.ts";
import { readBackgroundBacklog } from "@service/common/schedule/cycle.ts";
import { registerBackgroundCatalog, registeredBackgroundCatalog, resetBackgroundCatalog } from "@service/common/queue/registration.ts";
import { defineBackgroundModule } from "@service/common/queue/contribution.ts";
import { exerciseConcurrentSubscribers } from "./integration/event-settlement.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";
import { selectFairQueueJobs, recoverStaleQueueJobs } from "@service/common/queue/maintenance.ts";
import { QueueBatchSendError } from "@platform/queue/transport.ts";
import { selectFairEventDeliveries, recoverStaleEventDeliveries } from "@service/common/event/maintenance.ts";
import { prepareReviseBackgroundDefinition } from "@service/common/queue/definition-store.ts";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { openQueue } from "@platform/queue/index.ts";
import { claimStandaloneMemoryQueue } from "@platform/queue/index.ts";
import {
  isPermanentQueueFailure,
  permanentQueueFailure,
  queueRedisPrefix,
  readRedisQueueConcurrency,
  sanitizeBullMqJobId,
  shouldMoveRedisFailureToDeadLetter,
} from "@platform/queue/redis.ts";
import { storagePhysicalDeleteSweepSchedule, storageSweepPhysicalDeletesJob } from "@service/common/storage/cleanup-jobs.ts";
import { unreadableInstant } from "@service/common/queue/instant.ts";
import { backgroundTransportRetryDelayMs } from "@platform/queue/timing.ts";
import { translateSqliteSubsetSqlForMysql } from "@platform/database/mysql-subset-sql.ts";
import { translateSqliteSubsetSqlForPostgres } from "@platform/database/postgres-subset-sql.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { activeMemoryQueueCount, createMemoryQueueRuntime, readMemoryQueueConcurrency } from "@platform/queue/memory.ts";
import { createServiceRuntime, stopBackgroundAutostart } from "@sitenera/service/application.ts";
import { createServiceAppContext, resolveServiceAppContext } from "@sitenera/service/scope.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { defineEvent, defineEventSubscriber } from "@service/common/event/definition.ts";
import { defineEvents } from "@service/common/event/registry.ts";
import { eventTables } from "@service/common/event/tables.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackground } from "@service/common/queue/definitions.ts";
import {
  defineJobHandler,
  defineScheduleHandler,
  defineSubscriberHandler,
} from "@service/common/queue/handler.ts";
import { defineJob } from "@service/common/queue/job/definition.ts";
import {
  defineJobModule,
  defineScheduleModule,
  defineSubscriberModule,
} from "@service/common/queue/module.ts";
import { defineQueue } from "@service/common/queue/model/definition.ts";
import { defineQueues } from "@service/common/queue/model/registry.ts";
import { backgroundCleanupSql, cleanCompletedBackgroundRecords } from "@service/common/queue/retention.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { openBackgroundRuntime } from "@service/common/queue/service.ts";
import { expireDueJobs } from "@service/common/queue/job/shared.ts";
import { queueTables } from "@service/common/queue/tables.ts";
import { defineSchedule } from "@service/common/schedule/definition.ts";
import {
  auditBackgroundDefinitions,
  computeScheduleCronTiming,
  syncBackgroundDefinitions,
} from "@service/common/schedule/sync.ts";
import { scheduleTables } from "@service/common/schedule/tables.ts";
import { storageTables } from "@service/common/storage/tables.ts";
import {
  consumeWorkersQueueBatch,
  runWorkersScheduled,
} from "@sitenera/queue/workers-consumer.ts";
import {
  backgroundHeartbeatLockTtlMs,
  ensureDefinitionsSynced,
  exhaustBackgroundBacklog,
  readBackgroundHeartbeatSeconds,
  readServiceRole,
  runBackgroundTick,
  shouldStartBackgroundLoop,
  startBackgroundWorkerLoop,
} from "@sitenera/service/background.ts";
import { sendQueueBatch, sendQueueMessage } from "@service/common/queue/persistence.ts";
import { readServiceHost } from "@platform/service/host.ts";
import workersEntryDefault, {
  CoordinationDurableObject,
  CoordinationDurableObjectCore,
  createWorkersFetchHandler,
  workersBackgroundHandlers,
} from "@sitenera/service/workers-entry.ts";
import { s } from "@platform/schema/index.ts";

describe("queue", () => {
  it("shares the standalone memory queue with the server bundle and reopens it for the same producer", async () => {
    const deployment = "standalone";
    const environment = { NODE_ENV: "production" };
    const definitions = [defineQueue({ key: "default", transport: { maxDeliveryAttempts: 3 } })];
    const serverBundleUrl = new URL("../../../packages/platform/queue/index.ts?server-bundle", import.meta.url);
    const serverBundle = await import(serverBundleUrl.href) as { openQueue: typeof openQueue };
    claimStandaloneMemoryQueue();
    let owner = await openQueue(deployment, environment, definitions);
    try {
      const producer = await serverBundle.openQueue(deployment, environment, definitions);
      assert.equal(producer.startConsumers, undefined);
      assert.equal(producer.close, undefined);
      const received: unknown[] = [];
      const consume = async (body: unknown) => {
        received.push(body);
        return { status: "completed" as const };
      };
      await owner.startConsumers!(consume);
      await producer.send("first");
      await owner.close!();
      owner = await openQueue(deployment, environment, definitions);
      await owner.startConsumers!(consume);
      await producer.sendBatch!([{ body: "second" }]);
      await owner.close!();
      assert.deepEqual(received, ["first", "second"]);
    } finally {
      await owner.close?.();
      Reflect.deleteProperty(globalThis, Symbol.for("sitenera.standalone-memory-queue"));
    }
  });

  it("avoids a write batch when no pending job has reached its deadline", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(queueTables));
      const now = "2026-01-01T00:00:00.000Z";
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,status,run_at,available_at,retry_limit,attempt_count,created_at,updated_at) values ('live','default','test.live','{}','dispatched',?,?,1,0,?,?)",
      ).bind(now, now, now, now).run();
      await expireDueJobs({
        ...database,
        batch() { throw new Error("An idle expiry sweep opened a write transaction"); },
      }, now);
    } finally {
      database.close();
    }
  });

  it("does not dispatch a schedule under the attempt that took over before readback", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(scheduleTables));
      database.execute(`create trigger takeover after insert on schedule_runs begin
        update schedule_runs set current_attempt_id='next-attempt', attempt_count=2 where id=new.id;
      end`);
      const schedule = defineSchedule({ key: "test.takeover", cron: "* * * * *", replaySafety: "idempotent" });
      let calls = 0;
      const runtime = createBackgroundRuntime({
        database,
        transport: { async send() {} },
        capabilities: rejectingCapabilities,
        catalog: createStaticBackgroundCatalog(defineBackground({
          queues: backgroundWithQueues(["default"]).queues, jobs: [], events: defineEvents([]), subscribers: [],
          schedules: [defineScheduleModule({
            definition: schedule,
            loadHandler: async () => defineScheduleHandler(schedule, {
              required: [], create: () => async () => { calls++; },
            }),
          })],
        })),
      });
      const result = await runtime.schedule.trigger({
        schedule, scheduledAt: new Date().toISOString(), triggerSource: "cron", traceId: "first",
      });
      assert.equal(calls, 0);
      assert.deepEqual(result, { accepted: false, status: "running" });
      assert.deepEqual(await database.prepare("select status,current_attempt_id from schedule_runs").first(),
        { status: "running", current_attempt_id: "next-attempt" });
    } finally {
      database.close();
    }
  });

  for (const [kind, table] of [
    ["job", "queue_job_records"], ["subscriber", "event_deliveries"], ["schedule", "schedule_runs"],
  ] as const) {
    for (const outcome of ["success", "error"] as const) {
      it(`fences a late ${kind} ${outcome} after takeover`, async () => {
        const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
        try {
          await applySchema(database);
          const job = defineJob({
            key: "demo.work", delivery: "persistent", payloadVersion: 1, defaultQueueKey: "default",
            replaySafety: "idempotent", maxAttempts: 3, payload: s.object({}),
          });
          const event = defineEvent({ key: "demo.changed", version: 1, payload: s.object({}) });
          const subscriber = defineEventSubscriber({
            key: "demo.listener", event, replaySafety: "idempotent", maxAttempts: 3,
          });
          const schedule = defineSchedule({ key: "demo.tick", cron: "* * * * *", replaySafety: "idempotent" });
          const leases: boolean[] = [];
          let dispatches = 0;
          async function handle(_: unknown, context: { extendLease?: () => Promise<boolean> }) {
            if (++dispatches > 1) return;
            assert.ok(context.extendLease);
            leases.push(await context.extendLease());
            await deliver();
            await database.prepare(`update ${table} set current_attempt_id=?,lease_until=?`)
              .bind("next-attempt", "2099-01-01").run();
            leases.push(await context.extendLease());
            if (outcome === "error") throw new Error("Late handler failure");
          }
          let message: unknown;
          const runtime = createBackgroundRuntime({
            database, capabilities: rejectingCapabilities,
            transport: { async send(body) { message = body; } },
            catalog: createStaticBackgroundCatalog(defineBackground({
              queues: backgroundWithQueues(["default"]).queues, events: defineEvents([event]),
              jobs: [defineJobModule({ definition: job, loadHandler: async () =>
                defineJobHandler(job, { required: [], create: () => handle }) })],
              subscribers: [defineSubscriberModule({ definition: subscriber, loadHandler: async () =>
                defineSubscriberHandler(subscriber, { required: [], create: () => handle }) })],
              schedules: [defineScheduleModule({ definition: schedule, loadHandler: async () =>
                defineScheduleHandler(schedule, { required: [], create: () => handle }) })],
            })),
          });
          const scheduledAt = new Date().toISOString();
          function deliver() {
            return kind === "schedule"
              ? runtime.schedule.trigger({ schedule, scheduledAt, traceId: "tick", triggerSource: "cron" })
              : runtime.consume(message, { attempt: 1 });
          }
          if (kind === "job") await runtime.queue.enqueue({ job, payload: {} });
          if (kind === "subscriber") await runtime.event.publish({ event, payload: {} });
          const result = await deliver();
          assert.equal(dispatches, 1);
          assert.deepEqual(leases, [true, false]);
          assert.deepEqual(result, kind === "schedule" ? { accepted: false, status: "running" } : { status: "completed" });
          assert.deepEqual(await database.prepare(`select status,current_attempt_id,lease_until from ${table}`).first(),
            { status: "running", current_attempt_id: "next-attempt", lease_until: "2099-01-01" });
          if (kind !== "schedule") {
            const attempts = kind === "job" ? "queue_job_attempts" : "event_delivery_attempts";
            assert.deepEqual(await database.prepare(`select status from ${attempts}`).first(), { status: "running" });
          }
        } finally {
          database.close();
        }
      });
    }
  }

  it("samples direct successes per handler and logs every failure and persistent success", async () => {
    const entries: BackgroundExecutionLog[] = [];
    const dispatcher = createBackgroundDispatcher({
      capabilities: rejectingCapabilities,
      resolveHandler: async identity => async () => ({
        identity, required: [], create: () => async (fail: boolean) => { if (fail) throw new Error("failed"); },
      }),
      log: entry => entries.push(entry),
    });
    const context = { executionId: "test", signal: new AbortController().signal };
    for (const kind of ["job", "subscriber"] as const) {
      const identity = { kind, key: "demo.test" };
      for (let i = 0; i < 101; i++) await dispatcher.dispatch(identity, false, context, "direct");
      await assert.rejects(dispatcher.dispatch(identity, true, context, "direct"), /failed/);
      await dispatcher.dispatch(identity, false, context, "persistent");
      await dispatcher.dispatch(identity, false, context, "persistent");
      assert.deepEqual(entries.splice(0).map(entry => entry.status), ["completed", "completed", "failed", "completed", "completed"]);
    }
  });

  it("cold-starts direct producers and consumers with the database unavailable", async t => {
    const messages: unknown[] = [];
    let databaseOpens = 0;
    const host = {
      deployment: "workers" as const,
      mode: "production" as const,
      environment: { QUEUE: { async send(body: unknown) { messages.push(body); } } },
      database() {
        databaseOpens++;
        throw new Error("Database unavailable");
      },
    };
    const job = defineJob({
      key: "demo.direct-job", delivery: "direct", payloadVersion: 1, defaultQueueKey: "default",
      replaySafety: "idempotent", maxAttempts: 3, payload: s.object({ id: s.string() }),
    });
    const event = defineEvent({
      key: "demo.direct-event", version: 1, delivery: "direct", payload: s.object({ id: s.string() }),
    });
    const subscriber = defineEventSubscriber({
      key: "demo.direct-subscriber", event, replaySafety: "idempotent", maxAttempts: 3,
    });
    const audit = defineJob({
      key: "other.audit", delivery: "direct", payloadVersion: 1, defaultQueueKey: "default",
      replaySafety: "idempotent", maxAttempts: 3, payload: s.object({ id: s.string() }),
    });
    const handled: string[] = [];
    let unrelatedLoads = 0;
    let jobHandlerLoads = 0;
    const previous = registeredBackgroundCatalog();
    resetBackgroundCatalog();
    t.after(() => {
      resetBackgroundCatalog();
      registerBackgroundCatalog(previous);
    });
    registerBackgroundCatalog({
      queues: previous.queues,
      modules: [defineBackgroundModule("demo", {
        events: [event],
        jobs: [defineJobModule({ definition: job, loadHandler: async () => {
          jobHandlerLoads++;
          return defineJobHandler(job, { required: [], create: () => async payload => { handled.push(payload.id); } });
        } })],
        subscribers: [defineSubscriberModule({ definition: subscriber, loadHandler: async () =>
          defineSubscriberHandler(subscriber, { required: [], create: () => async payload => { handled.push(payload.id); } }) })],
      }), defineBackgroundModule("other", async () => {
        unrelatedLoads++;
        return { background: { jobs: [defineJobModule({
          definition: audit,
          loadHandler: async () => defineJobHandler(audit, { required: [], create: () => async () => {} }),
        })] } };
      })],
    });
    const producer = createServiceAppContext(host);
    const consumer = createServiceAppContext(host);
    const publisher = await producer.jobPublisher();
    assert.equal(await producer.jobPublisher(), publisher);
    await assert.rejects(publisher.enqueue({ job: { ...job, revision: 2 }, payload: { id: "invalid" } }), /does not match registration/);
    await publisher.enqueue({ job, payload: { id: "job" } });
    assert.equal(unrelatedLoads, 0);
    assert.equal(jobHandlerLoads, 0);
    assert.equal(messages.length, 1);
    await (await producer.event()).publish({ event, payload: { id: "event" } });
    const batch = { messages: messages.map(body => ({ body, ack() {}, retry() { assert.fail("Unexpected retry"); } })) };
    const result = await consumeWorkersQueueBatch(batch, consumer);
    assert.deepEqual(result, { processed: 2, retried: 0, deadLettered: 0 });
    assert.deepEqual(handled.sort(), ["event", "job"]);
    assert.equal(databaseOpens, 0);
    assert.equal(unrelatedLoads, 1);
    assert.equal(jobHandlerLoads, 1);

    const local = createServiceAppContext({ ...host, mode: "test", deployment: "standalone", environment: {} });
    const localPublisher = await local.jobPublisher();
    for (const id of ["standalone", "standalone-reopened"]) {
      await localPublisher.enqueue({ job, payload: { id } });
      const runtime = await openBackgroundRuntime(local);
      try {
        await runtime.startConsumers();
      } finally {
        await runtime.close();
      }
    }
    assert.deepEqual(handled.slice(2), ["standalone", "standalone-reopened"]);
    assert.equal(databaseOpens, 0);
  });

  it("opens queue, event, and schedule from one runtime", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const queue = await app.queue();
      assert.equal(await app.queue(), queue);
      assert.equal(queue.describe().queues[0]?.key, "default");
      assert.deepEqual((await app.event()).describe().events, [
        { key: "payment.charge.succeeded", version: 2 },
        { key: "payment.charge.failed", version: 2 },
        { key: "payment.refund.updated", version: 2 },
        { key: "payment.subscription.updated", version: 2 },
      ]);
      const schedules = (await app.schedule()).describe().schedules;
      assert.deepEqual(schedules.filter((item) => ["payment.reconcile-webhooks", "storage.cleanup-expired-upload-sessions", "storage.sweep-physical-deletes", "analytics.rollup", "chat.activity.rollup"].includes(item.key)), [
        { key: "payment.reconcile-webhooks", revision: 2, cron: "*/15 * * * *", replaySafety: "idempotent" },
        {
          key: "storage.cleanup-expired-upload-sessions",
          revision: 3,
          cron: "*/15 * * * *",
          replaySafety: "idempotent",
        },
        {
          key: "storage.sweep-physical-deletes",
          revision: 1,
          cron: "*/30 * * * *",
          replaySafety: "idempotent",
        },
        {
          key: "analytics.rollup",
          revision: 2,
          cron: "15 * * * *",
          replaySafety: "idempotent",
        },
        {
          key: "chat.activity.rollup",
          revision: 2,
          cron: "15 * * * *",
          replaySafety: "idempotent",
        },
      ]);
      assert.throws(
        () =>
          defineBackground({
            queues: defineQueues([]),
            jobs: [],
            events: defineEvents([]),
            subscribers: [],
            schedules: [],
          }),
        /Background requires a default Queue/,
      );
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("settles concurrent subscribers before publishing the final event status", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(eventTables));
      await exerciseConcurrentSubscribers(database);
    } finally {
      database.close();
    }
  });

  it("rolls back delivery and attempt completion if event aggregation fails", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(eventTables));
      database.execute(`create trigger reject_completion before update of status on event_log
        when new.status='completed' begin select raise(abort,'aggregation interrupted'); end`);
      const event = defineEvent({ key: "test.rollback", version: 1, payload: s.object({ id: s.string() }) });
      const subscriber = defineEventSubscriber({ key: "test.listener", event, maxAttempts: 2, replaySafety: "manual" });
      const messages: unknown[] = [];
      const runtime = createBackgroundRuntime({
        database, capabilities: rejectingCapabilities,
        catalog: createStaticBackgroundCatalog(backgroundWithEvent(event, subscriber, () => {})),
        transport: { async send(body) { messages.push(body); } },
      });
      await runtime.event.publish({ event, payload: { id: "test" } });
      await assert.rejects(runtime.consume(messages[0], { attempt: 1 }), /aggregation interrupted/);
      for (const table of ["event_deliveries", "event_delivery_attempts"]) {
        assert.deepEqual(await database.prepare(`select status from ${table}`).first(), { status: "running" });
      }
      assert.deepEqual(await database.prepare("select status from event_log").first(), { status: "recorded" });
    } finally {
      database.close();
    }
  });

  it("enqueues and consumes a persistent job on sqlite and memory", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-job-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const seen: string[] = [];
    let parseCount = 0;
    const job = defineJob({
      key: "demo.echo",
      payloadVersion: 1,
      delivery: "persistent",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({ name: s.string() }).check(() => { parseCount++; }),
    });
    const failing = defineJob({
      key: "demo.fail",
      payloadVersion: 1,
      delivery: "persistent",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({ name: s.string() }),
    });
    const transport = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" },
    ]);
    try {
      const database = await app.database();
      const schema = renderSqlSchema(queueTables);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(
          defineBackground({
            queues: defineQueues([
              defineQueue({
                key: "default",
                transport: { maxDeliveryAttempts: 3, deadLetter: true },
              }),
            ]),
            jobs: [
              defineJobModule({
                definition: job,
                loadHandler: async () =>
                  defineJobHandler(job, {
                    required: [],
                    create: () => async (payload) => {
                      seen.push(payload.name);
                    },
                  }),
              }),
              defineJobModule({
                definition: failing,
                loadHandler: async () =>
                  defineJobHandler(failing, {
                    required: [],
                    create: () => async () => {
                      throw new Error("handler failed");
                    },
                  }),
              }),
            ],
            events: defineEvents([]),
            subscribers: [],
            schedules: [],
          }),
        ),
        capabilities: {
          async get(name) {
            throw new Error(`Unexpected capability: ${name}`);
          },
        },
      });
      const reloaded = defineJob({ ...job });
      await runtime.queue.prepare({ job: reloaded, payload: { name: "prepared" } });
      assert.equal(parseCount, 1);
      await assert.rejects(
        runtime.queue.prepare({ job: defineJob({ ...job, payloadVersion: job.payloadVersion + 1 }), payload: { name: "stale" } }),
        /does not match registration/,
      );
      const receipt = await runtime.queue.enqueue({ job: reloaded, payload: { name: "alpha" } });
      assert.equal(receipt.status, "dispatched");
      assert.equal(parseCount, 2);
      const row = await database
        .prepare("select trace_id as traceId from queue_job_records where id=?")
        .bind(receipt.jobId)
        .first<{ traceId: string }>();
      const outcome = await runtime.queue.consume(
        {
          kind: "job",
          delivery: "persistent",
          jobId: receipt.jobId,
          traceId: row?.traceId ?? "",
        },
        { attempt: 1 },
      );
      assert.equal(outcome.status, "completed");
      assert.deepEqual(seen, ["alpha"]);
      const stored = await database
        .prepare("select status,completed_at,cleanup_due_at from queue_job_records where id=?")
        .bind(receipt.jobId)
        .first<{ status: string; completed_at: string; cleanup_due_at: string }>();
      assert.equal(stored?.status, "completed");
      assert.equal(stored.cleanup_due_at, stored.completed_at);
      const failed = await runtime.queue.enqueue({ job: failing, payload: { name: "beta" } });
      const failedRow = await database
        .prepare("select trace_id as traceId from queue_job_records where id=?")
        .bind(failed.jobId)
        .first<{ traceId: string }>();
      const failedOutcome = await runtime.queue.consume(
        {
          kind: "job",
          delivery: "persistent",
          jobId: failed.jobId,
          traceId: failedRow?.traceId ?? "",
        },
        { attempt: 1 },
      );
      assert.equal(failedOutcome.status, "retry");
      const failedStored = await database
        .prepare("select status, attempt_count as attemptCount from queue_job_records where id=?")
        .bind(failed.jobId)
        .first<{ status: string; attemptCount: number }>();
      assert.equal(failedStored?.status, "consume_failed");
      assert.equal(failedStored?.attemptCount, 1);
    } finally {
      await transport.close?.();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("opens the database on first persistent use and retries a failed open on the same runtime", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-apps-"));
    const first = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "a.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const second = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "b.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const Sqlite = await loadSqliteConstructor();
    const sqlite = createSqliteDatabase(join(directory, "retry.sqlite"), Sqlite);
    let attempts = 0;
    const retry = createServiceAppContext({
      environment: { NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
      database: () => {
        attempts += 1;
        if (attempts === 1) throw new Error("database is down");
        return sqlite;
      },
    });
    try {
      const left = await first.queue();
      const right = await second.queue();
      assert.notEqual(left, right);
      assert.equal((await first.event()) === (await second.event()), false);
      const queue = await retry.queue();
      assert.equal(attempts, 0);
      await applySchema(sqlite);
      const enqueue = () => queue.enqueue({
        job: storageSweepPhysicalDeletesJob,
        payload: { limit: 1 },
        runAt: new Date(Date.now() + 86400000).toISOString(),
      });
      await assert.rejects(enqueue, /database is down/);
      assert.equal(await retry.queue(), queue);
      const results = await Promise.all([enqueue(), enqueue()]);
      assert.ok(results.every(result => result.status === "recorded"));
      const row = await sqlite.prepare("select count(*) as total from queue_job_records").first<{ total: number }>();
      assert.equal(row?.total, 2);
      assert.equal(attempts, 2);
    } finally {
      await (await first.database()).close?.();
      await (await second.database()).close?.();
      await (await retry.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("opens the database on the first heartbeat and synchronizes definitions", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    let opens = 0;
    const app = createServiceAppContext({
      deployment: "standalone", mode: "test", environment: {},
      database() { opens++; return database; },
    });
    try {
      await applySchema(database);
      await app.schedule();
      assert.equal(opens, 0);
      const tick = await runBackgroundTick(app, { useCoordinationLock: false });
      assert.equal(tick.claimed, true);
      assert.equal(opens, 1);
      assert.ok(await database.prepare("select schedule_key from schedule_definitions limit 1").first());
    } finally {
      database.close();
    }
  });

  it("reopens a finished schedule without sqlite-only upsert syntax", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-schedule-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const schedule = defineSchedule({
      key: "demo.hourly",
      cron: "0 * * * *",
      replaySafety: "idempotent",
    });
    const transport = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" },
    ]);
    try {
      const database = await app.database();
      const schema = renderSqlSchema(scheduleTables);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(
          defineBackground({
            queues: defineQueues([
              defineQueue({
                key: "default",
                transport: { maxDeliveryAttempts: 3, deadLetter: true },
              }),
            ]),
            jobs: [],
            events: defineEvents([]),
            subscribers: [],
            schedules: [
              defineScheduleModule({
                definition: schedule,
                loadHandler: async () =>
                  defineScheduleHandler(schedule, {
                    required: [],
                    create: () => async () => undefined,
                  }),
              }),
            ],
          }),
        ),
        capabilities: {
          async get(name) {
            throw new Error(`Unexpected capability: ${name}`);
          },
        },
      });
      const scheduledAt = "2026-10-17T00:00:00.000Z";
      const first = await runtime.schedule.trigger({
        schedule,
        scheduledAt,
        triggerSource: "manual",
        traceId: "trace-1",
      });
      assert.equal(first.accepted, true);
      const second = await runtime.schedule.trigger({
        schedule,
        scheduledAt,
        triggerSource: "manual",
        traceId: "trace-2",
      });
      assert.deepEqual(second, { accepted: false, status: "completed" });
      await database
        .prepare("update schedule_runs set status='consume_failed',current_attempt_id=null,lease_until=null where schedule_key=?")
        .bind(schedule.key)
        .run();
      const reopened = await runtime.schedule.trigger({
        schedule,
        scheduledAt,
        triggerSource: "cron",
        traceId: "trace-3",
      });
      assert.equal(reopened.accepted, true);
      const row = await database
        .prepare("select attempt_count as attemptCount, status from schedule_runs where schedule_key=?")
        .bind(schedule.key)
        .first<{ attemptCount: number; status: string }>();
      assert.equal(row?.attemptCount, 2);
      assert.equal(row?.status, "completed");
    } finally {
      await transport.close?.();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("recovers leases and dispatches ready work before the hourly clock repair", async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cycle-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const transport = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" },
    ]);
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const event = defineEvent({ key: "demo.happened", version: 1, delivery: "persistent", payload: s.object({}) });
      const subscriber = defineEventSubscriber({ key: "demo.listener", event, replaySafety: "idempotent", maxAttempts: 3 });
      const definitions = defineBackground({
        queues: defineQueues([defineQueue({ key: "default", transport: { maxDeliveryAttempts: 3, deadLetter: true } })]),
        jobs: [], events: defineEvents([event]),
        subscribers: [defineSubscriberModule({
          definition: subscriber,
          loadHandler: async () => defineSubscriberHandler(subscriber, { required: [], create: () => async () => {} }),
        })],
        schedules: [...eventMaintenance.schedules!, ...scheduleMaintenance.schedules!],
      });
      const runtime = createBackgroundRuntime({
        database, transport, catalog: createStaticBackgroundCatalog(definitions),
        capabilities: { async get(name) { assert.equal(name, "database"); return database; } },
      });
      const now = "2026-10-17T00:00:00.000Z";
      const earlier = "2026-10-16T00:00:00.000Z";
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-waiting", "default", "demo.echo", "{}", 1, "recorded", earlier, "abcd-01-01T00:00:00.000Z", 3, 0, "idempotent", earlier, earlier,
        "job-stale", "default", "demo.missing", "{}", 1, "running", earlier, earlier, 3, 1, "manual", earlier, earlier,
      ).run();
      await database.prepare(
        "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,occurred_at,trace_id,created_at) values (?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?)",
      ).bind(
        "event-done", "demo.happened", 1, "{}", "[]", "recorded", earlier, "trace-done", earlier,
        "event-wait", "demo.happened", 1, "{}", "[]", "recorded", earlier, "trace-wait", earlier,
      ).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "delivery-done", "event-done", "demo.listener", "default", "completed", 3, 1, earlier, earlier, earlier,
        "delivery-wait", "event-wait", "demo.listener", "default", "recorded", 3, 0, earlier, earlier, earlier,
      ).run();
      await syncBackgroundDefinitions(database, { definitions, now });
      t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,?,?,?,?,?,?)",
      ).bind("demo.broken", 1, 1, 3600, earlier, "not-a-time", earlier).run();
      await database.batch(Array.from({ length: 100 }, (_, index) => database.prepare(
        "insert into schedule_definitions(schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,1,1,3600,?,?,?)",
      ).bind(`broken.${index}`, earlier, "not-a-time", earlier)));
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,status,run_at,available_at,retry_limit,attempt_count,created_at,updated_at) values ('job-ready','default','demo.echo','{}','recorded',?,?,3,0,?,?)",
      ).bind(earlier, earlier, earlier, earlier).run();
      await database.prepare(
        "insert into event_log(id,event_key,payload,delivery_plan,status,occurred_at,created_at) values ('event-broken','demo.happened','{}','[]','recorded',?,?)",
      ).bind(earlier, earlier).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values ('delivery-broken','event-broken','demo.broken','default','recorded',3,0,'bad-clock',?,?)",
      ).bind(earlier, earlier).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values ('stale-sub','event-wait','demo.retired','default','running',3,1,?,?,?)",
      ).bind(earlier, earlier, earlier).run();
      const waitingRewrite =
        `update queue_job_records set available_at=? where id in (select id from (select id from queue_job_records where status in ('recorded') and ${unreadableInstant("available_at")} order by id limit ?) as selected)`;
      translateSqliteSubsetSqlForMysql(waitingRewrite);
      translateSqliteSubsetSqlForPostgres(waitingRewrite);
      const cycle = await runtime.schedule.runDue({ now, limit: 10 });
      assert.equal(cycle.queueDispatched, 1);
      assert.equal(cycle.queueRecovered, 1);
      assert.equal(cycle.eventsDispatched, 1);
      assert.equal(cycle.queueReady, 0);
      const waiting = await database.prepare("select status, available_at as availableAt from queue_job_records where id='job-waiting'").first<{ status: string; availableAt: string }>();
      const stale = await database.prepare("select status from queue_job_records where id='job-stale'").first<{ status: string }>();
      const done = await database.prepare("select status from event_log where id='event-done'").first<{ status: string }>();
      const clock = await database.prepare("select enabled from schedule_definitions where schedule_key='demo.broken'").first<{ enabled: number }>();
      assert.equal(waiting?.status, "recorded");
      assert.equal(waiting?.availableAt, "abcd-01-01T00:00:00.000Z");
      assert.deepEqual(await database.prepare("select status from queue_job_records where id='job-ready'").first(), { status: "dispatched" });
      assert.equal(clock?.enabled, 1);
      assert.equal(stale?.status, "unknown_outcome");
      assert.equal(done?.status, "recorded");
      assert.equal(cycle.eventsCleaned, 0);
      const parent = () => database.prepare("select status from event_log where id='event-wait'").first<{ status: string }>();
      assert.equal((await parent())?.status, "recorded");
      assert.equal((await database.prepare("select status from event_deliveries where id='stale-sub'").first<{ status: string }>())?.status, "unknown_outcome");
      await runtime.consume({ kind: "event-delivery", delivery: "persistent", deliveryId: "delivery-wait", traceId: "test" }, { attempt: 1 });
      assert.equal((await parent())?.status, "unknown_outcome");
      const repair = await runtime.schedule.runDue({ now: "2026-10-17T00:18:00.000Z" });
      assert.equal(repair.eventsCleaned, 0);
      assert.deepEqual(await database.prepare("select status from event_log where id='event-done'").first(), { status: "completed" });
      assert.deepEqual(await database.prepare("select next_run_at from schedule_definitions where schedule_key='event.reconcile-terminal'").first(), {
        next_run_at: "2026-10-17T01:17:00.000Z",
      });
      const repairAt = "2026-10-17T00:43:00.000Z";
      t.mock.timers.setTime(Date.parse(repairAt));
      await runtime.schedule.runDue({ now: repairAt });
      for (const sql of [
        "select status,available_at from queue_job_records where id='job-waiting'",
        "select status,available_at from event_deliveries where id='delivery-broken'",
      ]) {
        assert.deepEqual(await database.prepare(sql).first(), { status: "dispatched", available_at: repairAt });
      }
      assert.deepEqual(await database.prepare("select count(*) as total from schedule_definitions where next_run_at='not-a-time' and enabled=0").first(), { total: 101 });
      assert.deepEqual(await database.prepare("select next_run_at from schedule_definitions where schedule_key='schedule.repair-clocks'").first(), {
        next_run_at: "2026-10-17T01:43:00.000Z",
      });
    } finally {
      await transport.close?.();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns the original event when the dedupe key already exists", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-event-dedupe-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const event = defineEvent({
      key: "demo.happened",
      version: 1,
      payload: s.object({}),
    });
    const transport = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" },
    ]);
    try {
      const database = await app.database();
      const schema = renderSqlSchema(eventTables);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(
          defineBackground({
            queues: defineQueues([
              defineQueue({
                key: "default",
                transport: { maxDeliveryAttempts: 3, deadLetter: true },
              }),
            ]),
            jobs: [],
            events: defineEvents([event]),
            subscribers: [],
            schedules: [],
          }),
        ),
        capabilities: {
          async get(name) {
            throw new Error(`Unexpected capability: ${name}`);
          },
        },
      });
      const first = await runtime.event.publish({
        event,
        payload: {},
        dedupeKey: "inquiry-1",
      });
      const second = await runtime.event.publish({
        event,
        payload: {},
        dedupeKey: "inquiry-1",
      });
      assert.equal(second.eventId, first.eventId);
      assert.equal(second.deliveries, 0);
      const raced = await Promise.all([
        runtime.event.publish({ event, payload: {}, dedupeKey: "inquiry-2" }),
        runtime.event.publish({ event, payload: {}, dedupeKey: "inquiry-2" }),
      ]);
      assert.equal(raced[0].eventId, raced[1].eventId);
      const stored = await database
        .prepare("select dedupe_key as dedupeKey, count(*) as total from event_log group by dedupe_key order by dedupe_key")
        .all<{ dedupeKey: string; total: number }>();
      assert.deepEqual(stored.results, [
        { dedupeKey: "inquiry-1", total: 1 },
        { dedupeKey: "inquiry-2", total: 1 },
      ]);
    } finally {
      await transport.close?.();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("cleans completed records, keeps failures, and remembers the counts", async () => {
    for (const statement of backgroundCleanupSql) {
      translateSqliteSubsetSqlForMysql(statement);
      translateSqliteSubsetSqlForPostgres(statement);
    }
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cleanup-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const job = defineJob({
      key: "demo.echo",
      payloadVersion: 1,
      delivery: "persistent",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({ name: s.string() }),
    });
    const event = defineEvent({
      key: "demo.happened",
      version: 1,
      payload: s.object({}),
    });
    const transport = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" },
    ]);
    const now = "2026-10-17T02:00:00.000Z";
    const earlier = "2026-10-10T02:00:00.000Z";
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(
          defineBackground({
            queues: defineQueues([
              defineQueue({
                key: "default",
                transport: { maxDeliveryAttempts: 3, deadLetter: true },
              }),
            ]),
            jobs: [
              defineJobModule({
                definition: job,
                loadHandler: async () => defineJobHandler(job, { required: [], create: () => async () => undefined }),
              }),
            ],
            events: defineEvents([event]),
            subscribers: [],
            schedules: [],
          }),
        ),
        capabilities: {
          async get(name) {
            throw new Error(`Unexpected capability: ${name}`);
          },
        },
      });
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,idempotency_key,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-done", "default", "demo.echo", "{\"name\":\"done\"}", 1, "completed", null, earlier, earlier, 3, 1, "idempotent", "trace-done", earlier, earlier,
        "job-again", "default", "demo.echo", "{\"name\":\"again\"}", 1, "completed", null, earlier, earlier, 3, 1, "idempotent", "trace-again", earlier, earlier,
        "job-dead", "default", "demo.echo", "{\"name\":\"dead\"}", 1, "dead_letter", null, earlier, earlier, 3, 3, "idempotent", "trace-dead", earlier, earlier,
      ).run();
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,idempotency_key,intent_fingerprint,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-same", "default", "demo.echo", "{\"name\":\"same\"}", 1, "completed", "once", null, earlier, earlier, 3, 1, "idempotent", "trace-same", earlier, earlier,
      ).run();
      await database.prepare(
        "insert into queue_job_attempts (id,job_id,status,started_at,created_at,updated_at) values (?,?,?,?,?,?),(?,?,?,?,?,?),(?,?,?,?,?,?)",
      ).bind(
        "attempt-done", "job-done", "completed", earlier, earlier, earlier,
        "attempt-same", "job-same", "completed", earlier, earlier, earlier,
        "attempt-dead", "job-dead", "dead_letter", earlier, earlier, earlier,
      ).run();
      await database.prepare(
        "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,dedupe_key,occurred_at,trace_id,created_at) values (?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "event-done", "demo.happened", 1, "{}", "[]", "completed", null, earlier, "trace-event-done", earlier,
        "event-same", "demo.happened", 1, "{\"n\":1}", "[\"demo.listener\"]", "completed", "inquiry-1", earlier, "trace-event-same", earlier,
        "event-failed", "demo.happened", 1, "{}", "[]", "failed", null, earlier, "trace-event-failed", earlier,
      ).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "delivery-same", "event-same", "demo.listener", "default", "completed", 3, 1, earlier, earlier, earlier,
        "delivery-failed", "event-failed", "demo.listener", "default", "dead_letter", 3, 3, earlier, earlier, earlier,
      ).run();
      await database.prepare(
        "insert into event_delivery_attempts (id,delivery_id,status,started_at,created_at,updated_at) values (?,?,?,?,?,?)",
      ).bind("event-attempt-same", "delivery-same", "completed", earlier, earlier, earlier).run();
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,?,?,?,?,?,?)",
      ).bind("demo.hourly", 1, 1, 3600, earlier, now, now).run();
      await database.prepare(
        "insert into schedule_runs (id,schedule_key,scheduled_at,trigger_source,status,attempt_count,created_at,updated_at) values (?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?)",
      ).bind(
        "run-old", "demo.hourly", earlier, "cron", "completed", 1, earlier, earlier,
        "run-current", "demo.hourly", now, "cron", "completed", 1, now, now,
        "run-failed", "demo.hourly", "2026-10-17T00:00:00.000Z", "cron", "failed", 5, earlier, earlier,
        "run-removed", "demo.removed", earlier, "cron", "completed", 1, earlier, earlier,
      ).run();
      await database.prepare("update event_log set terminal_at=?,cleanup_due_at=? where status='completed'").bind(earlier, now).run();
      await database.prepare("update queue_job_records set completed_at=updated_at,cleanup_due_at=? where status='completed'").bind(now).run();
      await database.prepare("update schedule_runs set completed_at=updated_at where status='completed'").run();
      const beforeCutoff = await cleanCompletedBackgroundRecords(database, 10, "2026-10-10T01:59:59.999Z");
      assert.deepEqual(beforeCutoff, { jobs: 0, events: 0, schedules: 0, hasMore: false });
      const first = await cleanCompletedBackgroundRecords(database, 1, now);
      assert.equal(first.jobs, 1);
      assert.equal(first.events, 1);
      assert.equal(first.schedules, 1);
      for (const sql of [
        "select cleanup_due_at from queue_job_records where id='job-same'",
        "select cleanup_due_at from event_log where id='event-same'",
      ]) {
        assert.deepEqual(await database.prepare(sql).first(), { cleanup_due_at: now });
      }
      const second = await cleanCompletedBackgroundRecords(database, 1, now);
      assert.equal(second.jobs, 1);
      assert.equal(second.events, 0);
      assert.equal(second.schedules, 1);
      const third = await cleanCompletedBackgroundRecords(database, 1, now);
      assert.deepEqual(third, { jobs: 0, events: 0, schedules: 0, hasMore: true });
      assert.deepEqual(await cleanCompletedBackgroundRecords(database, 1, now),
        { jobs: 0, events: 0, schedules: 0, hasMore: false });
      const jobs = await database
        .prepare("select id,status,payload from queue_job_records order by id")
        .all<{ id: string; status: string; payload: string }>();
      assert.deepEqual(jobs.results, [
        { id: "job-dead", status: "dead_letter", payload: "{\"name\":\"dead\"}" },
        { id: "job-same", status: "completed", payload: "{}" },
      ]);
      const attempts = await database
        .prepare("select id from queue_job_attempts order by id")
        .all<{ id: string }>();
      assert.deepEqual(attempts.results, [{ id: "attempt-dead" }]);
      const duplicate = await runtime.queue.enqueue({
        job,
        payload: { name: "same" },
        idempotencyKey: "once",
        intentFingerprint: "a".repeat(64),
      });
      assert.equal(duplicate.status, "duplicate");
      assert.equal(duplicate.jobId, "job-same");
      const events = await database
        .prepare("select id,status,payload,delivery_plan as deliveryPlan from event_log order by id")
        .all<{ id: string; status: string; payload: string; deliveryPlan: string }>();
      assert.deepEqual(events.results, [
        { id: "event-failed", status: "failed", payload: "{}", deliveryPlan: "[]" },
        { id: "event-same", status: "completed", payload: "{}", deliveryPlan: "[]" },
      ]);
      const deliveries = await database
        .prepare("select id from event_deliveries order by id")
        .all<{ id: string }>();
      assert.deepEqual(deliveries.results, [{ id: "delivery-failed" }]);
      const eventAttempts = await database
        .prepare("select count(*) as total from event_delivery_attempts")
        .first<{ total: number }>();
      assert.equal(eventAttempts?.total, 0);
      const again = await runtime.event.publish({ event, payload: {}, dedupeKey: "inquiry-1" });
      assert.equal(again.eventId, "event-same");
      assert.equal(again.deliveries, 0);
      const runs = await database
        .prepare("select id,status from schedule_runs order by id")
        .all<{ id: string; status: string }>();
      assert.deepEqual(runs.results, [
        { id: "run-current", status: "completed" },
        { id: "run-failed", status: "failed" },
      ]);
      const counts = await database
        .prepare("select scope,scope_key as scopeKey,total from queue_completion_counts order by scope,scope_key")
        .all<{ scope: string; scopeKey: string; total: number }>();
      assert.deepEqual(counts.results, [
        { scope: "event", scopeKey: "demo.happened", total: 1 },
        { scope: "job", scopeKey: "demo.echo", total: 2 },
        { scope: "schedule", scopeKey: "demo.hourly", total: 1 },
        { scope: "schedule", scopeKey: "demo.removed", total: 1 },
      ]);
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,idempotency_key,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-next", "default", "demo.echo", "{}", 1, "completed", "next", now, now, 3, 1, "idempotent", "trace-next", now, now,
      ).run();
      await database.prepare(
        "insert into queue_job_attempts (id,job_id,status,started_at,created_at,updated_at) values (?,?,?,?,?,?)",
      ).bind("attempt-next", "job-next", "completed", now, now, now).run();
      await database.prepare(
        "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,dedupe_key,occurred_at,trace_id,created_at) values (?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "event-next", "demo.happened", 1, "{}", "[]", "completed", "inquiry-next", now, "trace-event-next", now,
      ).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "delivery-next", "event-next", "demo.listener", "default", "completed", 3, 1, now, now, now,
      ).run();
      await database.prepare("update queue_job_records set completed_at=?,cleanup_due_at=? where id='job-next'").bind(now, now).run();
      await database.prepare("update event_log set created_at=?,terminal_at=?,cleanup_due_at=? where id='event-next'").bind(earlier, now, now).run();
      await cleanCompletedBackgroundRecords(database, 1, now);
      const nextAttempt = await database
        .prepare("select count(*) as total from queue_job_attempts where job_id='job-next'")
        .first<{ total: number }>();
      const nextDelivery = await database
        .prepare("select count(*) as total from event_deliveries where id='delivery-next'")
        .first<{ total: number }>();
      const failedDelivery = await database
        .prepare("select count(*) as total from event_deliveries where id='delivery-failed'")
        .first<{ total: number }>();
      assert.equal(nextAttempt?.total, 0);
      assert.equal(nextDelivery?.total, 0);
      assert.equal(failedDelivery?.total, 1);
    } finally {
      await transport.close?.();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("fails closed without a container redis url or a workers queue binding", async () => {
    assert.equal(queueRedisPrefix({ APP_NAME: "shop" }), "shop:queue");
    assert.equal(queueRedisPrefix({}), "sitenera:queue");
    await assert.rejects(
      () => openQueue("container", { NODE_ENV: "test" }, []),
      /QUEUE_REDIS_URL is not configured/,
    );
    await assert.rejects(
      () => openQueue("container", { NODE_ENV: "test", QUEUE_REDIS_URL: "redis://127.0.0.1:6379/nope" }, []),
      /QUEUE_REDIS_URL database must be a non-negative integer/,
    );
    await assert.rejects(
      () => openQueue("workers", { NODE_ENV: "test" }, []),
      /QUEUE binding is not configured/,
    );
  });

  it("keeps healthy Workers queue bindings usable when a named binding is missing", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const background = backgroundWithQueues(["default", "named", "reports"]);
    const sent: unknown[] = [];
    let reportAttempts = 0;
    const now = "2026-10-17T00:00:00.000Z";
    try {
      const transport = await openQueue("workers", {
        QUEUE: { async send(body: unknown) { sent.push(body); } },
        QUEUE_REPORTS: {
          async send() {
            reportAttempts += 1;
            if (reportAttempts === 1) throw new Error("Temporary reports transport failure");
          },
        },
        QUEUE_REPORTS_DLQ: {},
      }, [...background.queues.values()]);
      const missing = { queueKey: "named", body: "missing" };
      await assert.rejects(
        transport.sendBatch!([missing, { body: "healthy" }]),
        (error: unknown) => {
          assert.ok(error instanceof QueueBatchSendError);
          assert.deepEqual(error.unconfirmed, [missing]);
          assert.match(String(error.cause), /QUEUE_NAMED/);
          return true;
        },
      );
      assert.deepEqual(sent, ["healthy"]);
      await assert.rejects(
        sendQueueBatch(transport, [missing, { queueKey: "reports", body: "report" }], { retryDelayMs: 0 }),
        (error: unknown) => {
          assert.ok(error instanceof QueueBatchSendError);
          assert.deepEqual(error.unconfirmed, [missing]);
          return true;
        },
      );
      assert.equal(reportAttempts, 2);
      await applySchema(database);
      await insertReadyJobs(database, [
        ["job-named", "named", "2026-10-16T00:00:00.000Z"],
        ["job-default", "default", now],
      ]);
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(background),
        capabilities: rejectingCapabilities,
      });
      const cycle = await runtime.schedule.runDue({ now, catchupOnly: true, limit: 1, maxPasses: 2 });
      assert.equal(cycle.queueDispatchFailed, 1);
      assert.equal(cycle.queueDispatched, 1);
      assert.equal(await jobStatus(database, "job-named"), "dispatch_failed");
      assert.equal(await jobStatus(database, "job-default"), "dispatched");
    } finally {
      database.close();
    }
  });

  it("translates definition upserts and the chronological candidate query", async () => {
    const native = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const sql: string[] = [];
    const database = {
      prepare(statement: string) { sql.push(statement); return native.prepare(statement); },
      batch: native.batch.bind(native),
    };
    try {
      for (const statement of renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables]).split(";")) {
        if (statement.trim()) await native.prepare(statement).run();
      }
      const now = "2026-10-17T10:00:00.000Z";
      await syncBackgroundDefinitions(database, {now});
      await native.prepare("update schedule_definitions set enabled=0").run();
      await syncBackgroundDefinitions(database, {now});
      await selectFairQueueJobs(database, now, 25, []);
      await selectFairEventDeliveries(database, now, 25, []);
    } finally { native.close(); }
    const upsert = sql.find(statement => statement.startsWith("insert into queue_job_definitions"));
    const schedule = sql.find(statement => statement.startsWith("insert into schedule_definitions"));
    const update = sql.find(statement => statement.startsWith("update schedule_definitions set next_run_at=case"));
    const fair = sql.find(statement => statement.includes("group_size") && statement.includes("queue_job_records"));
    const eventFair = sql.find(statement => statement.includes("group_size") && statement.includes("event_deliveries"));
    assert.ok(upsert && schedule && update && fair && eventFair);
    assert.match(translateSqliteSubsetSqlForPostgres(upsert), /on conflict.*do nothing/i);
    assert.doesNotMatch(translateSqliteSubsetSqlForMysql(upsert), /excluded\./i);
    assert.match(translateSqliteSubsetSqlForPostgres(schedule), /excluded\./i);
    assert.doesNotMatch(translateSqliteSubsetSqlForMysql(schedule), /excluded\./i);
    translateSqliteSubsetSqlForMysql(fair);
    translateSqliteSubsetSqlForMysql(eventFair);
    translateSqliteSubsetSqlForPostgres(fair);
    translateSqliteSubsetSqlForPostgres(eventFair);
    assert.match(translateSqliteSubsetSqlForMysql(upsert), /^insert ignore/i);
    assert.match(translateSqliteSubsetSqlForMysql(schedule), /char_length\(/i);
    const scheduleAssignment = schedule.split(/on conflict \(schedule_key\) do update set /i)[1] ?? "";
    assert.ok(
      scheduleAssignment.startsWith("next_run_at=case") &&
        scheduleAssignment.indexOf("next_run_at=case") < scheduleAssignment.indexOf(",revision=case"),
    );
    assert.ok(update.indexOf(",revision=case when ?>=revision") > update.indexOf("next_run_at=case"));
    assert.doesNotMatch(translateSqliteSubsetSqlForMysql(schedule).split(/on duplicate key update/i)[1] ?? "", /\bwhere\b/i);
    assert.match(translateSqliteSubsetSqlForMysql(fair), /partition by job_key/i);
    assert.match(translateSqliteSubsetSqlForPostgres(eventFair), /partition by subscriber_key/i);
  });

  it("caps transport retry delay and keeps an already due retry immediate", () => {
    const now = Date.parse("2026-10-18T00:00:00.000Z");
    assert.equal(backgroundTransportRetryDelayMs(undefined, now), 1_000);
    assert.equal(backgroundTransportRetryDelayMs("not-a-time", now), 1_000);
    assert.equal(backgroundTransportRetryDelayMs("2026-10-18T00:00:00.000Z", now), 0);
    assert.equal(backgroundTransportRetryDelayMs("2026-10-17T23:59:59.000Z", now), 0);
    assert.equal(backgroundTransportRetryDelayMs("2026-10-18T00:00:01.200Z", now), 2_000);
    assert.equal(backgroundTransportRetryDelayMs("2026-10-20T00:00:00.000Z", now), 12 * 60 * 60 * 1_000);
  });

  it("syncs background definitions and schedule clocks and runs due storage schedules", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-sync-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const schema = renderSqlSchema([
        ...queueTables,
        ...eventTables,
        ...scheduleTables,
        ...storageTables,
      ]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const now = "2026-10-17T10:00:00.000Z";
      await Promise.all([
        syncBackgroundDefinitions(database, { now }),
        syncBackgroundDefinitions(database, { now }),
      ]);
      const synced = await syncBackgroundDefinitions(database, { now });
      assert.ok(synced.active >= 5);
      const expectedSchedules = (await app.schedule()).describe().schedules;
      assert.equal(synced.schedules, expectedSchedules.length);

      const audit = await auditBackgroundDefinitions(database);
      assert.equal(audit.status, "ok");
      assert.equal(audit.active, synced.active);

      const scheduleRows = await database
        .prepare(
          "select schedule_key as scheduleKey, enabled, interval_seconds as intervalSeconds, next_run_at as nextRunAt from schedule_definitions order by schedule_key",
        )
        .all<{
          scheduleKey: string;
          enabled: number;
          intervalSeconds: number;
          nextRunAt: string;
        }>();
      assert.equal(scheduleRows.results.length, expectedSchedules.length);
      assert.equal(scheduleRows.results.find((row) => row.scheduleKey === "payment.reconcile-webhooks")?.intervalSeconds, 900);
      const cleanup = scheduleRows.results.find(
        (row) => row.scheduleKey === "storage.cleanup-expired-upload-sessions",
      );
      const sweep = scheduleRows.results.find(
        (row) => row.scheduleKey === "storage.sweep-physical-deletes",
      );
      assert.equal(cleanup?.enabled, 1);
      assert.equal(cleanup?.intervalSeconds, 900);
      assert.equal(sweep?.enabled, 1);
      assert.equal(sweep?.intervalSeconds, 1800);

      const timing = computeScheduleCronTiming("30 2 * * *", now);
      assert.equal(timing.intervalSeconds, 86_400);
      assert.equal(timing.nextRunAt, "2026-10-18T02:30:00.000Z");

      const preservedAt = "2026-10-17T10:15:00.000Z";
      await database
        .prepare("update schedule_definitions set next_run_at=? where schedule_key=?")
        .bind(preservedAt, "storage.cleanup-expired-upload-sessions")
        .run();
      await syncBackgroundDefinitions(database, { now });
      const preserved = await database
        .prepare("select next_run_at as nextRunAt from schedule_definitions where schedule_key=?")
        .bind("storage.cleanup-expired-upload-sessions")
        .first<{ nextRunAt: string }>();
      assert.equal(preserved?.nextRunAt, preservedAt);
      await database
        .prepare("update schedule_definitions set next_run_at=? where schedule_key=?")
        .bind("abcd-01-01T00:00:00.000Z", "storage.cleanup-expired-upload-sessions")
        .run();
      await syncBackgroundDefinitions(database, { now });
      const repaired = await database
        .prepare("select next_run_at as nextRunAt from schedule_definitions where schedule_key=?")
        .bind("storage.cleanup-expired-upload-sessions")
        .first<{ nextRunAt: string }>();
      assert.equal(repaired?.nextRunAt, cleanup?.nextRunAt);

      await database.prepare("update schedule_definitions set paused=1,enabled=0,revision=revision-1 where schedule_key=?")
        .bind("schedule.repair-clocks").run();
      await syncBackgroundDefinitions(database, { now });
      const paused = await database.prepare("select enabled from schedule_definitions where schedule_key=?")
        .bind("schedule.repair-clocks").first<{ enabled: number }>();
      assert.equal(paused?.enabled, 0);
      assert.equal((await auditBackgroundDefinitions(database)).status, "ok");

      const higherClock = "2026-10-17T10:45:00.000Z";
      const originalSweep = sweep;
      await database
        .prepare("update schedule_definitions set revision=?,next_run_at=? where schedule_key=?")
        .bind(9, higherClock, "storage.sweep-physical-deletes")
        .run();
      await syncBackgroundDefinitions(database, { now });
      const keptSchedule = await database
        .prepare("select revision,next_run_at as nextRunAt,enabled from schedule_definitions where schedule_key=?")
        .bind("storage.sweep-physical-deletes")
        .first<{ revision: number; nextRunAt: string; enabled: number }>();
      assert.equal(keptSchedule?.revision, 9);
      assert.equal(keptSchedule?.nextRunAt, higherClock);
      assert.equal(keptSchedule?.enabled, 1);
      await database
        .prepare("update schedule_definitions set revision=?,next_run_at=? where schedule_key=?")
        .bind(storagePhysicalDeleteSweepSchedule.revision, originalSweep?.nextRunAt, "storage.sweep-physical-deletes")
        .run();
      const jobBefore = await database
        .prepare("select definition_kind,definition_key,revision,checksum,definition_json,status,updated_at from queue_job_definitions where definition_kind=? and definition_key=?")
        .bind("job", "storage.cleanup-upload-session")
        .first<NonNullable<Parameters<typeof prepareReviseBackgroundDefinition>[2]>>();
      assert.ok(jobBefore);
      await database
        .prepare("update queue_job_definitions set revision=?,checksum=? where definition_kind=? and definition_key=?")
        .bind(9, "kept-higher-revision", "job", "storage.cleanup-upload-session")
        .run();
      await prepareReviseBackgroundDefinition(database, {
        kind: "job", key: "storage.cleanup-upload-session", revision: jobBefore.revision,
        checksum: jobBefore.checksum, definition: JSON.parse(jobBefore.definition_json),
      }, jobBefore, jobBefore.definition_json, now).run();
      const keptJob = await database
        .prepare("select revision,checksum from queue_job_definitions where definition_kind=? and definition_key=?")
        .bind("job", "storage.cleanup-upload-session")
        .first<{ revision: number; checksum: string }>();
      assert.equal(keptJob?.revision, 9);
      assert.equal(keptJob?.checksum, "kept-higher-revision");
      await database
        .prepare("update queue_job_definitions set revision=?,checksum=? where definition_kind=? and definition_key=?")
        .bind(jobBefore.revision, jobBefore.checksum, "job", "storage.cleanup-upload-session")
        .run();

      await database.prepare("update schedule_definitions set enabled=0 where schedule_key not in (?,?)")
        .bind("storage.cleanup-expired-upload-sessions", "storage.sweep-physical-deletes").run();
      const tick = await runBackgroundTick(app, {
        now: "2026-10-17T10:30:00.000Z",
        lockTtlMs: 30_000,
      });
      assert.equal(tick.claimed, true);
      assert.equal(tick.result?.schedulesDispatched, 2);

      const secondTick = await runBackgroundTick(app, {
        now: "2026-10-17T10:30:01.000Z",
        lockTtlMs: 30_000,
      });
      assert.equal(secondTick.claimed, false);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("supports fast-path enqueue, transport failure fallback, and batch replay", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-fastpath-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const job = defineJob({
      key: "demo.fast",
      payloadVersion: 1,
      delivery: "persistent",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({ value: s.string() }),
    });
    const background = defineBackground({
      queues: defineQueues([
        defineQueue({
          key: "default",
          transport: { maxDeliveryAttempts: 3, deadLetter: true },
        }),
      ]),
      jobs: [
        defineJobModule({
          definition: job,
          loadHandler: async () =>
            defineJobHandler(job, {
              required: [],
              create: () => async () => undefined,
            }),
        }),
      ],
      events: defineEvents([]),
      subscribers: [],
      schedules: [],
    });
    let shouldFailSend = true;
    let partialBatchFailure = false;
    const sentBatches: number[] = [];
    const memory = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" },
    ]);
    const transport = {
      async send(
        envelope: Parameters<typeof memory.send>[0],
        options?: Parameters<typeof memory.send>[1],
      ) {
        if (shouldFailSend) throw new Error("Simulated broker outage");
        await memory.send(envelope, options);
      },
      async sendBatch(envelopes: Parameters<typeof memory.sendBatch>[0]) {
        sentBatches.push(envelopes.length);
        if (partialBatchFailure) {
          await memory.sendBatch(envelopes.slice(0, 1));
          throw new QueueBatchSendError(envelopes.slice(1), new Error("runtime is closed"));
        }
        await memory.sendBatch(envelopes);
      },
    };
    try {
      const database = await app.database();
      const schema = renderSqlSchema([
        ...queueTables,
        ...eventTables,
        ...scheduleTables,
      ]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      let groupedJobReads = 0;
      let individualJobReads = 0;
      let groupedReadError: string | undefined;
      const runtime = createBackgroundRuntime({
        database: { ...database, prepare(sql) {
          if (/^select\b[^]*parent_job_id[^]*queue_job_records/i.test(sql)) {
            if (/\bin\s*\(/i.test(sql)) {
              groupedJobReads++;
              if (groupedReadError) throw new Error(groupedReadError);
            } else individualJobReads++;
          }
          return database.prepare(sql);
        } },
        transport,
        catalog: createStaticBackgroundCatalog(background),
        capabilities: {
          async get(name) {
            throw new Error(`Unexpected capability: ${name}`);
          },
        },
      });

      const failed = await runtime.queue.enqueue({
        job,
        payload: { value: "first" },
      });
      assert.equal(failed.status, "dispatch_failed");

      shouldFailSend = false;
      const succeeded = await runtime.queue.enqueue({
        job,
        payload: { value: "second" },
      });
      assert.equal(succeeded.status, "dispatched");

      const replayed = await runtime.schedule.runDue();
      assert.equal(replayed.queueDispatched, 1);
      assert.deepEqual(sentBatches, [1]);

      const inputs = ["a", "b", "c"].map(value => ({
        job, payload: { value }, idempotencyKey: value, intentFingerprint: value.repeat(64),
      }));
      const eager = await runtime.queue.enqueueBatch!(inputs);
      assert.deepEqual(eager.map(job => job.status), ["dispatched", "dispatched", "dispatched"]);
      assert.deepEqual(sentBatches, [1, 3]);
      const duplicate = await runtime.queue.enqueueBatch!(inputs);
      assert.deepEqual(duplicate.map(job => [job.jobId, job.status]), eager.map(job => [job.jobId, "duplicate"]));
      assert.deepEqual(sentBatches, [1, 3]);
      await assert.rejects(runtime.queue.enqueueBatch!([
        { ...inputs[0]!, intentFingerprint: "f".repeat(64) }, inputs[1]!,
      ]), /idempotency/i);

      const racing = inputs.map(input => ({ ...input, idempotencyKey: "race-" + input.idempotencyKey }));
      const concurrent = (await Promise.all([runtime.queue.enqueueBatch!(racing), runtime.queue.enqueueBatch!(racing)])).flat();
      assert.equal(new Set(concurrent.map(job => job.jobId)).size, 3);
      assert.equal(concurrent.filter(job => job.status === "duplicate").length, 3);
      assert.deepEqual(sentBatches, [1, 3, 3]);

      partialBatchFailure = true;
      const partial = await runtime.queue.enqueueBatch!(inputs.map(input => ({ ...input, idempotencyKey: "partial-" + input.idempotencyKey })));
      assert.deepEqual(partial.map(job => job.status), ["dispatched", "dispatch_failed", "dispatch_failed"]);
      partialBatchFailure = false;
      assert.equal((await runtime.schedule.runDue()).queueDispatched, 2);
      assert.deepEqual(sentBatches, [1, 3, 3, 3, 2]);

      const consume = runtime.createBatchConsumer();
      const deliver = (jobId: string) => consume({ kind: "job", delivery: "persistent", jobId, traceId: "batch-test" }, { attempt: 1 });
      const ids = eager.map(job => job.jobId);
      const outcomes = await Promise.all([...ids, ids[0]!, "missing-job"].map(deliver));
      assert.ok(outcomes.every(outcome => outcome.status === "completed"));
      assert.equal(groupedJobReads, 1);
      assert.equal(individualJobReads, 0);
      for (const id of ids) {
        assert.equal(await database.prepare("select count(*) as n from queue_job_attempts where job_id=?").bind(id).first<{ n: number }>().then(row => row?.n), 1);
      }

      groupedReadError = "Grouped read unavailable";
      const recovered = await Promise.all(partial.slice(0, 2).map(job => deliver(job.jobId)));
      assert.ok(recovered.every(outcome => outcome.status === "completed"));
      assert.equal(groupedJobReads, 2);
      assert.equal(individualJobReads, 2);
      groupedReadError = "Too many subrequests";
      const limited = await Promise.allSettled(partial.slice(0, 2).map(job => deliver(job.jobId)));
      assert.ok(limited.every(result => result.status === "rejected"));
      assert.equal(groupedJobReads, 3);
      assert.equal(individualJobReads, 2);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("waits for an in-flight memory delivery before close resolves", async () => {
    let releaseDelivery: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });
    const transport = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 1 },
    ]);
    let finished = false;
    await transport.startConsumers(async () => {
      await gate;
      finished = true;
      return { status: "completed" };
    });
    await transport.send({ id: "inflight" }, { queueKey: "default" });
    let closed = false;
    const closing = transport.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(finished, false);
    assert.equal(closed, false);
    releaseDelivery();
    await closing;
    assert.equal(finished, true);
    assert.equal(closed, true);
  });

  it("enforces bounded concurrency in memory queue and consumes workers queue batches", async () => {
    const active = { count: 0, peak: 0 };
    const completed: string[] = [];
    const memory = createMemoryQueueRuntime(
      [{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }],
      { concurrency: 2 },
    );
    await memory.startConsumers(async (envelope) => {
      active.count += 1;
      active.peak = Math.max(active.peak, active.count);
      await new Promise((resolve) => setTimeout(resolve, 15));
      completed.push((envelope as { id: string }).id);
      active.count -= 1;
      return { status: "completed" as const };
    });
    await Promise.all(
      ["m1", "m2", "m3", "m4", "m5"].map((id) =>
        memory.send(
          {
            id,
            queueKey: "default",
            jobKey: "demo.concurrent",
            payload: {},
            payloadVersion: 1,
            traceId: id,
          },
          { queueKey: "default" },
        ),
      ),
    );
    await memory.flush();
    assert.equal(active.peak, 2);
    assert.equal(completed.length, 5);
    await memory.close();

    assert.equal(readServiceRole(undefined), "all");
    assert.equal(readServiceRole("web"), "web");
    assert.equal(readServiceRole("worker"), "worker");
    assert.equal(
      shouldStartBackgroundLoop({
        deployment: "standalone",
        mode: "production",
        environment: { SERVICE_ROLE: "web" },
      }),
      false,
    );
    assert.equal(
      shouldStartBackgroundLoop({
        deployment: "standalone",
        mode: "production",
        environment: { SERVICE_ROLE: "all" },
      }),
      true,
    );
    assert.equal(
      shouldStartBackgroundLoop({
        deployment: "workers",
        mode: "production",
        environment: { SERVICE_ROLE: "all" },
      }),
      false,
    );

    const directory = await mkdtemp(join(tmpdir(), "sitenera-workers-batch-"));
    const dlqSent: unknown[] = [];
    const environment: Record<string, unknown> = {
      DATABASE_FILE: join(directory, "default.sqlite"),
      NODE_ENV: "test",
      QUEUE: {
        async send() {},
        async sendBatch() {},
      },
      QUEUE_DLQ: {
        async send(body: unknown) {
          dlqSent.push(body);
        },
      },
    };
    const app = createServiceAppContext({
      environment,
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const schema = renderSqlSchema([
        ...queueTables,
        ...eventTables,
        ...scheduleTables,
        ...storageTables,
      ]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await syncBackgroundDefinitions(database, { now: "2026-10-17T10:00:00.000Z" });
      let acked = 0;
      const batchResult = await consumeWorkersQueueBatch(
        {
          queue: "sitenera-default",
          messages: [
            {
              attempts: 1,
              body: { invalid: true },
              ack() {
                acked += 1;
              },
              retry() {},
            },
          ],
        },
        app,
      );
      assert.equal(batchResult.deadLettered, 1);
      assert.equal(acked, 1);
      assert.equal(dlqSent.length, 1);

      for (const cap of [undefined, "4"]) {
        const workersApp = createServiceAppContext({
          environment: { ...environment, ...(cap === undefined ? {} : { QUEUE_WORKERS_CONCURRENCY: cap }) },
          deployment: "workers",
          mode: "test",
          database,
        });
        let active = 0;
        let peak = 0;
        const messages = Array.from({ length: 20 }, (_, index) => {
          const body = index % 2 === 0
            ? { kind: "job", delivery: "persistent", jobId: String(index), traceId: "test" }
            : { kind: "job", delivery: "direct", jobId: String(index), traceId: "test",
                jobKey: "test.unknown", queueKey: "default", payloadVersion: 1,
                payload: {}, createdAt: new Date().toISOString() };
          let started = false;
          return {
            get body() {
              if (!started) {
                started = true;
                peak = Math.max(peak, ++active);
              }
              return body;
            },
            ack() { active -= 1; },
            retry() { assert.fail("Unexpected retry"); },
          };
        });
        const result = await consumeWorkersQueueBatch({ messages }, workersApp);
        assert.deepEqual(result, { processed: 10, retried: 0, deadLettered: 10 });
        assert.equal(peak, cap === undefined ? 20 : 4);
        assert.equal(active, 0);
      }

      const scheduledResult = await runWorkersScheduled(
        { scheduledTime: Date.parse("2026-10-17T10:30:00.000Z"), cron: "*/5 * * * *" },
        app,
      );
      assert.equal(scheduledResult.schedulesDispatched, 6);

      const abortedController = new AbortController();
      abortedController.abort();
      let retriedOnAbort = 0;
      const abortedBatch = await consumeWorkersQueueBatch(
        {
          queue: "sitenera-default",
          messages: [
            {
              attempts: 1,
              body: { invalid: true },
              ack() {},
              retry() {
                retriedOnAbort += 1;
              },
            },
          ],
        },
        app,
        { signal: abortedController.signal },
      );
      assert.equal(abortedBatch.retried, 1);
      assert.equal(retriedOnAbort, 1);

      assert.equal(workersEntryDefault, workersBackgroundHandlers);
      assert.equal(typeof workersEntryDefault.fetch, "function");
      assert.equal(typeof workersEntryDefault.queue, "function");
      assert.equal(typeof workersEntryDefault.scheduled, "function");
      assert.ok(CoordinationDurableObject.prototype instanceof CoordinationDurableObjectCore);

      assert.equal(
        sanitizeBullMqJobId("storage.cleanup-upload-session:storage:cleanup-session:abc"),
        "storage.cleanup-upload-session%3Astorage%3Acleanup-session%3Aabc",
      );
      assert.ok(!sanitizeBullMqJobId("a:b:c:d").includes(":"));
      assert.equal(sanitizeBullMqJobId("12345"), "id_12345");
      assert.notEqual(sanitizeBullMqJobId("12345"), sanitizeBullMqJobId("id_12345"));
      assert.notEqual(sanitizeBullMqJobId("a:b"), sanitizeBullMqJobId("a%3Ab"));
      const permanent = permanentQueueFailure();
      assert.equal(isPermanentQueueFailure(permanent), true);
      assert.equal(
        shouldMoveRedisFailureToDeadLetter({ attemptsMade: 1, opts: { attempts: 5 } }, permanent),
        true,
      );
      assert.equal(
        shouldMoveRedisFailureToDeadLetter(
          { attemptsMade: 1, opts: { attempts: 5 } },
          new Error("transient"),
        ),
        false,
      );
      assert.equal(
        shouldMoveRedisFailureToDeadLetter(
          { attemptsMade: 5, opts: { attempts: 5 } },
          new Error("transient"),
        ),
        true,
      );

      const throwingRuntimeLocals = {
        runtime: {
          get env() {
            throw new Error("Astro Cloudflare v14 runtime.env getter disabled");
          },
        },
        cfContext: {
          env: {
            DB: {},
            SERVICE_CACHE: {},
          },
        },
      };
      const resolvedHost = readServiceHost(throwingRuntimeLocals);
      assert.equal(resolvedHost.deployment, "workers");
      assert.deepEqual(resolvedHost.environment, { DB: {}, SERVICE_CACHE: {} });

      let astroV6CapturedHost: ReturnType<typeof readServiceHost> | undefined;
      const customFetch = createWorkersFetchHandler(async (_req, _env, context) => {
        astroV6CapturedHost = readServiceHost({
          runtime: {
            get env() {
              throw new Error("Astro.locals.runtime.env has been removed in Astro v6");
            },
          },
          cfContext: {
            waitUntil: context.waitUntil,
            passThroughOnException: context.passThroughOnException,
          },
        });
        return new Response("ok");
      });
      const fetchResponse = await customFetch(
        new Request("https://example.com/_/public/demo"),
        { DB: { name: "d1" }, QUEUE: { send: async () => undefined } },
        { waitUntil() {}, passThroughOnException() {} },
      );
      assert.equal(fetchResponse.status, 200);
      assert.equal(astroV6CapturedHost?.deployment, "workers");
      assert.deepEqual(astroV6CapturedHost?.environment, {
        DB: { name: "d1" },
        QUEUE: { send: astroV6CapturedHost?.environment.QUEUE && (astroV6CapturedHost.environment.QUEUE as { send: unknown }).send },
      });

      const workerApp = createServiceAppContext({
        environment: {
          DATABASE_FILE: join(directory, "default.sqlite"),
          NODE_ENV: "test",
          SERVICE_ROLE: "worker",
          QUEUE_CONSUMER_ENABLED: "true",
        },
        deployment: "standalone",
        mode: "test",
      });
      try {
        assert.equal(readRedisQueueConcurrency({}), 32);
        assert.equal(readRedisQueueConcurrency({ QUEUE_CONCURRENCY: "8" }), 8);
        assert.equal(
          readRedisQueueConcurrency({ QUEUE_CONCURRENCY: "8", QUEUE_REDIS_CONCURRENCY: "" }),
          8,
        );
        assert.equal(
          readRedisQueueConcurrency({ QUEUE_CONCURRENCY: "8", QUEUE_REDIS_CONCURRENCY: "4" }),
          4,
        );
        assert.throws(
          () => readRedisQueueConcurrency({ QUEUE_CONCURRENCY: "0" }),
          /QUEUE_CONCURRENCY must be between 1 and 250/,
        );
        assert.throws(
          () => readRedisQueueConcurrency({ QUEUE_REDIS_CONCURRENCY: "0" }),
          /QUEUE_REDIS_CONCURRENCY must be between 1 and 250/,
        );
      assert.equal(backgroundHeartbeatLockTtlMs(300_000), 270_000);
      assert.equal(backgroundHeartbeatLockTtlMs(60_000), 54_000);
      assert.equal(readBackgroundHeartbeatSeconds(undefined), 60);
      assert.equal(readBackgroundHeartbeatSeconds("   "), 60);
      assert.throws(
        () => readBackgroundHeartbeatSeconds("0"),
        /BACKGROUND_HEARTBEAT_SECONDS must be between 1 and 3600/,
      );
      assert.equal(readMemoryQueueConcurrency("   "), 16);
      assert.throws(
        () => readMemoryQueueConcurrency("0"),
        /QUEUE_CONCURRENCY must be between 1 and 250/,
      );
        assert.equal(backgroundHeartbeatLockTtlMs(1_000), 900);
        assert.equal(backgroundHeartbeatLockTtlMs(100_000_000), 86_400_000);
        const controller = await startBackgroundWorkerLoop(workerApp, undefined, {
          heartbeatIntervalMs: 60_000,
          keepAlive: false,
        });
        assert.equal(controller.role, "worker");
        await controller.stop();
      } finally {
        await (await workerApp.database()).close?.();
      }
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("closes a background runtime when startup fails and retries without leaking queues", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-autostart-"));
    const host = {
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        SERVICE_ROLE: "worker",
        QUEUE_CONSUMER_ENABLED: "true",
        BACKGROUND_HEARTBEAT_SECONDS: "0",
      },
      deployment: "standalone" as const,
      mode: "production" as const,
    };
    const before = activeMemoryQueueCount();
    const app = resolveServiceAppContext(host);
    try {
      createServiceRuntime(host);
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(activeMemoryQueueCount(), before);
    } finally {
      stopBackgroundAutostart(app.platform);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const database = await app.database().catch(() => undefined);
      await database?.close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps interleaved workers requests on their own bindings", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handler = createWorkersFetchHandler(async (_request, environment) => {
      await gate;
      const host = readServiceHost({
        runtime: {
          get env() {
            throw new Error("Astro.locals.runtime.env has been removed in Astro v6");
          },
        },
        cfContext: { waitUntil() {} },
      });
      return new Response(String(host.environment.NAME));
    });
    const first = handler(new Request("https://example.com/a"), { NAME: "a" });
    const second = handler(new Request("https://example.com/b"), { NAME: "b" });
    release();
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    assert.equal(await firstResponse.text(), "a");
    assert.equal(await secondResponse.text(), "b");
  });

  it("drops the adaptive drain abort listener after the wait", async () => {
    const controller = new AbortController();
    const backlog = emptyCycle({ queueReady: 1, queueDispatched: 1 });
    await exhaustBackgroundBacklog(backlog, async () => emptyCycle(), controller.signal);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });

  it("stops the adaptive drain when a later round makes no progress", async () => {
    let calls = 0;
    const started = Date.now();
    const result = await exhaustBackgroundBacklog(
      emptyCycle({ queueReady: 2, queueDispatched: 1 }),
      async () => {
        calls += 1;
        return emptyCycle({ queueReady: 2 });
      },
    );
    assert.equal(calls, 1);
    assert.equal(result.queueDispatched, 1);
    assert.equal(result.queueReady, 2);
    assert.ok(Date.now() - started < 1_000);
  });

  it("does not retry a failing schedule in adaptive drain and skips wait on saturated batch", async () => {
    let scheduleDrainCalls = 0;
    const failedScheduleCycle = {
      ...emptyCycle(),
      schedulesClaimed: 1,
      schedulesDispatched: 0,
      schedulesFailed: 1,
      schedulesOverdue: 1,
    };
    const scheduleResult = await exhaustBackgroundBacklog(
      failedScheduleCycle,
      async () => {
        scheduleDrainCalls += 1;
        return failedScheduleCycle;
      },
    );
    assert.equal(scheduleDrainCalls, 0);
    assert.equal(scheduleResult.schedulesClaimed, 1);
    assert.equal(scheduleResult.schedulesFailed, 1);

    let overdueCalls = 0;
    const overdueResult = await exhaustBackgroundBacklog(
      {
        ...emptyCycle(),
        schedulesClaimed: 1,
        schedulesDispatched: 1,
        schedulesOverdue: 3,
      },
      async () => {
        overdueCalls += 1;
        return emptyCycle();
      },
    );
    assert.equal(overdueCalls, 0);
    assert.equal(overdueResult.schedulesDispatched, 1);

    let fullBatchCalls = 0;
    const started = Date.now();
    const fullBatchResult = await exhaustBackgroundBacklog(
      emptyCycle({ queueReady: 500, queueDispatched: 1_000 }),
      async () => {
        fullBatchCalls += 1;
        return emptyCycle({ queueReady: 0, queueDispatched: 500 });
      },
    );
    assert.equal(fullBatchCalls, 1);
    assert.equal(fullBatchResult.queueDispatched, 1_500);
    assert.ok(Date.now() - started < 150);
  });

  it("consumes dispatch_failed jobs and events on fast path, guards standalone web role, and handles missing workers DLQ", async () => {
    await assert.rejects(
      () => openQueue("standalone", { SERVICE_ROLE: "web" }, []),
      /QUEUE_REDIS_URL is required/,
    );
    await assert.rejects(
      () => openQueue("standalone", { QUEUE_CONSUMER_ENABLED: "false" }, []),
      /QUEUE_REDIS_URL is required/,
    );

    const directory = await mkdtemp(join(tmpdir(), "sitenera-dispatch-failed-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        NODE_ENV: "test",
        QUEUE: {
          async send() {},
          async sendBatch() {},
        },
      },
      deployment: "standalone",
      mode: "test",
    });
    const seenJobs: string[] = [];
    const seenEvents: string[] = [];
    const job = defineJob({
      key: "demo.fast-recover",
      payloadVersion: 1,
      delivery: "persistent",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({ id: s.string() }),
    });
    const event = defineEvent({
      key: "demo.multi.completed",
      version: 1,
      payload: s.object({ id: s.string() }),
    });
    const subA = defineEventSubscriber({
      key: "demo.sub.a",
      event,
      queueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    const subB = defineEventSubscriber({
      key: "demo.sub.b",
      event,
      queueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    const transport = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" },
    ]);
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(
          defineBackground({
            queues: defineQueues([
              defineQueue({
                key: "default",
                transport: { maxDeliveryAttempts: 3, deadLetter: true },
              }),
            ]),
            jobs: [
              defineJobModule({
                definition: job,
                loadHandler: async () =>
                  defineJobHandler(job, {
                    required: [],
                    create: () => async (payload) => {
                      seenJobs.push(payload.id);
                    },
                  }),
              }),
            ],
            events: defineEvents([event]),
            subscribers: [
              defineSubscriberModule({
                definition: subA,
                loadHandler: async () =>
                  defineSubscriberHandler(subA, {
                    required: [],
                    create: () => async (payload) => {
                      seenEvents.push(`a:${payload.id}`);
                    },
                  }),
              }),
              defineSubscriberModule({
                definition: subB,
                loadHandler: async () =>
                  defineSubscriberHandler(subB, {
                    required: [],
                    create: () => async (payload) => {
                      seenEvents.push(`b:${payload.id}`);
                    },
                  }),
              }),
            ],
            schedules: [],
          }),
        ),
        capabilities: {
          async get(name) {
            throw new Error(`Unexpected capability: ${name}`);
          },
        },
      });
      const now = "2026-10-17T12:00:00.000Z";
      await database
        .prepare(
          "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          "job-df-1",
          "default",
          job.key,
          JSON.stringify({ id: "j1" }),
          1,
          "dispatch_failed",
          now,
          now,
          3,
          0,
          "idempotent",
          "trace-df-1",
          now,
          now,
        )
        .run();
      const jobOutcome = await runtime.queue.consume(
        {
          kind: "job",
          delivery: "persistent",
          jobId: "job-df-1",
          traceId: "trace-df-1",
        },
        { attempt: 1, now },
      );
      assert.equal(jobOutcome.status, "completed");
      assert.deepEqual(seenJobs, ["j1"]);

      await database
        .prepare(
          "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,occurred_at,trace_id,created_at) values (?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          "evt-df-1",
          event.key,
          1,
          JSON.stringify({ id: "e1" }),
          JSON.stringify([subA.key, subB.key]),
          "recorded",
          now,
          "trace-evt-1",
          now,
        )
        .run();
      await database
        .prepare(
          "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          "del-df-a",
          "evt-df-1",
          subA.key,
          "default",
          "dispatch_failed",
          3,
          0,
          now,
          now,
          now,
          "del-df-b",
          "evt-df-1",
          subB.key,
          "default",
          "dispatch_failed",
          3,
          0,
          now,
          now,
          now,
        )
        .run();
      const [outA, outB] = await Promise.all([
        runtime.event.consumeDelivery(
          {
            kind: "event-delivery",
            delivery: "persistent",
            deliveryId: "del-df-a",
            traceId: "trace-evt-1",
          },
          { attempt: 1, now },
        ),
        runtime.event.consumeDelivery(
          {
            kind: "event-delivery",
            delivery: "persistent",
            deliveryId: "del-df-b",
            traceId: "trace-evt-1",
          },
          { attempt: 1, now },
        ),
      ]);
      assert.equal(outA.status, "completed");
      assert.equal(outB.status, "completed");
      assert.deepEqual(seenEvents.sort(), ["a:e1", "b:e1"]);
      const aggregated = await database
        .prepare("select status from event_log where id='evt-df-1'")
        .first<{ status: string }>();
      assert.equal(aggregated?.status, "completed");

      let ackedWithoutDlq = 0;
      let retriedWithoutDlq = 0;
      const poisonResult = await consumeWorkersQueueBatch(
        {
          queue: "sitenera-default",
          messages: [
            {
              attempts: 1,
              body: { invalid: true },
              ack() {
                ackedWithoutDlq += 1;
              },
              retry() {
                retriedWithoutDlq += 1;
              },
            },
          ],
        },
        app,
      );
      assert.equal(poisonResult.deadLettered, 0);
      assert.equal(ackedWithoutDlq, 0);
      assert.equal(retriedWithoutDlq, 1);
    } finally {
      await transport.close?.();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps successful event queues dispatched when another queue send fails", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-event-partial-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const event = defineEvent({
      key: "demo.split",
      version: 1,
      payload: s.object({ id: s.string() }),
    });
    const live = defineEventSubscriber({
      key: "demo.split.live",
      event,
      queueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    const broken = defineEventSubscriber({
      key: "demo.split.broken",
      event,
      queueKey: "broken",
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    const memory = createMemoryQueueRuntime([
      { key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" },
      { key: "broken", maxDeliveryAttempts: 3, deadLetterQueue: "broken-dlq" },
    ]);
    const transport = {
      async send() {},
      async sendBatch(envelopes: ReadonlyArray<{ queueKey?: string }>) {
        if (envelopes.some((envelope) => envelope.queueKey === "broken")) {
          throw new Error("broken queue");
        }
        await memory.sendBatch(envelopes as Parameters<typeof memory.sendBatch>[0]);
      },
    };
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(
          defineBackground({
            queues: defineQueues([
              defineQueue({ key: "default", transport: { maxDeliveryAttempts: 3, deadLetter: true } }),
              defineQueue({ key: "broken", transport: { maxDeliveryAttempts: 3, deadLetter: true } }),
            ]),
            jobs: [],
            events: defineEvents([event]),
            subscribers: [
              defineSubscriberModule({
                definition: live,
                loadHandler: async () => defineSubscriberHandler(live, { required: [], create: () => async () => undefined }),
              }),
              defineSubscriberModule({
                definition: broken,
                loadHandler: async () => defineSubscriberHandler(broken, { required: [], create: () => async () => undefined }),
              }),
            ],
            schedules: [],
          }),
        ),
        capabilities: { async get(name) { throw new Error(`Unexpected capability: ${name}`); } },
      });
      await runtime.event.publish({ event, payload: { id: "one" } });
      const rows = await database
        .prepare("select subscriber_key as subscriberKey, status from event_deliveries order by subscriber_key")
        .all<{ subscriberKey: string; status: string }>();
      assert.deepEqual(rows.results, [
        { subscriberKey: broken.key, status: "dispatch_failed" },
        { subscriberKey: live.key, status: "dispatched" },
      ]);
    } finally {
      await memory.close?.();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("runs due schedules together and leaves a future dispatched job in place", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-schedule-parallel-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const first = defineSchedule({ key: "demo.parallel.a", cron: "0 * * * *", replaySafety: "idempotent" });
    const second = defineSchedule({ key: "demo.parallel.b", cron: "0 * * * *", replaySafety: "idempotent" });
    let active = 0;
    let peak = 0;
    const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 1 }]);
    const handler = () => async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 40));
      active -= 1;
    };
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      const now = "2026-10-17T12:00:00.000Z";
      const earlier = "2026-10-17T11:00:00.000Z";
      const future = "2026-10-17T13:00:00.000Z";
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,?,?,?,?,?,?),(?,?,?,?,?,?,?)",
      ).bind(
        first.key, 1, 1, 3600, earlier, now, earlier,
        second.key, 1, 1, 3600, earlier, now, earlier,
      ).run();
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?),(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-later", "default", "demo.later", "{}", 1, "dispatched", future, future, 3, 0, "idempotent", earlier, earlier,
        "job-running-later", "default", "demo.later", "{}", 1, "running", future, future, 3, 1, "manual", earlier, earlier,
      ).run();
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(
          defineBackground({
            queues: defineQueues([
              defineQueue({ key: "default", transport: { maxDeliveryAttempts: 1, deadLetter: false } }),
            ]),
            jobs: [],
            events: defineEvents([]),
            subscribers: [],
            schedules: [
              defineScheduleModule({
                definition: first,
                loadHandler: async () => defineScheduleHandler(first, { required: [], create: handler }),
              }),
              defineScheduleModule({
                definition: second,
                loadHandler: async () => defineScheduleHandler(second, { required: [], create: handler }),
              }),
            ],
          }),
        ),
        capabilities: { async get(name) { throw new Error(`Unexpected capability: ${name}`); } },
      });
      const cycle = await runtime.schedule.runDue({ now, limit: 10 });
      assert.equal(cycle.schedulesDispatched, 2);
      assert.equal(peak, 2);
      const waiting = await database
        .prepare("select status from queue_job_records where id='job-later'")
        .first<{ status: string }>();
      const running = await database
        .prepare("select status from queue_job_records where id='job-running-later'")
        .first<{ status: string }>();
      assert.equal(waiting?.status, "dispatched");
      assert.equal(running?.status, "unknown_outcome");
    } finally {
      await transport.close?.();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("lets a follower tick dispatch backlog without taking the heartbeat lock", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-follower-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables, ...storageTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await syncBackgroundDefinitions(database, { now: "2026-10-17T10:00:00.000Z" });
      const first = await runBackgroundTick(app, {
        now: "2026-10-17T10:30:00.000Z",
        lockTtlMs: 30_000,
      });
      assert.equal(first.claimed, true);
      const readyAt = "2026-10-17T10:30:01.000Z";
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-follow", "default", "demo.follow", "{}", 1, "recorded", readyAt, readyAt, 3, 0, "idempotent", "trace-follow", readyAt, readyAt,
      ).run();
      const second = await runBackgroundTick(app, {
        now: readyAt,
        lockTtlMs: 30_000,
        assistCatchupOnLockConflict: true,
      });
      assert.equal(second.claimed, false);
      assert.ok((second.result?.queueDispatched ?? 0) >= 1);
      const followed = await database
        .prepare("select status from queue_job_records where id='job-follow'")
        .first<{ status: string }>();
      assert.equal(followed?.status, "dispatched");
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not claim the heartbeat when job definitions are newer than this process", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-drift-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables, ...storageTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await syncBackgroundDefinitions(database, { now: "2026-10-17T10:00:00.000Z" });
      await database
        .prepare("update queue_job_definitions set revision=99 where definition_kind=? and definition_key=?")
        .bind("job", "storage.cleanup-upload-session")
        .run();
      const readyAt = "2026-10-17T10:30:00.000Z";
      const future = "2026-10-17T12:00:00.000Z";
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-drift", "default", "demo.drift", "{}", 1, "recorded", readyAt, readyAt, 3, 0, "idempotent", "trace-drift", readyAt, readyAt,
      ).run();
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-running", "default", "storage.cleanup-upload-session", "{}", 1, "running", future, future, 3, 0, "idempotent", "trace-running", readyAt, readyAt,
      ).run();
      const tick = await runBackgroundTick(app, {
        now: readyAt,
        lockTtlMs: 60_000,
        assistCatchupOnLockConflict: true,
      });
      assert.equal(tick.claimed, false);
      assert.ok((tick.result?.queueDispatched ?? 0) >= 1);
      assert.equal(tick.result?.queueRecovered ?? 0, 0);
      const coordination = await app.coordination();
      assert.equal((await coordination.diagnostics()).claimSuccesses, 0);
      const running = await database
        .prepare("select status from queue_job_records where id='job-running'")
        .first<{ status: string }>();
      assert.equal(running?.status, "running");
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("still rejects a cached definition sync after the database revision moves ahead", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-drift-cache-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables, ...storageTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      assert.equal(await ensureDefinitionsSynced(app), true);
      const driftReads: string[] = [];
      const host = {
        ...app,
        database: async () => ({
          ...database,
          prepareCompiledQuery: undefined,
          prepare(sql: string) { driftReads.push(sql); return database.prepare(sql); },
        }),
        coordination: async () => ({
          ...await app.coordination(),
          async claim() {
            assert.equal(driftReads.length, 1);
            await database.prepare("update queue_job_definitions set revision=99,status='retired' where definition_kind=? and definition_key=?")
              .bind("job", "storage.cleanup-upload-session").run();
            return true;
          },
        }),
      };
      assert.deepEqual(await runBackgroundTick(host), { claimed: false });
      assert.equal(driftReads.length, 2);
      for (const sql of driftReads) {
        assert.match(sql, /definition_kind.*definition_key.*revision.*checksum/i);
        assert.match(sql, /status/i);
        assert.doesNotMatch(sql, /definition_json/i);
      }
      await assert.rejects(
        () => ensureDefinitionsSynced(app),
        /Job Definition revision decreased: job:storage\.cleanup-upload-session/,
      );
      const coordination = await app.coordination();
      assert.equal((await coordination.diagnostics()).claimSuccesses, 0);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("skips definition sync until the tables exist and reports a closed database", async () => {
    const missingDirectory = await mkdtemp(join(tmpdir(), "sitenera-sync-missing-"));
    const missing = createServiceAppContext({
      environment: { DATABASE_FILE: join(missingDirectory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const closedDirectory = await mkdtemp(join(tmpdir(), "sitenera-sync-closed-"));
    const closed = createServiceAppContext({
      environment: { DATABASE_FILE: join(closedDirectory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    try {
      assert.equal(await ensureDefinitionsSynced(missing), false);
      const database = await closed.database();
      await database.close?.();
      await assert.rejects(() => ensureDefinitionsSynced(closed), /closed|not open/i);
    } finally {
      await (await missing.database()).close?.();
      await rm(missingDirectory, { recursive: true, force: true });
      await rm(closedDirectory, { recursive: true, force: true });
    }
  });

  it("does not claim the heartbeat when definition rows cannot be read", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-drift-unreadable-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables, ...storageTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await database.close?.();
      await assert.rejects(
        () => runBackgroundTick(app, { now: "2026-10-17T10:30:00.000Z", lockTtlMs: 60_000 }),
        /closed|not open/i,
      );
      const coordination = await app.coordination();
      assert.equal((await coordination.diagnostics()).claimSuccesses, 0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("lets a workers cron that loses the lock catch up without another claim", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-workers-follow-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        NODE_ENV: "test",
        QUEUE: { async send() {}, async sendBatch() {} },
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables, ...storageTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await syncBackgroundDefinitions(database, { now: "2026-10-17T10:00:00.000Z" });
      const first = await runWorkersScheduled(
        { scheduledTime: Date.parse("2026-10-17T10:30:00.000Z"), cron: "*/5 * * * *" },
        app,
      );
      assert.equal(first.schedulesDispatched, 6);
      const readyAt = "2026-10-17T10:30:01.000Z";
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,trace_id,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "job-workers-follow", "default", "demo.workers-follow", "{}", 1, "recorded", readyAt, readyAt, 3, 0, "idempotent", "trace-workers", readyAt, readyAt,
      ).run();
      const second = await runWorkersScheduled(
        { scheduledTime: Date.parse(readyAt), cron: "*/5 * * * *" },
        app,
      );
      assert.ok(second.queueDispatched >= 1);
      const coordination = await app.coordination();
      assert.equal((await coordination.diagnostics()).claimSuccesses, 1);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns an empty workers cycle when catch-up tables are missing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-workers-missing-"));
    const app = createServiceAppContext({
      environment: {
        DATABASE_FILE: join(directory, "default.sqlite"),
        NODE_ENV: "test",
        QUEUE: { async send() {}, async sendBatch() {} },
      },
      deployment: "standalone",
      mode: "test",
    });
    try {
      const database = await app.database();
      const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables, ...storageTables]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await syncBackgroundDefinitions(database, { now: "2026-10-17T10:00:00.000Z" });
      const first = await runWorkersScheduled(
        { scheduledTime: Date.parse("2026-10-17T10:30:00.000Z"), cron: "*/5 * * * *" },
        app,
      );
      assert.equal(first.schedulesDispatched, 6);
      await database.prepare("drop table queue_job_records").run();
      const second = await runWorkersScheduled(
        { scheduledTime: Date.parse("2026-10-17T10:30:01.000Z"), cron: "*/5 * * * *" },
        app,
      );
      assert.equal(second.queueDispatched, 0);
      assert.equal(second.queueRecovered, 0);
      assert.equal(second.schedulesDispatched, 0);
      const coordination = await app.coordination();
      assert.equal((await coordination.diagnostics()).claimSuccesses, 1);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps workers cron progress when a later catch-up pass hits the platform limit", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T10:30:00.000Z";
    const sent: unknown[] = [];
    const app = createServiceAppContext({
      environment: {
        NODE_ENV: "test",
        QUEUE: {
          async send(message: unknown) { sent.push(message); },
          async sendBatch(messages: readonly unknown[]) { sent.push(...messages); },
        },
      },
      deployment: "workers",
      mode: "test",
      database,
    });
    try {
      await applySchema(database);
      await syncBackgroundDefinitions(database, { now });
      await database.prepare("update schedule_definitions set enabled=0").run();
      await insertReadyJobs(database, Array.from({ length: 101 }, (_, i) => [`job-${i}`, "default", now]));
      let firstPassFinished = false;
      let limited = false;
      const warnings: string[] = [];
      t.mock.method(console, "info", (line: string) => {
        if (line.includes("[schedule / cycle]")) firstPassFinished = true;
      });
      t.mock.method(console, "warn", (line: string) => warnings.push(line));
      const host = {
        platform: app.platform,
        configuration: app.configuration,
        secrets: app.secrets,
        async database() {
          if (firstPassFinished) {
            limited = true;
            throw new Error("Too many subrequests");
          }
          return database;
        },
      };
      const result = await runWorkersScheduled({ scheduledTime: Date.parse(now) }, host, { maxPasses: 1 });
      assert.equal(limited, true);
      assert.equal(sent.length, 100);
      assert.equal(result.queueDispatched, 100);
      assert.equal(result.queueReady, 1);
      assert.equal(result.backlogUnavailable, true);
      assert.match(warnings.join("\n"), /phase=catchup-pass reason=platform_limit/);
    } finally {
      database.close();
    }
  });
});

  it("retries a transient send and leaves an earlier message in place", async () => {
    let closedCalls = 0;
    await assert.rejects(
      () => sendQueueMessage({
        async send() {
          closedCalls += 1;
          throw new Error("Memory Queue runtime is closed");
        },
      }, { id: "closed" }),
      /runtime is closed/,
    );
    assert.equal(closedCalls, 1);

    const calls: string[] = [];
    await sendQueueBatch(
      {
        async send(body: { id?: string }) {
          const id = body.id ?? "";
          calls.push(id);
          if (id === "b" && calls.filter((item) => item === "b").length === 1) {
            throw new Error("Simulated broker outage");
          }
        },
      },
      [{ body: { id: "a" } }, { body: { id: "b" } }],
      { retryDelayMs: 0 },
    );
    assert.deepEqual(calls, ["a", "b", "b"]);

    const directCalls: unknown[] = [];
    await assert.rejects(() => sendQueueBatch({
      async send(body) {
        directCalls.push(body);
        if (body === "b") throw new Error("Simulated broker outage");
      },
    }, [{ body: "a" }, { body: "b" }, { body: "c" }], false), /Simulated broker outage/);
    assert.deepEqual(directCalls, ["a", "b"]);

    let batchCalls = 0;
    await sendQueueBatch(
      {
        async send() {
          throw new Error("unused");
        },
        async sendBatch() {
          batchCalls += 1;
          if (batchCalls === 1) throw new Error("Simulated broker outage");
        },
      },
      [{ body: { id: "batch" }, queueKey: "default" }],
      { retryDelayMs: 0 },
    );
    assert.equal(batchCalls, 2);
  });

  it("keeps a persistent job dispatched when the second send succeeds", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-send-retry-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const job = defineJob({
      key: "demo.retry",
      payloadVersion: 1,
      delivery: "persistent",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({ value: s.string() }),
    });
    let calls = 0;
    const started = Date.now();
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {
            calls += 1;
            if (calls === 1) throw new Error("Simulated broker outage");
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithJob(job)),
        capabilities: rejectingCapabilities,
      });
      const receipt = await runtime.queue.enqueue({
        job,
        payload: { value: "once" },
      });
      assert.equal(receipt.status, "dispatched");
      assert.equal(calls, 2);
      assert.ok(Date.now() - started >= 900);
      const row = await database
        .prepare("select status from queue_job_records where id=?")
        .bind(receipt.jobId)
        .first<{ status: string }>();
      assert.equal(row?.status, "dispatched");
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("marks a closed queue dispatch_failed without retrying", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-send-closed-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const job = defineJob({
      key: "demo.closed",
      payloadVersion: 1,
      delivery: "persistent",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({ value: s.string() }),
    });
    let calls = 0;
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {
            calls += 1;
            throw new Error("Memory Queue runtime is closed");
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithJob(job)),
        capabilities: rejectingCapabilities,
      });
      const receipt = await runtime.queue.enqueue({
        job,
        payload: { value: "closed" },
      });
      assert.equal(receipt.status, "dispatch_failed");
      assert.equal(calls, 1);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("throws a direct job back to the caller on the first send failure and writes no row", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-direct-retry-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const job = defineJob({
      key: "demo.direct",
      payloadVersion: 1,
      delivery: "direct",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({ value: s.string() }),
    });
    let calls = 0;
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {
            calls += 1;
            throw new Error("Simulated broker outage");
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithJob(job)),
        capabilities: rejectingCapabilities,
      });
      await assert.rejects(
        () => runtime.queue.enqueue({ job, payload: { value: "direct" } }),
        /Simulated broker outage/,
      );
      assert.equal(calls, 1);
      const count = await database
        .prepare("select count(*) as count from queue_job_records")
        .first<{ count: number }>();
      assert.equal(Number(count?.count ?? 0), 0);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns the persisted event receipt when send failure settlement is unavailable", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const event = defineEvent({ key: "demo.persistent.settlement", version: 1, payload: s.object({}) });
    const subscriber = defineEventSubscriber({
      key: "demo.persistent.settlement.listener", event, maxAttempts: 3, replaySafety: "idempotent",
    });
    const errors: string[] = [];
    t.mock.method(console, "error", (line: string) => errors.push(line));
    try {
      await applySchema(database);
      let brokerUnavailable = true;
      let failSettlement = false;
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          async batch(statements) {
            if (failSettlement) {
              failSettlement = false;
              throw new Error("publish settlement unavailable");
            }
            return database.batch(statements);
          },
        },
        transport: {
          async send() {
            if (brokerUnavailable) {
              failSettlement = true;
              throw new Error("Worker exceeded resource limits");
            }
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithEvent(event, subscriber, () => undefined)),
        capabilities: rejectingCapabilities,
      });
      const published = await runtime.event.publish({ event, payload: {} });
      assert.equal(published.deliveries, 1);
      const persisted = await database
        .prepare("select status,updated_at from event_deliveries where event_id=?")
        .bind(published.eventId)
        .first<{ status: string; updated_at: string }>();
      assert.equal(persisted?.status, "dispatched");
      assert.match(errors.join("\n"), /\[event \/ publish-settlement\].*publish settlement unavailable/);
      brokerUnavailable = false;
      const now = new Date(Date.parse(persisted.updated_at) + 180_000).toISOString();
      const cycle = await runtime.schedule.runDue({ now });
      assert.equal(cycle.eventsRecovered, 1);
      assert.equal(cycle.eventsDispatched, 1);
    } finally {
      database.close();
    }
  });

  it("delivers a direct event without writing event rows", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-direct-event-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const event = defineEvent({
      key: "demo.direct.happened",
      version: 1,
      delivery: "direct",
      payload: s.object({ id: s.string() }),
    });
    const subscriber = defineEventSubscriber({
      key: "demo.direct.listener",
      event,
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    const seen: string[] = [];
    const sent: unknown[] = [];
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {},
          async sendBatch(messages) {
            sent.push(...messages.map((message) => message.body));
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithEvent(event, subscriber, (payload) => {
          seen.push(payload.id);
        })),
        capabilities: rejectingCapabilities,
      });
      const published = await runtime.event.publish({ event, payload: { id: "42" } });
      assert.equal(published.deliveries, 1);
      assert.equal(sent.length, 1);
      const body = sent[0] as {
        delivery?: string;
        payload?: { id?: string };
      };
      assert.equal(body.delivery, "direct");
      assert.equal(body.payload?.id, "42");
      const outcome = await runtime.consume(body, { attempt: 1 });
      assert.equal(outcome.status, "completed");
      assert.deepEqual(seen, ["42"]);
      await assertNoEventRows(database);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects dedupeKey for a direct event", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-direct-event-dedupe-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const event = defineEvent({
      key: "demo.direct.dedupe",
      version: 1,
      payload: s.object({ id: s.string() }),
    });
    assert.equal(event.delivery, "persistent");
    const direct = defineEvent({
      key: "demo.direct.dedupe",
      version: 1,
      delivery: "direct",
      payload: s.object({ id: s.string() }),
    });
    const subscriber = defineEventSubscriber({
      key: "demo.direct.dedupe.listener",
      event: direct,
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    let calls = 0;
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {
            calls += 1;
          },
          async sendBatch() {
            calls += 1;
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithEvent(direct, subscriber, () => undefined)),
        capabilities: rejectingCapabilities,
      });
      await assert.rejects(
        () => runtime.event.publish({ event: direct, payload: { id: "1" }, dedupeKey: "once" }),
        /Direct Event does not support dedupeKey/,
      );
      assert.equal(calls, 0);
      await assertNoEventRows(database);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("dead-letters a direct event subscriber after max attempts without a delivery row", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-direct-event-dlq-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const event = defineEvent({
      key: "demo.direct.fail",
      version: 1,
      delivery: "direct",
      payload: s.object({ id: s.string() }),
    });
    const subscriber = defineEventSubscriber({
      key: "demo.direct.fail.listener",
      event,
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    const sent: unknown[] = [];
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {},
          async sendBatch(messages) {
            sent.push(...messages.map((message) => message.body));
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithEvent(event, subscriber, () => {
          throw new Error("subscriber failed");
        })),
        capabilities: rejectingCapabilities,
      });
      await runtime.event.publish({ event, payload: { id: "nope" } });
      const outcome = await runtime.consume(sent[0], { attempt: 3 });
      assert.equal(outcome.status, "dead-letter");
      if (outcome.status === "dead-letter") assert.equal(outcome.queueKey, "default");
      await assertNoEventRows(database);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("throws a direct event back to the caller on the first send failure and writes no row", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-direct-event-send-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const event = defineEvent({
      key: "demo.direct.send",
      version: 1,
      delivery: "direct",
      payload: s.object({ id: s.string() }),
    });
    const subscriber = defineEventSubscriber({
      key: "demo.direct.send.listener",
      event,
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    let calls = 0;
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {
            calls += 1;
            throw new Error("Simulated broker outage");
          },
          async sendBatch() {
            calls += 1;
            throw new Error("Simulated broker outage");
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithEvent(event, subscriber, () => undefined)),
        capabilities: rejectingCapabilities,
      });
      await assert.rejects(
        () => runtime.event.publish({ event, payload: { id: "lost" } }),
        /Simulated broker outage/,
      );
      assert.equal(calls, 1);
      await assertNoEventRows(database);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a direct event subscriber that cannot be replayed from the transport", () => {
    const event = defineEvent({
      key: "demo.direct.manual",
      version: 1,
      delivery: "direct",
      payload: s.object({}),
    });
    const manual = defineEventSubscriber({
      key: "demo.direct.manual.listener",
      event,
      maxAttempts: 3,
      replaySafety: "manual",
    });
    assert.throws(
      () => backgroundWithEvent(event, manual, () => undefined),
      /requires persistent delivery/,
    );
    const open = defineEvent({
      key: "demo.direct.open",
      version: 1,
      delivery: "direct",
      payload: s.object({}),
    });
    const listener = defineEventSubscriber({
      key: "demo.direct.open.listener",
      event: open,
      maxAttempts: 3,
      replaySafety: "idempotent",
    });
    assert.throws(
      () => defineBackground({
        queues: defineQueues([
          defineQueue({
            key: "default",
            transport: { maxDeliveryAttempts: 3, deadLetter: false },
          }),
        ]),
        jobs: [],
        events: defineEvents([open]),
        subscribers: [
          defineSubscriberModule({
            definition: listener,
            loadHandler: async () => defineSubscriberHandler(listener, {
              required: [],
              create: () => async () => undefined,
            }),
          }),
        ],
        schedules: [],
      }),
      /requires a dead-letter Queue/,
    );
  });

  it("bounds heartbeat recovery, catch-up and backlog index searches by availability", async () => {
    const sqlite = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const plans: { sql: string; values: unknown[] }[] = [];
    const database = {
      ...sqlite,
      prepare(sql: string) {
        const statement = sqlite.prepare(sql);
        return {
          first: statement.first.bind(statement),
          all: statement.all.bind(statement),
          run: statement.run.bind(statement),
          bind(...values: unknown[]) {
            plans.push({ sql, values });
            return statement.bind(...values);
          },
        };
      },
    };
    try {
      await applySchema(sqlite);
      await recoverStaleQueueJobs(database, now, 100, async () => undefined);
      await recoverStaleEventDeliveries(database, now, 100, async () => undefined);
      await selectFairQueueJobs(database, now, 100, []);
      await selectFairEventDeliveries(database, now, 100, []);
      await readBackgroundBacklog(database, now);
      const expectedIndexes = [
        ["queue_job_records_stale_dispatch_idx"],
        ["event_deliveries_stale_dispatch_idx"],
        ["queue_job_records_ready_idx"],
        ["event_deliveries_ready_idx"],
        ["queue_job_records_dispatch_order_idx", "event_deliveries_dispatch_order_idx"],
      ];
      assert.equal(plans.length, expectedIndexes.length);
      for (const [i, { sql, values }] of plans.entries()) {
        const plan = await sqlite.prepare("explain query plan " + sql).bind(...values).all<{ detail: string }>();
        for (const index of expectedIndexes[i]!) {
          assert.ok(plan.results.some(row => row.detail.includes(index) && row.detail.includes("available_at<")),
            plan.results.map(row => row.detail).join("\n"));
        }
      }
    } finally {
      sqlite.close();
    }
  });

  it("reads all heartbeat counts in one query and drains the remaining work", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const earlier = "2026-10-16T00:00:00.000Z";
    const future = "2026-10-18T00:00:00.000Z";
    try {
      await applySchema(database);
      await insertReadyJobs(database, [["first", "default", earlier], ["second", "default", now], ["later", "default", future]]);
      await database.prepare(
        "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,occurred_at,created_at) values ('event','demo.event',1,'{}','[\"subscriber\"]','recorded',?,?)",
      ).bind(now, now).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values ('delivery','event','subscriber','default','consume_failed',3,1,?,?,?)",
      ).bind(now, now, now).run();
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values ('due',1,1,3600,?,?,?)",
      ).bind(now, now, now).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values ('later-delivery','event','other','default','dispatch_failed',3,1,?,?,?)",
      ).bind(future, now, now).run();
      let queries = 0;
      const backlog = await readBackgroundBacklog({
        ...database,
        prepare(sql) { queries++; return database.prepare(sql); },
      }, now);
      assert.equal(queries, 1);
      assert.deepEqual(backlog, { jobs_ready: 2, oldest: earlier, events_ready: 1, overdue: 1 });

      let blockBacklog = false;
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          prepareCompiledQuery: undefined,
          prepare(sql) {
            if (blockBacklog && sql.includes("jobs_ready")) throw new Error("Too many subrequests");
            return database.prepare(sql);
          },
        },
        transport: { async send() {} },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const run = () => runtime.schedule.runDue({ now, catchupOnly: true, limit: 1, maxPasses: 1 });
      const first = await run();
      assert.equal(first.queueReady, 1);
      assert.equal(first.queueOldestReadyAt, now);
      assert.equal(first.eventsDispatched, 1);
      const drained = await exhaustBackgroundBacklog(first, run);
      assert.equal(drained.queueDispatched, 2);
      assert.equal(drained.queueReady, 0);
      assert.equal(drained.queueOldestReadyAt, null);
      assert.equal(drained.eventsReady, 0);
      assert.equal(drained.schedulesOverdue, 1);
      assert.equal(await jobStatus(database, "later"), "recorded");
      assert.deepEqual(await database.prepare("select status from event_deliveries where id='later-delivery'").first(), {
        status: "dispatch_failed",
      });
      blockBacklog = true;
      const unavailable = await run();
      assert.equal(unavailable.backlogUnavailable, true);
    } finally {
      database.close();
    }
  });

  it("keeps draining past the old 21000 row cap until the callback stops", async () => {
    let calls = 0;
    const result = await exhaustBackgroundBacklog(
      emptyCycle({ queueReady: 100, queueDispatched: 1_000 }),
      async () => {
        calls += 1;
        if (calls >= 25) return emptyCycle({ queueReady: 0, queueDispatched: 1_000 });
        return emptyCycle({ queueReady: 100, queueDispatched: 1_000 });
      },
    );
    assert.equal(calls, 25);
    assert.equal(result.queueDispatched, 26_000);
  });

  it("stops a catch-up pass at the drain deadline and skips a failed queue key", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-drain-bound-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const sent: string[] = [];
    const transport = {
      async send() {},
      async sendBatch(messages: ReadonlyArray<{ queueKey?: string }>) {
        const key = messages[0]?.queueKey ?? "";
        sent.push(key);
        if (key === "bad") throw new Error("Memory Queue is not configured: bad");
      },
    };
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default", "good", "bad"])),
        capabilities: rejectingCapabilities,
      });
      const now = "2026-10-17T00:00:00.000Z";
      await insertReadyJobs(database, [
        ["bad-old", "bad", "2026-10-16T00:00:00.000Z"],
        ["good-1", "good", "2026-10-16T01:00:00.000Z"],
        ["bad-new", "bad", "2026-10-16T02:00:00.000Z"],
      ]);
      const skipped = await runtime.schedule.runDue({
        now,
        limit: 1,
        maxPasses: 2,
        catchupOnly: true,
        drain: {
          drainUntilMs: Date.now() + 60_000,
          failedQueueKeys: new Set<string>(),
          stop: { current: false },
        },
      });
      assert.equal(skipped.queueDispatched, 1);
      assert.deepEqual(sent, ["bad", "good"]);
      assert.equal(await jobStatus(database, "bad-old"), "dispatch_failed");
      assert.equal(await jobStatus(database, "bad-new"), "recorded");
      assert.equal(await jobStatus(database, "good-1"), "dispatched");

      await insertReadyJobs(database, [
        ["late-1", "good", now],
        ["late-2", "good", now],
      ]);
      const expired = await runtime.schedule.runDue({
        now,
        limit: 1,
        maxPasses: 5,
        catchupOnly: true,
        drain: {
          drainUntilMs: Date.now() - 1,
          failedQueueKeys: new Set<string>(),
          stop: { current: false },
        },
      });
      assert.equal(expired.queueDispatched, 0);
      assert.equal(await jobStatus(database, "late-1"), "recorded");
      assert.equal(await jobStatus(database, "late-2"), "recorded");
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("isolates a failed queue across Jobs and Events without a supplied drain controller", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const sent: string[] = [];
    const lines: string[] = [];
    t.mock.method(console, "info", (line: string) => lines.push(line));
    let unavailable = true;
    try {
      await applySchema(database);
      await insertReadyJobs(database, [
        ["bad-job", "bad", "2026-10-16T00:00:00.000Z"],
        ["good-job", "default", now],
      ]);
      await database.prepare(
        "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,occurred_at,created_at) values ('isolation-event','demo.event',1,'{}','[]','recorded',?,?)",
      ).bind(now, now).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values ('bad-event','isolation-event','demo.bad','bad','recorded',3,0,?,?,?),('good-event','isolation-event','demo.good','default','recorded',3,0,?,?,?)",
      ).bind("2026-10-16T00:00:00.000Z", now, now, now, now, now).run();
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send(body, options) {
            const kind = (body as { kind: string }).kind;
            sent.push(`${kind}:${options?.queueKey}`);
            if (options?.queueKey === "bad" && unavailable) throw new Error("Queue is not configured: bad");
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default", "bad"])),
        capabilities: rejectingCapabilities,
      });
      const first = await runtime.schedule.runDue({ now, limit: 1, maxPasses: 2, catchupOnly: true });
      assert.deepEqual(sent, ["job:bad", "event-delivery:default", "job:default"]);
      assert.equal(first.queueDispatchFailed, 1);
      assert.equal(first.queueDispatched, 1);
      assert.equal(first.eventsDispatched, 1);
      assert.equal(first.queueReady, 0);
      assert.equal(first.eventsReady, 0);
      assert.match(lines.join("\n"), /\[queue \/ catchup-send\] queue=bad result=unconfirmed .*reason=Queue is not configured: bad/);
      unavailable = false;
      const next = await runtime.schedule.runDue({ now, catchupOnly: true });
      assert.equal(next.queueDispatched, 1);
      assert.equal(next.eventsDispatched, 1);
    } finally {
      database.close();
    }
  });

  it("continues selecting healthy queues within the D1 bind limit after many queue failures", async () => {
    const { Miniflare } = await import("miniflare");
    const { createWorkersD1Database } = await import("@platform/database/d1.ts");
    const miniflare = new Miniflare({ workers: [{ config: {
      name: "background-queue-isolation",
      compatibilityDate: "2025-01-01",
      manifest: {
        mainModule: "index.js",
        modulesRoot: "/",
        modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } },
      },
      env: { DB: { type: "d1", id: crypto.randomUUID() } },
    } }] });
    const now = "2026-10-17T00:00:00.000Z";
    const failedQueues = Array.from({ length: 100 }, (_, index) => `queue-${index}`);
    try {
      const database = createWorkersD1Database(await miniflare.getD1Database("DB"));
      await applySchema(database);
      await insertReadyJobs(database, [["healthy", "default", now], ["unavailable", failedQueues[0], now]]);
      await database.batch([
        database.prepare(
          "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,occurred_at,created_at) values ('d1-event','demo.event',1,'{}','[]','recorded',?,?)",
        ).bind(now, now),
        database.prepare(
          "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values ('d1-delivery','d1-event','demo.listener','default','recorded',3,0,?,?,?)",
        ).bind(now, now, now),
      ]);
      const runtime = createBackgroundRuntime({
        database: withD1ParameterLimit(database),
        transport: { async send() {} },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default", ...failedQueues])),
        capabilities: rejectingCapabilities,
      });
      const result = await runtime.schedule.runDue({
        now,
        catchupOnly: true,
        drain: { failedQueueKeys: new Set(failedQueues), stop: { current: false } },
      });
      assert.equal(result.queueDispatched, 1);
      assert.equal(result.eventsDispatched, 1);
      assert.equal(result.backlogUnavailable, undefined);
      assert.equal(result.eventsReady, 0);
      assert.equal(await jobStatus(database, "unavailable"), "recorded");
    } finally {
      await miniflare.dispose();
    }
  });

  it("discards scanned slots paused or rescheduled before the heartbeat claims them", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const slot = "2026-11-16T00:00:00.000Z";
    const next = "2026-11-16T00:01:00.000Z";
    try {
      await applySchema(database);
      const schedules = ["demo.pause", "demo.resume"].map(key =>
        defineSchedule({ key, cron: "* * * * *", replaySafety: "idempotent" }));
      let calls = 0;
      const catalog = createStaticBackgroundCatalog(defineBackground({
        queues: backgroundWithQueues(["default"]).queues, jobs: [], events: defineEvents([]), subscribers: [],
        schedules: schedules.map(definition => defineScheduleModule({
          definition, loadHandler: async () => defineScheduleHandler(definition, {
            required: [], create: () => async () => { calls++; },
          }),
        })),
      }));
      for (const schedule of schedules) {
        await database.prepare("insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,1,1,60,?,?,?)")
          .bind(schedule.key, slot, slot, slot).run();
      }
      await database.prepare("insert into schedule_runs (id,schedule_key,scheduled_at,trigger_source,status,attempt_count,created_at,updated_at) values ('previous','demo.resume',?,'cron','consume_failed',1,?,?)")
        .bind(slot, slot, slot).run();
      const runtime = createBackgroundRuntime({
        database, transport: { async send() {} }, capabilities: rejectingCapabilities,
        catalog: {
          ...catalog,
          async resolveSchedule(key) {
            if (key === "demo.pause") {
              await database.prepare("update schedule_definitions set enabled=0,paused=1 where schedule_key=?").bind(key).run();
            } else {
              await database.prepare("update schedule_definitions set next_run_at=? where schedule_key=?").bind(next, key).run();
            }
            return catalog.resolveSchedule(key);
          },
        },
      });
      await runtime.schedule.runDue({ now: slot });
      assert.equal(calls, 0);
      assert.deepEqual((await database.prepare("select id,status,attempt_count from schedule_runs").all()).results,
        [{ id: "previous", status: "consume_failed", attempt_count: 1 }]);
    } finally {
      database.close();
    }
  });

  it("does not start a due schedule after the drain deadline", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-schedule-deadline-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const schedule = defineSchedule({
      key: "demo.deadline",
      cron: "0 * * * *",
      replaySafety: "idempotent",
    });
    const dueAt = "2026-10-16T00:00:00.000Z";
    const now = "2026-10-17T00:00:00.000Z";
    try {
      const database = await app.database();
      await applySchema(database);
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,?,?,?,?,?,?)",
      ).bind(schedule.key, 1, 1, 3600, dueAt, dueAt, dueAt).run();
      const runtime = createBackgroundRuntime({
        database,
        transport: { async send() {} },
        catalog: createStaticBackgroundCatalog(defineBackground({
          queues: defineQueues([
            defineQueue({
              key: "default",
              transport: { maxDeliveryAttempts: 3, deadLetter: true },
            }),
          ]),
          jobs: [],
          events: defineEvents([]),
          subscribers: [],
          schedules: [
            defineScheduleModule({
              definition: schedule,
              loadHandler: async () =>
                defineScheduleHandler(schedule, {
                  required: [],
                  create: () => async () => undefined,
                }),
            }),
          ],
        })),
        capabilities: rejectingCapabilities,
      });
      const cycle = await runtime.schedule.runDue({
        now,
        drain: {
          drainUntilMs: Date.now() - 1,
          failedQueueKeys: new Set<string>(),
          stop: { current: false },
        },
      });
      assert.equal(cycle.schedulesClaimed, 0);
      const row = await database
        .prepare("select next_run_at as nextRunAt from schedule_definitions where schedule_key=?")
        .bind(schedule.key)
        .first<{ nextRunAt: string }>();
      assert.equal(row?.nextRunAt, dueAt);
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,?,?,?,?,?,?)",
      ).bind("demo.unreadable", 1, 1, 3600, dueAt, "not-a-time", dueAt).run();
      await runtime.schedule.runDue({
        now,
        drain: {
          drainUntilMs: Date.now() - 1,
          failedQueueKeys: new Set<string>(),
          stop: { current: false },
        },
      });
      const unreadable = await database
        .prepare("select enabled from schedule_definitions where schedule_key=?")
        .bind("demo.unreadable")
        .first<{ enabled: number }>();
      assert.equal(unreadable?.enabled, 1);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("runs a due schedule before recovering a stale job", async t => {
    const logs = t.mock.method(console, "info", () => {});
    const directory = await mkdtemp(join(tmpdir(), "sitenera-schedule-before-recover-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const dueAt = "2026-10-16T00:00:00.000Z";
    const now = "2026-10-17T00:00:00.000Z";
    const schedule = defineSchedule({
      key: "demo.before-recover",
      cron: "0 * * * *",
      replaySafety: "idempotent",
    });
    const job = defineJob({
      key: "demo.stale",
      payloadVersion: 1,
      delivery: "persistent",
      defaultQueueKey: "default",
      maxAttempts: 3,
      replaySafety: "idempotent",
      payload: s.object({}),
    });
    let seen = "";
    try {
      const database = await app.database();
      await applySchema(database);
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,?,?,?,?,?,?)",
      ).bind(schedule.key, 1, 1, 3600, dueAt, dueAt, dueAt).run();
      await database.prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        "stale", "default", job.key, "{}", 1, "dispatching", dueAt, dueAt, 3, 0, "idempotent", dueAt, dueAt,
      ).run();
      const runtime = createBackgroundRuntime({
        database,
        transport: { async send() {}, async sendBatch() {} },
        catalog: createStaticBackgroundCatalog(defineBackground({
          queues: defineQueues([
            defineQueue({ key: "default", transport: { maxDeliveryAttempts: 3, deadLetter: true } }),
          ]),
          jobs: [
            defineJobModule({
              definition: job,
              loadHandler: async () => defineJobHandler(job, { required: [], create: () => async () => undefined }),
            }),
          ],
          events: defineEvents([]),
          subscribers: [],
          schedules: [
            defineScheduleModule({
              definition: schedule,
              loadHandler: async () => defineScheduleHandler(schedule, {
                required: [],
                create: () => async () => {
                  const row = await database
                    .prepare("select status from queue_job_records where id=?")
                    .bind("stale")
                    .first<{ status: string }>();
                  seen = row?.status ?? "";
                },
              }),
            }),
          ],
        })),
        capabilities: rejectingCapabilities,
      });
      const cycle = await runtime.schedule.runDue({ now });
      assert.equal(seen, "dispatching");
      assert.equal(cycle.schedulesDispatched, 1);
      assert.ok(cycle.queueRecovered >= 1);
      const lines = logs.mock.calls.map(call => String(call.arguments[0]));
      assert.ok(lines.some(line => line.includes("[queue / stale-recovery] dispatching_to_consume_failed=1")));
      assert.ok(lines.some(line => line.includes("[queue / catchup-send] queue=default result=accepted consume_failed=1")));
      assert.notEqual(await jobStatus(database, "stale"), "dispatching");
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("sends a ready event before the next job pass", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-fair-catchup-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const now = "2026-10-17T00:00:00.000Z";
    const sent: string[] = [];
    try {
      const database = await app.database();
      await applySchema(database);
      await insertReadyJobs(database, [
        ["job-a", "default", now],
        ["job-b", "default", now],
      ]);
      await database.prepare(
        "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,dedupe_key,occurred_at,trace_id,created_at) values (?,?,?,?,?,?,?,?,?,?)",
      ).bind("event-1", "demo.happened", 1, "{}", "[]", "recorded", "fair-1", now, "trace-fair", now).run();
      await database.prepare(
        "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)",
      ).bind("delivery-1", "event-1", "demo.listener", "default", "recorded", 3, 0, now, now, now).run();
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {},
          async sendBatch(messages: ReadonlyArray<{ body: { kind?: string } }>) {
            sent.push(messages[0]?.body.kind ?? "");
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const cycle = await runtime.schedule.runDue({
        now,
        limit: 1,
        maxPasses: 2,
        catchupOnly: true,
      });
      assert.deepEqual(sent.slice(0, 2), ["job", "event-delivery"]);
      assert.equal(cycle.queueDispatched, 2);
      assert.equal(cycle.eventsDispatched, 1);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("stops the hold when a due schedule hits the platform limit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-schedule-limit-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const dueAt = "2026-10-16T00:00:00.000Z";
    const now = "2026-10-17T00:00:00.000Z";
    const schedule = defineSchedule({
      key: "demo.limit",
      cron: "0 * * * *",
      replaySafety: "idempotent",
    });
    const stop = { current: false };
    try {
      const database = await app.database();
      await applySchema(database);
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,?,?,?,?,?,?)",
      ).bind(schedule.key, 1, 1, 3600, dueAt, dueAt, dueAt).run();
      await insertReadyJobs(database, [["after-limit", "default", now]]);
      const runtime = createBackgroundRuntime({
        database,
        transport: { async send() {}, async sendBatch() {} },
        catalog: createStaticBackgroundCatalog(defineBackground({
          queues: defineQueues([
            defineQueue({ key: "default", transport: { maxDeliveryAttempts: 3, deadLetter: true } }),
          ]),
          jobs: [],
          events: defineEvents([]),
          subscribers: [],
          schedules: [
            defineScheduleModule({
              definition: schedule,
              loadHandler: async () => defineScheduleHandler(schedule, {
                required: [],
                create: () => async () => {
                  throw new Error("Worker exceeded resource limits");
                },
              }),
            }),
          ],
        })),
        capabilities: rejectingCapabilities,
      });
      const cycle = await runtime.schedule.runDue({
        now,
        drain: {
          drainUntilMs: Date.now() + 60_000,
          failedQueueKeys: new Set<string>(),
          stop,
        },
      });
      assert.equal(stop.current, true);
      assert.equal(cycle.schedulesFailed, 1);
      assert.equal(cycle.queueDispatched, 0);
      assert.equal(cycle.backlogUnavailable, true);
      assert.equal(await jobStatus(database, "after-limit"), "recorded");
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a completed Schedule successful when clock advancement hits the platform limit", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const schedule = defineSchedule({ key: "demo.advance", cron: "0 * * * *", replaySafety: "idempotent" });
    let handlers = 0;
    let failClockWrite = true;
    let sends = 0;
    try {
      await applySchema(database);
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,1,1,3600,?,?,?)",
      ).bind(schedule.key, now, now, now).run();
      await insertReadyJobs(database, [["after-advance-limit", "default", now]]);
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          prepare(sql) {
            if (failClockWrite && /update "schedule_definitions" set "last_scheduled_at"/i.test(sql)) {
              throw new Error("Too many subrequests");
            }
            return database.prepare(sql);
          },
        },
        transport: { async send() { sends += 1; } },
        catalog: createStaticBackgroundCatalog(defineBackground({
          queues: backgroundWithQueues(["default"]).queues,
          jobs: [],
          events: defineEvents([]),
          subscribers: [],
          schedules: [defineScheduleModule({
            definition: schedule,
            loadHandler: async () => defineScheduleHandler(schedule, {
              required: [], create: () => async () => { handlers += 1; },
            }),
          })],
        })),
        capabilities: rejectingCapabilities,
      });
      const cycle = await runtime.schedule.runDue({ now });
      assert.equal(cycle.schedulesClaimed, 1);
      assert.equal(cycle.schedulesDispatched, 1);
      assert.equal(cycle.schedulesFailed, 0);
      assert.equal(cycle.backlogUnavailable, true);
      assert.equal(sends, 0);
      failClockWrite = false;
      const retry = await runtime.schedule.runDue({ now });
      assert.equal(retry.schedulesClaimed, 0);
      assert.equal(retry.schedulesDispatched, 0);
      assert.equal(retry.schedulesOverdue, 0);
      assert.equal(retry.queueDispatched, 1);
      assert.equal(handlers, 1);
    } finally {
      database.close();
    }
  });

  it("stops before catch-up when disabling an invalid Schedule clock hits the platform limit", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const warnings: string[] = [];
    t.mock.method(console, "warn", (line: string) => warnings.push(line));
    try {
      await applySchema(database);
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values ('demo.invalid',1,1,3600,?,'2000-invalid',?)",
      ).bind(now, now).run();
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          prepare(sql) {
            if (/update "schedule_definitions" set "enabled"/i.test(sql)) throw new Error("Too many subrequests");
            return database.prepare(sql);
          },
        },
        transport: { async send() { assert.fail("must stop before dispatch"); } },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const result = await runtime.schedule.runDue({ now });
      assert.equal(result.backlogUnavailable, true);
      assert.match(warnings.join("\n"), /\[schedule \/ clock-repair-limited\].*schedule=demo.invalid/);
    } finally {
      database.close();
    }
  });

  it("keeps completed Schedule runs when a later due page hits the platform limit", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const schedule = defineSchedule({ key: "demo.due", cron: "0 * * * *", replaySafety: "idempotent" });
    const warnings: string[] = [];
    t.mock.method(console, "warn", (line: string) => warnings.push(line));
    try {
      await applySchema(database);
      for (const key of ["demo.a-missing", schedule.key, "demo.z-later"]) {
        await database.prepare(
          "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,1,1,3600,?,?,?)",
        ).bind(key, now, now, now).run();
      }
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          prepare(sql) {
            if (sql.includes("next_run_at>?")) throw new Error("Too many subrequests");
            return database.prepare(sql);
          },
        },
        transport: { async send() { assert.fail("must stop before dispatch"); } },
        catalog: createStaticBackgroundCatalog(defineBackground({
          queues: backgroundWithQueues(["default"]).queues,
          jobs: [],
          events: defineEvents([]),
          subscribers: [],
          schedules: [defineScheduleModule({
            definition: schedule,
            loadHandler: async () => defineScheduleHandler(schedule, { required: [], create: () => async () => {} }),
          })],
        })),
        capabilities: rejectingCapabilities,
      });
      const result = await runtime.schedule.runDue({ now, limit: 2 });
      assert.deepEqual(await database.prepare("select status from schedule_runs where schedule_key=?").bind(schedule.key).first(), { status: "completed" });
      assert.equal(result.schedulesClaimed, 1);
      assert.equal(result.schedulesDispatched, 1);
      assert.equal(result.backlogUnavailable, true);
      assert.match(warnings.join("\n"), /\[schedule \/ scan-limited\]/);
    } finally {
      database.close();
    }
  });

  it("keeps confirmed Job sends when Event selection hits the limit in the same pass", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const sent: unknown[] = [];
    const warnings: string[] = [];
    t.mock.method(console, "warn", (line: string) => warnings.push(line));
    try {
      await applySchema(database);
      await insertReadyJobs(database, [["confirmed-before-limit", "default", now]]);
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          prepare(sql) {
            if (sql.includes("partition by subscriber_key")) throw new Error("Too many subrequests");
            return database.prepare(sql);
          },
        },
        transport: { async send(message) { sent.push(message); } },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const result = await runtime.schedule.runDue({ now, catchupOnly: true, maxPasses: 2 });
      assert.equal(sent.length, 1);
      assert.equal(await jobStatus(database, "confirmed-before-limit"), "dispatched");
      assert.equal(result.queueDispatched, 1);
      assert.equal(result.eventsDispatchFailed, 0);
      assert.equal(result.backlogUnavailable, true);
      assert.match(warnings.join("\n"), /\[event \/ catchup-limited\]/);
    } finally {
      database.close();
    }
  });

  it("keeps Job recovery counted when Event recovery hits the platform limit", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:10:00.000Z";
    const warnings: string[] = [];
    t.mock.method(console, "warn", (line: string) => warnings.push(line));
    try {
      await applySchema(database);
      await insertReadyJobs(database, [["stale-before-limit", "default", "2026-10-17T00:00:00.000Z"]]);
      await database.prepare("update queue_job_records set status='dispatched' where id='stale-before-limit'").run();
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          prepare(sql) {
            if (sql.includes("as replay_safety") && sql.includes("event_deliveries")) throw new Error("Too many subrequests");
            return database.prepare(sql);
          },
        },
        transport: { async send() { assert.fail("must stop before dispatch"); } },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const result = await runtime.schedule.runDue({ now, skipSchedules: true, maxPasses: 2 });
      assert.equal(await jobStatus(database, "stale-before-limit"), "consume_failed");
      assert.equal(result.queueRecovered, 1);
      assert.equal(result.queueDispatched, 0);
      assert.equal(result.backlogUnavailable, true);
      assert.match(warnings.join("\n"), /\[event \/ recovery-limited\]/);
    } finally {
      database.close();
    }
  });

  it("restores the original Job status when catch-up stops after claiming", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const controller = new AbortController();
    const sent: unknown[] = [];
    try {
      await applySchema(database);
      await insertReadyJobs(database, [["stop-after-claim", "default", now]]);
      await database.prepare("update queue_job_records set status='consume_failed' where id='stop-after-claim'").run();
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          async batch(statements) {
            const result = await database.batch(statements);
            if (await jobStatus(database, "stop-after-claim") === "dispatching") controller.abort();
            return result;
          },
        },
        transport: { async send(message) { sent.push(message); } },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const result = await runtime.schedule.runDue({ now, catchupOnly: true, signal: controller.signal });
      assert.equal(controller.signal.aborted, true);
      assert.deepEqual(sent, []);
      assert.equal(result.queueDispatched, 0);
      assert.equal(result.queueDispatchFailed, 0);
      assert.equal(await jobStatus(database, "stop-after-claim"), "consume_failed");
    } finally {
      database.close();
    }
  });

  it("preserves partial transport outcomes when catch-up settlement fails", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    let sent = 0;
    let rejectedSettlement = false;
    const errors: string[] = [];
    t.mock.method(console, "error", (line: string) => errors.push(line));
    try {
      await applySchema(database);
      await insertReadyJobs(database, [["a-confirmed", "default", now], ["b-unconfirmed", "default", now]]);
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          async batch(statements) {
            if (sent && !rejectedSettlement) {
              rejectedSettlement = true;
              throw new Error("database settlement unavailable");
            }
            return database.batch(statements);
          },
        },
        transport: {
          async send() { assert.fail("expected batch send"); },
          async sendBatch(messages) {
            sent += 1;
            assert.equal(messages.length, 2);
            throw new QueueBatchSendError(messages.slice(1), new Error("queue is not configured"));
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const result = await runtime.schedule.runDue({ now, catchupOnly: true, maxPasses: 3 });
      assert.equal(rejectedSettlement, true);
      assert.equal(sent, 1);
      assert.equal(result.queueDispatched, 1);
      assert.equal(result.queueDispatchFailed, 1);
      assert.equal(result.backlogUnavailable, true);
      assert.equal(await jobStatus(database, "a-confirmed"), "dispatching");
      assert.equal(await jobStatus(database, "b-unconfirmed"), "dispatch_failed");
      assert.match(errors.join("\n"), /\[queue \/ catchup-settlement\].*database settlement unavailable/);
    } finally {
      database.close();
    }
  });

  it("reports catch-up claim limits even without an explicit drain controller", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const now = "2026-10-17T00:00:00.000Z";
    const warnings: string[] = [];
    let claimLimited = false;
    let eventLookups = 0;
    t.mock.method(console, "warn", (line: string) => warnings.push(line));
    try {
      await applySchema(database);
      await insertReadyJobs(database, [["unclaimed-on-limit", "default", now]]);
      const runtime = createBackgroundRuntime({
        database: {
          ...database,
          prepare(sql) {
            if (sql.includes("partition by subscriber_key")) eventLookups += 1;
            return database.prepare(sql);
          },
          async batch(statements) {
            if (!claimLimited) {
              claimLimited = true;
              throw new Error("Too many subrequests");
            }
            return database.batch(statements);
          },
        },
        transport: { async send() { assert.fail("must stop before dispatch"); } },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const result = await runtime.schedule.runDue({ now, catchupOnly: true });
      assert.equal(claimLimited, true);
      assert.equal(result.backlogUnavailable, true);
      assert.equal(eventLookups, 0);
      assert.equal(await jobStatus(database, "unclaimed-on-limit"), "recorded");
      assert.match(warnings.join("\n"), /\[queue \/ catchup-limited\].*phase=claim/);
    } finally {
      database.close();
    }
  });

  it("marks an unsent claim failed when the platform limit is hit and does not throw", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-platform-limit-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    let calls = 0;
    const stop = { current: false };
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: {
          async send() {
            calls += 1;
            throw new Error("Worker exceeded resource limits");
          },
        },
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const now = "2026-10-17T00:00:00.000Z";
      await insertReadyJobs(database, [["limited", "default", now]]);
      const cycle = await runtime.schedule.runDue({
        now,
        limit: 10,
        maxPasses: 3,
        catchupOnly: true,
        drain: {
          failedQueueKeys: new Set<string>(),
          stop,
        },
      });
      assert.equal(calls, 1);
      assert.equal(stop.current, true);
      assert.equal(cycle.queueDispatched, 0);
      assert.equal(cycle.backlogUnavailable, true);
      assert.equal(await jobStatus(database, "limited"), "dispatch_failed");
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not claim rows while the memory queue is past four times concurrency", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-memory-depth-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const transport = createMemoryQueueRuntime(
      [{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }],
      { concurrency: 1 },
    );
    try {
      const database = await app.database();
      await applySchema(database);
      for (let index = 0; index < 5; index += 1) {
        await transport.send({ id: index }, { queueKey: "default" });
      }
      assert.ok(transport.depth() > transport.backpressureLimit());
      const runtime = createBackgroundRuntime({
        database,
        transport,
        catalog: createStaticBackgroundCatalog(backgroundWithQueues(["default"])),
        capabilities: rejectingCapabilities,
      });
      const now = "2026-10-17T00:00:00.000Z";
      await insertReadyJobs(database, [["held", "default", now]]);
      const cycle = await runtime.schedule.runDue({ now, limit: 10, catchupOnly: true });
      assert.equal(cycle.queueDispatched, 0);
      assert.equal(await jobStatus(database, "held"), "recorded");
    } finally {
      await transport.close();
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not claim the heartbeat a second time when the drain deadline has passed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-no-renew-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const backgroundSource = await readFile(
      new URL("../src/service/background.ts", import.meta.url),
      "utf8",
    );
    const workersSource = await readFile(
      new URL("../src/queue/workers-consumer.ts", import.meta.url),
      "utf8",
    );
    assert.equal(backgroundSource.includes("const renewed = await coordination.claim"), false);
    assert.equal(workersSource.includes("const renewed = await coordination.claim"), false);
    assert.equal(backgroundSource.includes("previous.schedulesOverdue"), false);
    assert.equal(workersSource.includes("previous.schedulesOverdue"), false);
    try {
      const database = await app.database();
      const schema = renderSqlSchema([
        ...queueTables,
        ...eventTables,
        ...scheduleTables,
        ...storageTables,
      ]);
      for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
        await database.prepare(statement).run();
      }
      await syncBackgroundDefinitions(database, { now: "2026-10-17T10:00:00.000Z" });
      let claims = 0;
      const host = {
        ...app,
        platform: app.platform,
        database: () => app.database(),
        coordination: async () => {
          const coordination = await app.coordination();
          return {
            ...coordination,
            claim: async (key: string, ttlMs: number) => {
              claims += 1;
              return coordination.claim(key, ttlMs);
            },
          };
        },
      };
      await runBackgroundTick(host, {
        now: "2026-10-17T10:30:00.000Z",
        lockTtlMs: 1,
        maxPasses: 1,
      });
      assert.equal(claims, 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const second = await runWorkersScheduled(
        { scheduledTime: Date.parse("2026-10-17T10:30:01.000Z"), cron: "* * * * *" },
        app,
        { lockTtlMs: 1 },
      );
      assert.equal(second.schedulesDispatched, 0);
      const coordination = await app.coordination();
      assert.equal((await coordination.diagnostics()).claimSuccesses, 2);
    } finally {
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("logs a cycle only when a counter is above zero", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-cycle-log-"));
    const app = createServiceAppContext({
      environment: { DATABASE_FILE: join(directory, "default.sqlite"), NODE_ENV: "test" },
      deployment: "standalone",
      mode: "test",
    });
    const lines: string[] = [];
    const original = console.info;
    console.info = (message?: unknown) => {
      lines.push(String(message));
    };
    const cycleLines = () => lines.filter((line) => line.includes("[schedule / cycle]"));
    try {
      const database = await app.database();
      await applySchema(database);
      const runtime = createBackgroundRuntime({
        database,
        transport: { async send() {} },
        catalog: createStaticBackgroundCatalog(defineBackground({
          queues: defineQueues([
            defineQueue({
              key: "default",
              transport: { maxDeliveryAttempts: 3, deadLetter: true },
            }),
          ]),
          jobs: [],
          events: defineEvents([]),
          subscribers: [],
          schedules: [],
        })),
        capabilities: rejectingCapabilities,
      });
      const now = "2026-10-17T00:00:00.000Z";
      await runtime.schedule.runDue({ now });
      assert.deepEqual(cycleLines(), []);
      await database.prepare(
        "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,updated_at) values (?,?,?,?,?,?,?)",
      ).bind("demo.idle", 1, 1, 3600, now, now, now).run();
      await runtime.schedule.runDue({ now });
      assert.match(cycleLines().at(-1) ?? "", /schedulesOverdue=1/);
    } finally {
      console.info = original;
      await (await app.database()).close?.();
      await rm(directory, { recursive: true, force: true });
    }
  });

function emptyCycle(
  overrides: Partial<{
    queueReady: number;
    queueDispatched: number;
  }> = {},
) {
  return {
    schedulesClaimed: 0,
    schedulesDispatched: 0,
    schedulesFailed: 0,
    schedulesOverdue: 0,
    eventsRecovered: 0,
    eventsDispatched: 0,
    eventsDispatchFailed: 0,
    eventsReady: 0,
    queueRecovered: 0,
    queueDispatched: overrides.queueDispatched ?? 0,
    queueDispatchFailed: 0,
    queueReady: overrides.queueReady ?? 0,
    queueOldestReadyAt: null,
    jobsCleaned: 0,
    eventsCleaned: 0,
    schedulesCleaned: 0,
  };
}

const rejectingCapabilities = {
  async get(name: string) {
    throw new Error(`Unexpected capability: ${name}`);
  },
};

async function applySchema(database: {
  prepare(sql: string): { run(): Promise<unknown> };
}) {
  const schema = renderSqlSchema([...queueTables, ...eventTables, ...scheduleTables]);
  for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
    await database.prepare(statement).run();
  }
}

function backgroundWithEvent(
  event: ReturnType<typeof defineEvent>,
  subscriber: ReturnType<typeof defineEventSubscriber>,
  handle: (payload: { id: string }) => void,
) {
  return defineBackground({
    queues: defineQueues([
      defineQueue({
        key: "default",
        transport: { maxDeliveryAttempts: 3, deadLetter: true },
      }),
    ]),
    jobs: [],
    events: defineEvents([event]),
    subscribers: [
      defineSubscriberModule({
        definition: subscriber,
        loadHandler: async () =>
          defineSubscriberHandler(subscriber, {
            required: [],
            create: () => async (payload) => {
              handle(payload as { id: string });
            },
          }),
      }),
    ],
    schedules: [],
  });
}

async function assertNoEventRows(database: {
  prepare(sql: string): { first<T>(): Promise<T | null> };
}) {
  for (const table of ["event_log", "event_deliveries", "event_delivery_attempts"]) {
    const count = await database
      .prepare(`select count(*) as count from ${table}`)
      .first<{ count: number }>();
    assert.equal(Number(count?.count ?? 0), 0, table);
  }
}

function backgroundWithJob(job: ReturnType<typeof defineJob>) {
  return defineBackground({
    queues: defineQueues([
      defineQueue({
        key: "default",
        transport: { maxDeliveryAttempts: 3, deadLetter: true },
      }),
    ]),
    jobs: [
      defineJobModule({
        definition: job,
        loadHandler: async () =>
          defineJobHandler(job, {
            required: [],
            create: () => async () => undefined,
          }),
      }),
    ],
    events: defineEvents([]),
    subscribers: [],
    schedules: [],
  });
}

function backgroundWithQueues(keys: readonly string[]) {
  return defineBackground({
    queues: defineQueues(
      keys.map((key) =>
        defineQueue({
          key,
          transport: { maxDeliveryAttempts: 3, deadLetter: true },
        }),
      ),
    ),
    jobs: [],
    events: defineEvents([]),
    subscribers: [],
    schedules: [],
  });
}

async function insertReadyJobs(
  database: {
    prepare(sql: string): {
      bind(...values: unknown[]): { run(): Promise<unknown> };
    };
  },
  rows: ReadonlyArray<readonly [string, string, string]>,
) {
  for (const [id, queueKey, at] of rows) {
    await database
      .prepare(
        "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,run_at,available_at,retry_limit,attempt_count,replay_safety,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(id, queueKey, `demo.${id}`, "{}", 1, "recorded", at, at, 3, 0, "idempotent", at, at)
      .run();
  }
}

async function jobStatus(
  database: {
    prepare(sql: string): {
      bind(...values: unknown[]): { first<T>(): Promise<T | null> };
    };
  },
  id: string,
) {
  const row = await database
    .prepare("select status from queue_job_records where id=?")
    .bind(id)
    .first<{ status: string }>();
  return row?.status;
}
