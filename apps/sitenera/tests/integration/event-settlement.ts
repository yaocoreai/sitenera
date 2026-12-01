import assert from "node:assert/strict";
import type { Database } from "@platform/capability/contracts.ts";
import { orm } from "@platform/database/builder.ts";
import { s } from "@platform/schema/index.ts";
import { defineEvent, defineEventSubscriber } from "@service/common/event/definition.ts";
import { consumeEventDelivery, publishEvent } from "@service/common/event/service.ts";
import type { BackgroundCatalog } from "@service/common/queue/catalog.ts";
import { PermanentBackgroundError } from "@service/common/queue/error.ts";

export async function exerciseConcurrentSubscribers(database: Database) {
  const db = orm(database);
  const event = defineEvent({ key: "test.settlement", version: 1, payload: s.string() });
  const subscribers = ["first", "second", "third"].map(name => defineEventSubscriber({
    key: `test.${name}`, event, maxAttempts: 1, replaySafety: "manual",
  }));
  const catalog: BackgroundCatalog = {
    queues: new Map(), manifest: [],
    resolveEvent: async () => event,
    resolveSubscriber: async key => subscribers.find(sub => sub.key === key),
    subscribersForEvent: async () => subscribers,
    resolveJob: async () => undefined,
    resolveSchedule: async () => undefined,
    resolveHandler: async () => undefined,
  };
  const dependencies = { getDatabase: () => database, getQueueTransport: () => ({ async send() {} }) };
  for (const expected of ["completed", "failed", "unknown_outcome"] as const) {
    let arrived = 0;
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const dispatcher: Parameters<typeof publishEvent>[0]["dispatcher"] = {
      async dispatch(identity) {
        if (identity.key === subscribers[0]!.key) return;
        if (++arrived === 2) release();
        await barrier;
        if (expected === "unknown_outcome" && identity.key === subscribers[2]!.key) throw new Error("Uncertain effect");
        if (expected !== "completed" && identity.key === subscribers[1]!.key) throw new PermanentBackgroundError("Rejected");
      },
    };
    const { eventId } = await publishEvent({ dependencies, catalog, event, dispatcher, payload: "work" });
    const parent = db.table("event_log").where("id", eventId);
    const rows = db.table("event_deliveries").where("event_id", eventId).orderBy("subscriber_key");
    const deliveries = (await rows.select("id").getResult<{ id: string }>()).results;
    const consume = (id: string) => consumeEventDelivery({
      dependencies, catalog, dispatcher, delivery: { attempt: 1 },
      envelope: { kind: "event-delivery", delivery: "persistent", deliveryId: id, traceId: eventId },
    });
    assert.equal(deliveries.length, 3);
    await consume(deliveries[0]!.id);
    assert.deepEqual(await parent.select("status", "cleanup_due_at").first(), { status: "recorded", cleanup_due_at: null });
    await Promise.all(deliveries.slice(1).map(row => consume(row.id)));
    assert.equal(arrived, 2);
    const terminal = await parent.select("status", "terminal_at", "cleanup_due_at")
      .first<{ status: string; terminal_at: string; cleanup_due_at: string | null }>();
    assert.equal(terminal?.status, expected);
    assert.equal(terminal.cleanup_due_at, expected === "completed"
      ? terminal.terminal_at : null);
    const statuses = (await rows.select("status").getResult<{ status: string }>()).results;
    assert.deepEqual(statuses.map(row => row.status), [
      "completed", expected === "completed" ? "completed" : "dead_letter",
      expected === "unknown_outcome" ? "unknown_outcome" : "completed",
    ]);
  }
}
