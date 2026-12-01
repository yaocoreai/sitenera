import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { ServiceFailure } from "@platform/http/failure.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import type { Event } from "@service/common/event/contracts.ts";
import {
  listAdminEventDeliveries,
  readAdminEventDelivery,
  readAdminEventRegistry,
  readAdminEventRuntime,
  replayAdminEventDeliveries,
} from "@service/common/event/admin.ts";
import eventRoute from "@service/common/event/route.ts";
import { eventTables } from "@service/common/event/tables.ts";
import { parseRequestPart, type RequestContext } from "@service/common/route/controller.ts";
import { QueueBatchSendError, type EventDeliveryEnvelope } from "@platform/queue/transport.ts";
import { withD1ParameterLimit } from "./d1-limit-helper.ts";

describe("event admin", () => {
  it("reports partial replay acceptance when delivery settlement fails", async (t) => {
    const database = createSqliteDatabase(":memory:", await loadSqliteConstructor());
    const errors: string[] = [];
    t.mock.method(console, "error", (line: string) => errors.push(line));
    try {
      database.execute(renderSqlSchema(eventTables));
      const createdAt = "2026-01-01T00:00:00.000Z";
      await insertEvent(database, { id: "event", status: "failed", createdAt });
      await insertDelivery(database, { id: "accepted", eventId: "event", status: "dead_letter", createdAt });
      await insertDelivery(database, { id: "pending", eventId: "event", subscriberKey: "mail.pending", status: "dead_letter", createdAt });
      let awaitingSettlement = false;
      const faultedDatabase: Database = {
        ...database,
        async batch(statements) {
          if (awaitingSettlement) {
            awaitingSettlement = false;
            throw new Error("replay settlement unavailable");
          }
          return database.batch(statements);
        },
      };
      const result = await replayAdminEventDeliveries(context(faultedDatabase, [], () => false, {
        body: { statuses: ["dead_letter"], eventId: "event" },
        async dispatch(messages) {
          assert.deepEqual(messages.map(({ body }) => {
            assert.equal(body.delivery, "persistent");
            return body.deliveryId;
          }), ["accepted", "pending"]);
          awaitingSettlement = true;
          throw new QueueBatchSendError(messages.slice(1), new Error("partial broker failure"));
        },
      }));
      assert.deepEqual(result.data, { replayed: 2, dispatched: 1, dispatchFailed: 1, waiting: 0 });
      const rows = await database.prepare("select id,status from event_deliveries order by id").all<{ id: string; status: string }>();
      assert.deepEqual(rows.results.map(({ status }) => status), ["dispatching", "dispatch_failed"]);
      assert.match(errors.join("\n"), /\[event \/ replay-settlement\].*replay settlement unavailable/);
    } finally {
      database.close();
    }
  });

  it("replays 100 deliveries within D1's statement parameter limit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-event-limit-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const sent: EventDeliveryEnvelope[] = [];
    try {
      database.execute(renderSqlSchema(eventTables));
      const ids = Array.from({ length: 100 }, (_, index) => `delivery-${index}`);
      for (const [index, id] of ids.entries()) {
        const eventId = `event-${index}`;
        await insertEvent(database, { id: eventId, status: "failed", createdAt: "2026-01-01T00:00:00.000Z" });
        await insertDelivery(database, { id, eventId, status: "dead_letter", createdAt: "2026-01-01T00:00:00.000Z" });
      }
      const result = await replayAdminEventDeliveries(context(withD1ParameterLimit(database), sent, () => false, { body: { statuses: ["dead_letter"], deliveryIds: ids } }));
      assert.equal(result.data.replayed, 100);
      assert.equal(result.data.dispatched, 100);
    } finally { database.close(); await rm(directory, { recursive: true, force: true }); }
  });
  it("registers routes", () => {
    assert.equal(eventRoute.key, "event");
    assert.equal(eventRoute.routes.length, 5);
  });

  it("lists deliveries and replays failed ones", async () => {
    const directory = await mkdtemp(join(tmpdir(), "sitenera-event-admin-"));
    const Sqlite = await loadSqliteConstructor();
    const database = createSqliteDatabase(join(directory, "default.sqlite"), Sqlite);
    const sent: EventDeliveryEnvelope[] = [];
    let failSend = false;
    try {
      database.execute(renderSqlSchema(eventTables));
      await insertEvent(database, {
        id: "event-dead",
        status: "failed",
        createdAt: "2026-01-03T00:00:00.000Z",
      });
      await insertEvent(database, {
        id: "event-ok",
        status: "completed",
        createdAt: "2026-01-02T00:00:00.000Z",
      });
      await insertEvent(database, {
        id: "event-ready",
        eventKey: "billing.settled",
        status: "recorded",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      await insertDelivery(database, {
        id: "delivery-dead",
        eventId: "event-dead",
        status: "dead_letter",
        createdAt: "2026-01-03T00:00:00.000Z",
        errorMessage: "gave up",
      });
      await insertDelivery(database, {
        id: "delivery-ok",
        eventId: "event-ok",
        status: "completed",
        createdAt: "2026-01-02T00:00:00.000Z",
      });
      await insertDelivery(database, {
        id: "delivery-ready",
        eventId: "event-ready",
        subscriberKey: "billing.settle",
        status: "recorded",
        createdAt: "2026-01-01T00:00:00.000Z",
        availableAt: "2020-01-01T00:00:00.000Z",
      });
      await database
        .prepare(
          "insert into event_delivery_attempts (id,delivery_id,status,started_at,finished_at,error_message,created_at,updated_at) values (?,?,?,?,?,?,?,?)",
        )
        .bind(
          "attempt-1",
          "delivery-dead",
          "dead_letter",
          "2026-01-03T00:00:00.000Z",
          "2026-01-03T00:00:01.000Z",
          "gave up",
          "2026-01-03T00:00:00.000Z",
          "2026-01-03T00:00:01.000Z",
        )
        .run();

      const registry = await readAdminEventRegistry(context(database, sent, () => failSend));
      assert.equal(registry.data.subscribers[0]?.key, "mail.deliver");

      const runtime = await readAdminEventRuntime(context(database, sent, () => failSend));
      assert.ok(runtime.data.ready >= 1);
      assert.equal(runtime.data.consumer, "stalled");
      assert.equal(runtime.data.deliveries.total, 3);
      assert.equal(runtime.data.events.byStatus.failed, 1);

      const first = await listAdminEventDeliveries(context(database, sent, () => failSend, {
        query: { limit: ["2"] },
      }));
      assert.deepEqual(first.data.items.map((item) => item.id), ["delivery-dead", "delivery-ok"]);
      assert.equal(first.data.stats.total, 3);
      assert.equal(first.data.nextCursor, "2026-01-02T00:00:00.000Z~delivery-ok");
      const second = await listAdminEventDeliveries(context(database, sent, () => failSend, {
        query: { limit: ["2"], cursor: [first.data.nextCursor!] },
      }));
      assert.deepEqual(second.data.items.map((item) => item.id), ["delivery-ready"]);

      const detail = await readAdminEventDelivery(context(database, sent, () => failSend, {
        query: { deliveryId: ["delivery-dead"] },
      }));
      assert.equal(detail.data.event?.payload && (detail.data.event.payload as { hello: string }).hello, "world");
      assert.equal(detail.data.attempts[0]?.status, "dead_letter");

      const missed = await replayAdminEventDeliveries(context(database, sent, () => failSend, {
        body: {
          statuses: ["dispatch_failed", "consume_failed", "dead_letter", "unknown_outcome"],
          subscriberKey: "missing.subscriber",
        },
      }));
      assert.equal(missed.data.replayed, 0);
      assert.equal(sent.length, 0);

      const wrongEvent = await replayAdminEventDeliveries(context(database, sent, () => failSend, {
        body: {
          statuses: ["dead_letter", "unknown_outcome"],
          eventKey: "missing.event",
        },
      }));
      assert.equal(wrongEvent.data.replayed, 0);
      assert.equal(sent.length, 0);

      const replayed = await replayAdminEventDeliveries(context(database, sent, () => failSend, {
        body: {
          statuses: ["dead_letter", "unknown_outcome"],
          deliveryIds: ["delivery-dead", "delivery-ok"],
        },
      }));
      assert.equal(replayed.data.replayed, 1);
      assert.equal(replayed.data.dispatched, 1);
      assert.equal(replayed.data.dispatchFailed, 0);
      assert.equal(replayed.data.waiting, 0);
      assert.ok(sent[0] && "deliveryId" in sent[0]);
      assert.equal(sent[0]?.deliveryId, "delivery-dead");
      assert.equal(sent[0]?.traceId, "trace-1");
      const dead = await database
        .prepare("select status,attempt_count,error_message,dispatch_claim_id from event_deliveries where id=?")
        .bind("delivery-dead")
        .first<{
          status: string;
          attempt_count: number;
          error_message: string | null;
          dispatch_claim_id: string | null;
        }>();
      assert.equal(dead?.status, "dispatched");
      assert.equal(dead?.attempt_count, 0);
      assert.equal(dead?.error_message, null);
      assert.equal(dead?.dispatch_claim_id, null);
      const reopened = await database
        .prepare("select status from event_log where id=?")
        .bind("event-dead")
        .first<{ status: string }>();
      assert.equal(reopened?.status, "recorded");
      const untouched = await database
        .prepare("select status from event_deliveries where id=?")
        .bind("delivery-ok")
        .first<{ status: string }>();
      assert.equal(untouched?.status, "completed");
      const attempt = await database
        .prepare("select status from event_delivery_attempts where id=?")
        .bind("attempt-1")
        .first<{ status: string }>();
      assert.equal(attempt?.status, "dead_letter");

      await insertDelivery(database, {
        id: "delivery-down",
        eventId: "event-ok",
        subscriberKey: "mail.retry",
        status: "dispatch_failed",
        createdAt: "2026-01-04T00:00:00.000Z",
        errorMessage: "send failed",
      });
      failSend = true;
      const failedSend = await replayAdminEventDeliveries(context(database, sent, () => failSend, {
        body: {
          statuses: ["dispatch_failed"],
          deliveryId: "delivery-down",
        },
      }));
      assert.equal(failedSend.data.replayed, 1);
      assert.equal(failedSend.data.dispatched, 0);
      assert.equal(failedSend.data.dispatchFailed, 1);
      const down = await database
        .prepare("select status,error_message,dispatch_claim_id from event_deliveries where id=?")
        .bind("delivery-down")
        .first<{ status: string; error_message: string; dispatch_claim_id: string | null }>();
      assert.equal(down?.status, "dispatch_failed");
      assert.equal(down?.error_message, "queue down");
      assert.equal(down?.dispatch_claim_id, null);

      await assert.rejects(
        () => readAdminEventDelivery(context(database, sent, () => failSend, {
          query: { deliveryId: ["missing-delivery"] },
        })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 404,
      );
      await assert.rejects(
        () => listAdminEventDeliveries(context(database, sent, () => failSend, { auth: false })),
        (error: unknown) => error instanceof ServiceFailure && error.status === 401,
      );
      await assert.rejects(
        () => listAdminEventDeliveries(context(database, sent, () => failSend, {
          query: { cursor: ["not-a-cursor"] },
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
  sent: EventDeliveryEnvelope[],
  failSend: () => boolean,
  input: Readonly<{
    auth?: boolean;
    query?: Readonly<Record<string, readonly string[]>>;
    body?: unknown;
    dispatch?: (messages: readonly Readonly<{ body: EventDeliveryEnvelope; queueKey: string }>[]) => Promise<void>;
  }> = {},
) {
  const fail: RequestContext["fail"] = (status, code, message, details) => {
    throw new ServiceFailure({ status, code, message, details });
  };
  const event: Event = {
    describe: () => ({
      events: [{ key: "member.registered", version: 1 }],
      subscribers: [{
        key: "mail.deliver",
        revision: 1,
        event: { key: "member.registered", version: 1 },
        maxAttempts: 5,
        replaySafety: "idempotent",
      }],
    }),
    publish: async () => {
      throw new Error("unused");
    },
    consumeDelivery: async () => {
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
      event: async () => event,
      async dispatchEventDeliveries(
        messages: readonly Readonly<{ body: EventDeliveryEnvelope; queueKey: string }>[],
      ) {
        if (input.dispatch) return input.dispatch(messages);
        if (failSend()) throw new Error("queue down");
        for (const message of messages) sent.push(message.body);
      },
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

function insertEvent(
  database: Database,
  input: Readonly<{
    id: string;
    status: string;
    createdAt: string;
    eventKey?: string;
  }>,
) {
  return database
    .prepare(
      "insert into event_log (id,event_key,event_version,payload,delivery_plan,status,occurred_at,trace_id,created_at) values (?,?,?,?,?,?,?,?,?)",
    )
    .bind(
      input.id,
      input.eventKey ?? "member.registered",
      1,
      JSON.stringify({ hello: "world" }),
      JSON.stringify(["mail.deliver"]),
      input.status,
      input.createdAt,
      "trace-1",
      input.createdAt,
    )
    .run();
}

function insertDelivery(
  database: Database,
  input: Readonly<{
    id: string;
    eventId: string;
    status: string;
    createdAt: string;
    subscriberKey?: string;
    availableAt?: string;
    errorMessage?: string;
  }>,
) {
  return database
    .prepare(
      "insert into event_deliveries (id,event_id,subscriber_key,queue_key,status,retry_limit,attempt_count,available_at,error_message,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(
      input.id,
      input.eventId,
      input.subscriberKey ?? "mail.deliver",
      "default",
      input.status,
      5,
      input.status === "recorded" ? 0 : 5,
      input.availableAt ?? input.createdAt,
      input.errorMessage ?? null,
      input.createdAt,
      input.createdAt,
    )
    .run();
}
