import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import {
  cancelAdminQueueJobs,
  listAdminQueueJobs,
  readAdminQueueJob,
  readAdminQueueRegistry,
  readAdminQueueRuntime,
  replayAdminQueueJobs,
} from "@service/common/queue/admin.ts";
import type { Queue } from "@service/common/queue/model/contracts.ts";
import { queueTables } from "@service/common/queue/tables.ts";
import { parseRequestPart, type RequestContext } from "@service/common/route/controller.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";

describe("queue admin", () => {
  it("seeks by job key and cursor and excludes jobs before the verification window", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(queueTables));
      const createdAt = "2026-11-20T00:00:00.000Z";
      await insertJob(database, { id: "historic", status: "completed", createdAt: "2026-11-19T23:59:59.999Z" });
      for (const id of ["job-1", "job-2", "job-3"]) {
        await insertJob(database, { id, status: "completed", createdAt });
      }
      await insertJob(database, { id: "other", status: "completed", jobKey: "other.send", createdAt });
      let sql = "";
      const observed: Database = {
        ...database,
        prepare(query) {
          sql = query;
          return database.prepare(query);
        },
      };
      const query = { jobKey: ["mail.send"], view: ["verification"], createdFrom: [createdAt], limit: ["2"] };
      const first = (await listAdminQueueJobs(context(observed, { query }))).data;
      assert.deepEqual(first.items.map(job => job.id), ["job-3", "job-2"]);
      const second = (await listAdminQueueJobs(context(observed, {
        query: { ...query, cursor: [first.nextCursor!] },
      }))).data;
      assert.deepEqual(second.items.map(job => job.id), ["job-1"]);
      assert.equal(second.nextCursor, undefined);
      const plan = await database.prepare("explain query plan " + sql)
        .bind("mail.send", createdAt, createdAt, "job-2", 3)
        .all<{ detail: string }>();
      const steps = plan.results.map(row => row.detail).join("\n");
      assert.match(steps, /queue_job_records_job_created_idx/);
      assert.doesNotMatch(steps, /TEMP B-TREE/i);
    } finally {
      database.close();
    }
  });

  it("pages through verification jobs without reading payloads or recomputing totals", async () => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    try {
      database.execute(renderSqlSchema(queueTables));
      const createdAt = "2026-01-01T00:00:00.000Z";
      const ids = Array.from({ length: 205 }, (_, index) => `job-${String(index).padStart(3, "0")}`);
      for (const id of ids) await insertJob(database, { id, status: "completed", createdAt });
      await insertJob(database, { id: "other-job", jobKey: "other.send", status: "completed", createdAt });
      const statements: string[] = [];
      const observed: Database = {
        ...database,
        prepare(sql) {
          statements.push(sql);
          return database.prepare(sql);
        },
      };
      async function readPages(view?: string) {
        let cursor: string | undefined;
        const jobs = [];
        do {
          const { data } = await listAdminQueueJobs(context(observed, {
            query: {
              limit: ["100"], jobKey: ["mail.send"],
              ...(view ? { view: [view] } : {}),
              ...(cursor ? { cursor: [cursor] } : {}),
            },
          }));
          if (!view) {
            assert.ok(data.stats);
            assert.equal(data.stats.total, 205);
          } else assert.equal("stats" in data, false);
          jobs.push(...data.items);
          cursor = data.nextCursor;
        } while (cursor);
        return jobs;
      }
      const full = await readPages();
      assert.deepEqual(full.map(job => job.id), [...ids].reverse());
      assert.equal(statements.length, 6);
      assert.equal(statements.filter(sql => /count\(\*\)/i.test(sql)).length, 3);
      assert.equal(statements.filter(sql => /\bpayload\b/i.test(sql)).length, 3);
      statements.length = 0;
      const verification = await readPages("verification");
      assert.deepEqual(verification, full.map(({ id, traceId, status, createdAt }) => ({ id, traceId, status, createdAt })));
      assert.equal(statements.length, 3);
      assert.ok(statements.every(sql => !/count\(\*\)|\bpayload\b/i.test(sql)));
      await assert.rejects(() => listAdminQueueJobs(context(observed, {
        auth: false, query: { view: ["verification"] },
      })), (error: unknown) => error instanceof ServiceFailure && error.status === 401);
    } finally {
      database.close();
    }
  });

  it("cancels 100 jobs within D1's statement parameter limit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-limit-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    try {
      database.execute(renderSqlSchema(queueTables));
      const ids = Array.from({ length: 100 }, (_, index) => `job-${index}`);
      for (const id of ids) await insertJob(database, { id, status: "recorded", createdAt: "2026-01-01T00:00:00.000Z" });
      const result = await cancelAdminQueueJobs(context(withD1ParameterLimit(database), { body: { jobIds: ids } }));
      assert.equal(result.data.cancelled, 100);
      const row = await database.prepare("select count(*) as count from queue_job_records where status='cancelled'").first<{ count: number }>();
      assert.equal(row?.count, 100);
    } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
  });
  it("lists, reads, and replays persisted jobs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-admin-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    try {
      database.execute(renderSqlSchema(queueTables));
      await insertJob(database, {
        id: "job-completed",
        status: "completed",
        createdAt: "2026-01-03T00:00:00.000Z",
      });
      await insertJob(database, {
        id: "job-failed",
        status: "dispatch_failed",
        createdAt: "2026-01-02T00:00:00.000Z",
        errorMessage: "send failed",
      });
      await insertJob(database, {
        id: "job-dead",
        status: "dead_letter",
        createdAt: "2026-01-01T00:00:00.000Z",
        dedupeKey: "same-intent",
      });
      await insertJob(database, {
        id: "job-active",
        status: "recorded",
        createdAt: "2026-01-04T00:00:00.000Z",
        dedupeKey: "same-intent",
      });
      await database
        .prepare(
          "insert into queue_job_attempts (id,job_id,status,started_at,finished_at,error_message,created_at,updated_at) values (?,?,?,?,?,?,?,?)",
        )
        .bind(
          "attempt-1",
          "job-failed",
          "interrupted",
          "2026-01-02T00:00:00.000Z",
          null,
          "send failed",
          "2026-01-02T00:00:00.000Z",
          "2026-01-02T00:00:00.000Z",
        )
        .run();

      const registry = await readAdminQueueRegistry(context(database, {
        queue: {
          describe: () => ({
            queues: [{ key: "default", transport: { maxDeliveryAttempts: 3, deadLetter: true } }],
            jobs: [{
              key: "mail.send",
              revision: 1,
              delivery: "persistent",
              defaultQueueKey: "default",
              payloadVersion: 1,
              maxAttempts: 3,
              replaySafety: "idempotent",
            }],
          }),
        },
      }));
      assert.equal(registry.data.jobs[0]?.key, "mail.send");

      const first = await listAdminQueueJobs(context(database, { query: { limit: ["2"] } }));
      assert.deepEqual(first.data.items.map((job) => job.id), ["job-active", "job-completed"]);
      assert.ok(first.data.stats);
      assert.equal(first.data.stats.total, 4);
      assert.equal(first.data.stats.byStatus.dispatch_failed, 1);
      assert.equal(first.data.nextCursor, "2026-01-03T00:00:00.000Z~job-completed");

      const second = await listAdminQueueJobs(context(database, {
        query: { limit: ["2"], cursor: [first.data.nextCursor!] },
      }));
      assert.deepEqual(second.data.items.map((job) => job.id), ["job-failed", "job-dead"]);
      assert.equal(second.data.nextCursor, undefined);

      const detail = await readAdminQueueJob(context(database, {
        query: { jobId: ["job-failed"] },
      }));
      assert.equal(detail.data.job.payload.hello, "world");
      assert.equal(detail.data.attempts[0]?.status, "interrupted");

      await insertJob(database, {
        id: "job-other",
        status: "dispatch_failed",
        createdAt: "2026-01-02T00:00:01.000Z",
        jobKey: "other.send",
        errorMessage: "send failed",
      });
      const scoped: string[] = [];
      const missed = await replayAdminQueueJobs(context(database, {
        woken: scoped,
        body: {
          statuses: ["dispatch_failed", "consume_failed", "dead_letter", "unknown_outcome"],
          jobKey: "missing.send",
        },
      }));
      assert.equal(missed.data.replayed, 0);
      assert.deepEqual(scoped, []);
      const scopedReplay = await replayAdminQueueJobs(context(database, {
        woken: scoped,
        body: {
          statuses: ["dispatch_failed", "consume_failed", "dead_letter", "unknown_outcome"],
          jobKey: "other.send",
        },
      }));
      assert.equal(scopedReplay.data.replayed, 1);
      assert.equal(scopedReplay.data.dispatched, 1);
      assert.deepEqual(scoped, ["job-other"]);
      const untouched = await database
        .prepare("select status from queue_job_records where id=?")
        .bind("job-failed")
        .first<{ status: string }>();
      assert.equal(untouched?.status, "dispatch_failed");

      const woken: string[] = [];
      const replayed = await replayAdminQueueJobs(context(database, {
        woken,
        body: {
          statuses: ["dispatch_failed", "consume_failed", "dead_letter"],
        },
      }));
      assert.equal(replayed.data.replayed, 1);
      assert.equal(replayed.data.dispatched, 1);
      assert.equal(replayed.data.dispatchFailed, 0);
      assert.equal(replayed.data.waiting, 0);
      assert.deepEqual(woken, ["job-failed"]);
      const failed = await database
        .prepare("select status,attempt_count,error_message,dispatch_claim_id from queue_job_records where id=?")
        .bind("job-failed")
        .first<{
          status: string;
          attempt_count: number;
          error_message: string | null;
          dispatch_claim_id: string | null;
        }>();
      assert.equal(failed?.status, "recorded");
      assert.equal(failed?.attempt_count, 0);
      assert.equal(failed?.error_message, null);
      assert.equal(failed?.dispatch_claim_id, null);
      const blocked = await database
        .prepare("select status from queue_job_records where id=?")
        .bind("job-dead")
        .first<{ status: string }>();
      assert.equal(blocked?.status, "dead_letter");
      const attempt = await database
        .prepare("select status from queue_job_attempts where id=?")
        .bind("attempt-1")
        .first<{ status: string }>();
      assert.equal(attempt?.status, "superseded");

      const runtime = await readAdminQueueRuntime(context(database));
      assert.ok(runtime.data.ready >= 1);
      assert.equal(runtime.data.consumer, "stalled");

      const cancelled = await cancelAdminQueueJobs(context(database, {
        body: { jobIds: ["job-active", "job-completed"] },
      }));
      assert.equal(cancelled.data.cancelled, 1);
      const waiting = await database
        .prepare("select status,error_message from queue_job_records where id=?")
        .bind("job-active")
        .first<{ status: string; error_message: string }>();
      assert.equal(waiting?.status, "cancelled");
      assert.equal(waiting?.error_message, "Cancelled from the Queue admin");

      await assert.rejects(
        () => readAdminQueueJob(context(database, { query: { jobId: ["missing-job"] } })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404,
      );
      await assert.rejects(
        () => listAdminQueueJobs(context(database, { auth: false })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      await assert.rejects(
        () => listAdminQueueJobs(context(database, { query: { cursor: ["not-a-cursor"] } })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400,
      );
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("reports a stuck running job and cancels its attempt", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-admin-stuck-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "stuck.sqlite"), Sqlite);
    try {
      database.execute(renderSqlSchema(queueTables));
      await insertJob(database, {
        id: "job-stuck",
        status: "running",
        createdAt: "2026-01-01T00:00:00.000Z",
        leaseUntil: "2026-01-01T00:01:00.000Z",
      });
      await database
        .prepare(
          "insert into queue_job_attempts (id,job_id,status,started_at,created_at,updated_at) values (?,?,?,?,?,?)",
        )
        .bind(
          "attempt-stuck",
          "job-stuck",
          "running",
          "2026-01-01T00:00:00.000Z",
          "2026-01-01T00:00:00.000Z",
          "2026-01-01T00:00:00.000Z",
        )
        .run();
      const stalled = await readAdminQueueRuntime(context(database));
      assert.equal(stalled.data.consumer, "stalled");
      assert.equal(stalled.data.running, 0);

      const cancelled = await cancelAdminQueueJobs(context(database, {
        body: { jobIds: ["job-stuck"] },
      }));
      assert.equal(cancelled.data.cancelled, 1);
      const attempt = await database
        .prepare("select status from queue_job_attempts where id=?")
        .bind("attempt-stuck")
        .first<{ status: string }>();
      assert.equal(attempt?.status, "cancelled");

      await insertJob(database, {
        id: "job-live",
        status: "running",
        createdAt: "2026-01-02T00:00:00.000Z",
        leaseUntil: "2999-01-01T00:00:00.000Z",
      });
      const running = await readAdminQueueRuntime(context(database));
      assert.equal(running.data.consumer, "running");
      assert.equal(running.data.running, 1);

      await insertJob(database, {
        id: "job-garbage-lease",
        status: "running",
        createdAt: "2026-01-03T00:00:00.000Z",
        leaseUntil: "not-a-time",
      });
      const hidden = await readAdminQueueRuntime(context(database));
      assert.equal(hidden.data.consumer, "stalled");
      assert.equal(hidden.data.running, 1);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("counts unreadable clocks and stale dispatch as stalled", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-queue-admin-clock-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "clock.sqlite"), Sqlite);
    try {
      database.execute(renderSqlSchema(queueTables));
      const now = new Date().toISOString();
      await insertJob(database, {
        id: "job-clock",
        status: "recorded",
        createdAt: now,
        availableAt: "not-a-time",
      });
      const clock = await readAdminQueueRuntime(context(database));
      assert.equal(clock.data.ready, 1);
      assert.equal(clock.data.oldestReadyAt, null);
      assert.equal(clock.data.consumer, "stalled");

      await database.prepare("delete from queue_job_records where id=?").bind("job-clock").run();
      await insertJob(database, {
        id: "job-fresh",
        status: "recorded",
        createdAt: now,
      });
      await insertJob(database, {
        id: "job-dispatching",
        status: "dispatching",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      const stale = await readAdminQueueRuntime(context(database));
      assert.equal(stale.data.consumer, "stalled");
      assert.ok(stale.data.ready >= 1);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

function context(
  database: Database,
  input: Readonly<{
    auth?: boolean;
    query?: Readonly<Record<string, readonly string[]>>;
    body?: unknown;
    queue?: Pick<Queue, "describe">;
    woken?: string[];
  }> = {},
) {
  const fail: RequestContext["fail"] = (status, code, message, details) => {
    throw new ServiceFailure({ status, code, message, details });
  };
  return {
    app: {
      platform: {
        deployment: "standalone",
        mode: "test",
        environment: {},
        appName: "sitenera",
      },
      database: async () => database,
      queue: async () => input.queue ?? {
        describe: () => ({ queues: [], jobs: [] }),
        async wake(value: Readonly<{ jobId: string }>) {
          input.woken?.push(value.jobId);
          return { jobId: value.jobId, status: "dispatched" };
        },
      },
    },
    query: input.query ?? {},
    body: input.body,
    state: {
      auth: input.auth === false
        ? undefined
        : { audience: "admin" },
    },
    parse: ((schema, value, part) => parseRequestPart(schema, value, part, fail)) satisfies RequestContext["parse"],
    fail,
    json: (data: unknown) => ({ type: "json" as const, status: 200, data }),
  } as unknown as RequestContext;
}

function insertJob(
  database: Database,
  input: Readonly<{
    id: string;
    status: string;
    createdAt: string;
    jobKey?: string;
    dedupeKey?: string;
    errorMessage?: string;
    leaseUntil?: string;
    availableAt?: string;
  }>,
) {
  return database
    .prepare(
      "insert into queue_job_records (id,queue_key,job_key,payload,payload_version,status,dedupe_key,run_at,available_at,retry_limit,attempt_count,replay_safety,error_message,lease_until,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(
      input.id,
      "default",
      input.jobKey ?? "mail.send",
      JSON.stringify({ hello: "world" }),
      1,
      input.status,
      input.dedupeKey ?? null,
      input.createdAt,
      input.availableAt ?? input.createdAt,
      3,
      input.status === "recorded" ? 0 : 1,
      "idempotent",
      input.errorMessage ?? null,
      input.leaseUntil ?? null,
      input.createdAt,
      input.createdAt,
    )
    .run();
}
