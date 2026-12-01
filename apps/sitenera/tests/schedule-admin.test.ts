import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { parseRequestPart, type RequestContext } from "@service/common/route/controller.ts";
import {
  listAdminScheduleRuns,
  readAdminScheduleRegistry,
  readAdminScheduleRun,
  readAdminScheduleRuntime,
  replayAdminScheduleRuns,
  triggerAdminScheduleRun,
  updateAdminScheduleClock,
} from "@service/common/schedule/admin.ts";
import type { Schedule, ScheduleRunAcceptance } from "@service/common/schedule/contracts.ts";
import scheduleRoute from "@service/common/schedule/route.ts";
import { scheduleTables } from "@service/common/schedule/tables.ts";

describe("schedule admin", () => {
  it("registers routes", () => {
    assert.equal(scheduleRoute.key, "schedule");
    assert.equal(scheduleRoute.routes.length, 7);
  });

  it("lists runs, triggers a schedule, and replays failed runs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-schedule-admin-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const triggered: Array<{ schedule: string; scheduledAt: string; triggerSource: string }> = [];
    try {
      database.execute(renderSqlSchema(scheduleTables));
      await insertRun(database, {
        id: "run-completed",
        status: "completed",
        createdAt: "2026-01-03T00:00:00.000Z",
      });
      await insertRun(database, {
        id: "run-failed",
        status: "failed",
        createdAt: "2026-01-02T00:00:00.000Z",
        errorMessage: "handler failed",
      });
      await insertRun(database, {
        id: "run-unknown",
        status: "unknown_outcome",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      await database
        .prepare(
          "insert into schedule_definitions (schedule_key,revision,enabled,interval_seconds,anchor_at,next_run_at,last_scheduled_at,updated_at) values (?,?,?,?,?,?,?,?)",
        )
        .bind(
          "mail.digest",
          2,
          1,
          3600,
          "2020-01-01T00:00:00.000Z",
          "2020-01-01T01:00:00.000Z",
          "2020-01-01T00:00:00.000Z",
          "2020-01-01T00:00:00.000Z",
        )
        .run();

      const registry = await readAdminScheduleRegistry(context(database, triggered));
      assert.equal(registry.data.schedules[0]?.key, "mail.digest");

      const first = await listAdminScheduleRuns(context(database, triggered, { query: { limit: ["2"] } }));
      assert.deepEqual(first.data.items.map((run) => run.id), ["run-completed", "run-failed"]);
      assert.equal(first.data.stats.total, 3);
      assert.equal(first.data.stats.byStatus.failed, 1);
      assert.equal(first.data.nextCursor, "2026-01-02T00:00:00.000Z~run-failed");

      const second = await listAdminScheduleRuns(context(database, triggered, {
        query: { limit: ["2"], cursor: [first.data.nextCursor!] },
      }));
      assert.deepEqual(second.data.items.map((run) => run.id), ["run-unknown"]);

      const detail = await readAdminScheduleRun(context(database, triggered, {
        query: { runId: ["run-failed"] },
      }));
      assert.equal(detail.data.run.errorMessage, "handler failed");
      assert.equal(detail.data.run.triggerSource, "cron");
      assert.equal(detail.data.run.maxAttempts, 5);
      assert.equal(detail.data.run.attemptCount, 1);

      const runtime = await readAdminScheduleRuntime(context(database, triggered));
      assert.equal(runtime.data.enabled, 1);
      assert.equal(runtime.data.overdue, 1);
      assert.equal(runtime.data.consumer, "stalled");
      assert.equal(runtime.data.clocks[0]?.scheduleKey, "mail.digest");
      assert.equal(runtime.data.stats.total, 3);

      const setEnabled = (enabled: boolean) => updateAdminScheduleClock(context(database, triggered, {
        body: { scheduleKey: "mail.digest", enabled },
      }));
      const clockBody = { scheduleKey: "mail.digest", enabled: false };
      for (const [input, status] of [
        [{ auth: false, body: clockBody }, 401],
        [{ body: { ...clockBody, enabled: "false" } }, 400],
        [{ body: { ...clockBody, scheduleKey: "unknown" } }, 404],
      ] as const) {
        await assert.rejects(() => updateAdminScheduleClock(context(database, triggered, input)),
          (error: unknown) => error instanceof ServiceFailure && error.status === status);
      }
      await setEnabled(false);
      const paused = await readAdminScheduleRuntime(context(database, triggered));
      assert.equal(paused.data.disabled, 1);
      assert.equal(paused.data.overdue, 0);
      await setEnabled(true);
      const resumed = await readAdminScheduleRuntime(context(database, triggered));
      assert.equal(resumed.data.enabled, 1);
      assert.equal(resumed.data.overdue, 0);
      assert.ok(resumed.data.clocks[0]!.nextRunAt > resumed.data.checkedAt);

      await setEnabled(true);
      const repeated = await readAdminScheduleRuntime(context(database, triggered));
      assert.equal(repeated.data.clocks[0]!.updatedAt, resumed.data.clocks[0]!.updatedAt);
      assert.equal(repeated.data.clocks[0]!.nextRunAt, resumed.data.clocks[0]!.nextRunAt);

      const missed = await replayAdminScheduleRuns(context(database, triggered, {
        body: {
          statuses: ["failed", "consume_failed", "unknown_outcome"],
          scheduleKey: "missing.schedule",
        },
      }));
      assert.equal(missed.data.replayed, 0);
      assert.equal(triggered.length, 0);

      const replayed = await replayAdminScheduleRuns(context(database, triggered, {
        body: { statuses: ["failed", "unknown_outcome"] },
      }));
      assert.equal(replayed.data.replayed, 2);
      assert.equal(replayed.data.remaining, 0);
      assert.deepEqual(
        triggered.map((item) => item.schedule),
        ["mail.digest", "mail.digest"],
      );
      assert.equal(triggered.every((item) => item.triggerSource === "manual"), true);
      assert.deepEqual(
        triggered.map((item) => item.scheduledAt).sort(),
        ["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"],
      );

      const picked = await replayAdminScheduleRuns(context(database, triggered, {
        body: {
          statuses: ["failed", "consume_failed", "unknown_outcome"],
          runIds: ["run-failed", "run-completed"],
        },
      }));
      assert.equal(picked.data.replayed, 1);
      assert.equal(picked.data.remaining, 0);
      assert.equal(triggered.at(-1)?.scheduledAt, "2026-01-02T00:00:00.000Z");

      for (let index = 0; index < 21; index += 1) {
        const stamp = `2025-01-01T00:00:${String(index).padStart(2, "0")}.000Z`;
        await insertRun(database, {
          id: `bulk-${index}`,
          scheduleKey: "bulk.job",
          status: "failed",
          createdAt: stamp,
          updatedAt: stamp,
        });
      }
      const before = triggered.length;
      const bulk = await replayAdminScheduleRuns(context(database, triggered, {
        body: {
          statuses: ["failed", "consume_failed", "unknown_outcome"],
          scheduleKey: "bulk.job",
        },
      }));
      assert.equal(bulk.data.replayed, 20);
      assert.equal(bulk.data.failed, 0);
      assert.equal(bulk.data.remaining, 1);
      assert.equal(bulk.data.limit, 20);
      assert.equal(triggered.length, before + 20);

      const started = await triggerAdminScheduleRun(context(database, triggered, {
        body: { scheduleKey: "mail.digest", scheduledAt: "2026-02-01T00:00:00.000Z" },
      }));
      assert.equal(started.data.accepted, true);
      assert.equal(started.data.runId, "run-new");
      assert.equal(triggered.at(-1)?.scheduledAt, "2026-02-01T00:00:00.000Z");
      assert.equal(triggered.at(-1)?.triggerSource, "manual");

      await assert.rejects(
        () => replayAdminScheduleRuns(context(database, triggered, {
          body: {
            statuses: ["failed"],
            runIds: Array.from({ length: 21 }, (_, index) => `run-${index}`),
          },
        })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400,
      );
      await assert.rejects(
        () => readAdminScheduleRun(context(database, triggered, { query: { runId: ["missing-run"] } })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404,
      );
      await assert.rejects(
        () => listAdminScheduleRuns(context(database, triggered, { auth: false })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      await assert.rejects(
        () => listAdminScheduleRuns(context(database, triggered, { query: { cursor: ["not-a-cursor"] } })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400,
      );
      await assert.rejects(
        () => triggerAdminScheduleRun(context(database, triggered, {
          schedule: {
            async runDue() { throw new Error("unused"); },
            describe: () => ({ schedules: [] }),
            async trigger(): Promise<ScheduleRunAcceptance> {
              throw new TypeError("Invalid Schedule timestamp");
            },
          },
          body: { scheduleKey: "mail.digest", scheduledAt: "not-a-time" },
        })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 400,
      );
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

function context(
  database: Database,
  triggered: Array<{ schedule: string; scheduledAt: string; triggerSource: string }>,
  input: Readonly<{
    auth?: boolean;
    query?: Readonly<Record<string, readonly string[]>>;
    body?: unknown;
    schedule?: Schedule;
  }> = {},
) {
  const fail: RequestContext["fail"] = (status, code, message, details) => {
    throw new ServiceFailure({ status, code, message, details });
  };
  const schedule = input.schedule ?? {
    describe: () => ({
      schedules: [{
        key: "mail.digest",
        revision: 2,
        cron: "0 * * * *",
        replaySafety: "idempotent" as const,
      }],
    }),
    async trigger(value): Promise<ScheduleRunAcceptance> {
      triggered.push({
        schedule: typeof value.schedule === "string" ? value.schedule : value.schedule.key,
        scheduledAt: value.scheduledAt,
        triggerSource: value.triggerSource,
      });
      return { accepted: true, runId: "run-new" };
    },
    runDue: async () => {
      throw new Error("unused");
    },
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
      schedule: async () => schedule,
    },
    query: input.query ?? {},
    body: input.body,
    state: {
      auth: input.auth === false ? undefined : { audience: "admin" },
    },
    parse: ((schema, value, part) => parseRequestPart(schema, value, part, fail)) satisfies RequestContext["parse"],
    fail,
    json: (data: unknown) => ({ type: "json" as const, status: 200, data }),
  } as unknown as RequestContext;
}

function insertRun(
  database: Database,
  input: Readonly<{
    id: string;
    status: string;
    createdAt: string;
    scheduleKey?: string;
    updatedAt?: string;
    errorMessage?: string;
  }>,
) {
  return database
    .prepare(
      "insert into schedule_runs (id,schedule_key,scheduled_at,trigger_source,status,attempt_count,error_message,created_at,updated_at) values (?,?,?,?,?,?,?,?,?)",
    )
    .bind(
      input.id,
      input.scheduleKey ?? "mail.digest",
      input.createdAt,
      "cron",
      input.status,
      1,
      input.errorMessage ?? null,
      input.createdAt,
      input.updatedAt ?? input.createdAt,
    )
    .run();
}
