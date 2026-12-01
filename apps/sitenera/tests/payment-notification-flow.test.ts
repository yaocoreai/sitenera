import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { Miniflare } from "miniflare";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createWorkersD1Database } from "@platform/database/d1.ts";
import { openCache } from "@platform/cache/standalone.ts";
import "@service/app/capabilities.ts";
import { createAppContext } from "@service/common/app/context.ts";
import { defineServiceApplication } from "@service/common/app/application.ts";
import { openServiceRuntime } from "@service/common/app/entry.ts";
import { defineCapabilities } from "@service/common/capability/index.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { defineEventSubscriber } from "@service/common/event/definition.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { appRouteModules } from "@service/app/route-modules.ts";
import { defineBackgroundContribution, defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { defineSubscriberHandler } from "@service/common/queue/handler.ts";
import { defineSubscriberModule } from "@service/common/queue/module.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { defineRouteMiddlewares, defineRouteScopeMiddlewares } from "@service/common/route/middleware.ts";
import { processStripeWebhook, receiveStripeWebhook } from "@service/common/payment/webhook.ts";
import { getPaymentChargeSucceededEvent } from "@service/common/payment/service.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

import { exerciseFailedPaymentDelivery } from "./integration/sql-site-payment-delivery.ts";

for (const backend of ["sqlite", "d1"] as const) it(`retries a real persisted payment delivery from its checkout after exhaustion (${backend})`, async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-notification-flow-"));
  const sqlite = backend === "sqlite" ? createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor()) : undefined;
  const mf = backend === "d1" ? new Miniflare({ workers: [{ config: { name: "payment-notification-flow", compatibilityDate: "2025-01-01", manifest: { mainModule: "index.js", modulesRoot: "/", modules: { "index.js": { type: "esm", contents: "export default { fetch() { return new Response('ok') } }" } } }, env: { DB: { type: "d1", id: crypto.randomUUID() } } } }] }) : undefined;
  try {
    const db = sqlite ?? createWorkersD1Database(await mf!.getD1Database("DB"));
    for (const statement of renderSqlSchema(applicationDatabaseSchema).split(/;\s*(?:\n|$)/).map((value) => value.trim()).filter(Boolean)) await db.prepare(statement).run();
    const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: join(dir, "cache") }) });
    await exerciseFailedPaymentDelivery(db, config, "guest");
  } finally { sqlite?.close(); await mf?.dispose(); await rm(dir, { recursive: true, force: true }); }
});

it("recovers an inline subscriber failure when the queue cannot accept its retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payment-inline-recovery-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const event = getPaymentChargeSucceededEvent();
    const subscriber = defineEventSubscriber({ key: "business.payment", event, replaySafety: "idempotent", maxAttempts: 4 });
    let failTransport = true;
    const sent: Array<any> = [];
    const transport = { async send(message: any) { if (failTransport) throw new Error("runtime is closed"); sent.push(message); },
      async sendBatch(messages: readonly any[]) { if (failTransport) throw new Error("runtime is closed"); sent.push(...messages.map((message) => message.body)); } };
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
      defineBackgroundModule("business", defineBackgroundContribution({ subscribers: [defineSubscriberModule({ definition: subscriber,
        loadHandler: async () => defineSubscriberHandler(subscriber, { required: [], create: () => async () => { throw new Error("Business unavailable"); } }) })] })),
    ]) });
    const background = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get() { throw new Error("Unexpected capability"); } } });
    const published = await background.event.publish({ event, firstAttempt: "inline", dedupeKey: "charge:1", payload: { objectId: "charge", version: 1, subject: { kind: "member", id: "member" }, reference: { kind: "order", id: "order" } } });
    assert.deepEqual(await db.prepare("select status,attempt_count from event_deliveries where event_id=?").bind(published.eventId).first(), { status: "consume_failed", attempt_count: 1 });
    assert.equal(sent.length, 0);
    failTransport = false;
    await db.prepare("update event_deliveries set available_at=? where event_id=?").bind("2020-01-01T00:00:00.000Z", published.eventId).run();
    await background.schedule.runDue({ skipSchedules: true });
    assert.equal(sent.filter((item) => item.kind === "event-delivery").length, 1);
    assert.equal((await db.prepare("select status from event_deliveries where event_id=?").bind(published.eventId).first<{ status: string }>())?.status, "dispatched");
  } finally { db.close(); await rm(dir, { recursive: true, force: true }); }
});
