import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { reconcilePaymentSubscriptions, reconcilePendingCheckouts, retryPaymentCheckouts, retryPaymentWebhooks } from "@service/common/payment/reconciliation.ts";
import { receiveStripeWebhook, processStripeWebhook } from "@service/common/payment/webhook.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";
import { matchesQueryPrefix } from "../query-shape.ts";

export async function exerciseStripeChargeReconciliation(db: Database, config: Config, subjectId: string) {
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("Unexpected external request in Stripe test"); };
  try {
    await config.set("payment.driver.stripe", { value: { enabled: false, mode: "test", accountId: "acct_123", apiKey: "rk_test_secret", webhookSecret: "whsec_test" }, visibility: "private" });
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([
      defineBackgroundModule("payment", () => import("@service/common/payment/background.ts")),
    ]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: {
      async get(name) { if (name === "event") return runtime.event; if (name === "queue") return runtime.queue; if (name === "database") return db; if (name === "config") return config; if (name === "payment") return { processWebhook: (id: string) => processStripeWebhook({ database: db, config, queue: runtime.queue }, id) }; throw new Error(`Unknown ${name}`); },
    } });
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_1", "stripe", "acct_123", "test", "guest", subjectId, "order", "o_1", JSON.stringify({ kind: "one_time", amount: { amount: 1000, currency: "USD" }, description: "Order" }), 1000, "USD", "open", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("update payment_checkout set provider_checkout_id=?,return_url=?,cancel_url=? where id=?").bind("cs_1", "https://site.test/success", "https://site.test/cancel", "co_1").run();
    const body = new TextEncoder().encode(JSON.stringify({ id: "evt_123", type: "charge.failed", livemode: false, data: { object: { id: "ch_123" } } }));
    const sig = createHmac("sha256", "whsec_test").update("1700000000.").update(body).digest("hex");
    const request = { body, signature: `t=1700000000,v1=${sig}`, now: 1700000000000 };
    const deps = { database: db, config, queue: { ...runtime.queue, async consume(envelope: Parameters<typeof runtime.queue.consume>[0], delivery: Parameters<typeof runtime.queue.consume>[1]) {
      const job = await db.prepare("select job_key from queue_job_records where id=?").bind(envelope.jobId).first<{ job_key: string }>();
      if (job?.job_key === "payment.process-webhook") return { status: "completed" as const };
      return runtime.queue.consume(envelope, delivery);
    } } };
    const sessionUrls = (id: string) => ({ success_url: `https://site.test/success?payment_checkout=${id}`, cancel_url: `https://site.test/cancel?payment_checkout=${id}` });
    await assert.rejects(() => receiveStripeWebhook(deps, { ...request, signature: "bad" }), /signature/);
    const [first, duplicate] = await Promise.all([receiveStripeWebhook(deps, request), receiveStripeWebhook(deps, request)]);
    assert.equal(first.id, duplicate.id);
    assert.deepEqual([first.duplicate, duplicate.duplicate].sort(), [false, true]);
    assert.equal((await db.prepare("select count(*) as count from queue_job_records where job_key=?").bind("payment.process-webhook").first<{ count: number }>())?.count, 1);
    const reader = {
      async getAccount() { return { id: "acct_123" }; },
      async getCheckout() { return { id: "cs_1", livemode: false, mode: "payment", payment_intent: "pi_123", currency: "usd", amount_total: 1000, client_reference_id: "co_1", metadata: { checkout_id: "co_1" }, ...sessionUrls("co_1") }; },
      async getCharge() { return { id: "ch_123", livemode: false, status: "succeeded", paid: true, captured: true, amount: 1000, amount_captured: 1000, currency: "usd", payment_intent: "pi_123" }; },
      async getPaymentIntent() { return { id: "pi_123", livemode: false, amount: 1000, amount_received: 1000, currency: "usd", status: "succeeded", latest_charge: "ch_123", metadata: { checkout_id: "co_1" } }; },
      async getRefund() { throw new Error("unexpected refund read"); },
      async getSubscription() { throw new Error("unexpected subscription read"); },
      async getInvoice() { throw new Error("unexpected invoice read"); },
      async getInvoicePayment() { throw new Error("unexpected invoice payment read"); },
      async listInvoicePayments() { throw new Error("unexpected invoice payments read"); },
    };
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_race", "stripe", "acct_123", "test", "guest", subjectId, "order", "o_race", JSON.stringify({ kind: "one_time", amount: { amount: 1000, currency: "USD" }, description: "Order" }), 1000, "USD", "unknown", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("update payment_checkout set return_url=?,cancel_url=? where id=?").bind("https://site.test/success", "https://site.test/cancel", "co_race").run();
    let reads = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for second checkout read")), 10000);
      timer.unref();
      release = () => { clearTimeout(timer); resolve(); };
    });
    const raceDatabase = { batch: db.batch.bind(db), prepare(query: string) {
      const statement = db.prepare(query);
      if (!matchesQueryPrefix(query, "select id,provider_checkout_id,purchase_snapshot")) return statement;
      return new Proxy(statement, { get(target, property) {
        if (property === "bind") return (...values: unknown[]) => {
          const bound = target.bind(...values);
          return new Proxy(bound, { get(boundTarget, boundProperty) {
            if (boundProperty === "first") return async () => {
              const result = await boundTarget.first();
              if (++reads === 2) release();
              await barrier;
              return result;
            };
            const value: unknown = Reflect.get(boundTarget, boundProperty);
            return typeof value === "function" ? value.bind(boundTarget) : value;
          } });
        };
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    } };
    const raceEvents = await Promise.all(["A", "B"].map(async (suffix) => {
      const bytes = new TextEncoder().encode(JSON.stringify({ id: `evt_race${suffix}`, type: "checkout.session.completed", livemode: false, data: { object: { id: `cs_race${suffix}` } } }));
      const signed = createHmac("sha256", "whsec_test").update("1700000000.").update(bytes).digest("hex");
      return receiveStripeWebhook(deps, { body: bytes, signature: `t=1700000000,v1=${signed}`, now: 1700000000000 });
    }));
    const raceReader = { ...reader, async getCheckout(id: string) { return { id, livemode: false, metadata: { checkout_id: "co_race" }, client_reference_id: "co_race", status: "complete", mode: "payment", currency: "usd", amount_total: 1000, ...sessionUrls("co_race") }; } };
    const race = await Promise.allSettled(raceEvents.map((event) => processStripeWebhook({ ...deps, database: raceDatabase, createReader: () => raceReader }, event.id)));
    assert.equal(race.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(race.filter((result) => result.status === "rejected").length, 1);
    const raceRows = await Promise.all(raceEvents.map((event) => db.prepare("select status,error from payment_webhook where id=?").bind(event.id).first<{ status: string; error: string | null }>()));
    assert.deepEqual(raceRows.map((row) => row?.status).sort(), ["processed", "retry"]);
    assert.equal(raceRows.find((row) => row?.status === "retry")?.error, "Provider checkout conflicts with local checkout");
    for (const mismatch of [{ amount: 999 }, { currency: "eur" }, { amount_received: 999 }, { status: "processing" }, { latest_charge: "ch_other" }]) {
      const mismatched = { ...reader, async getPaymentIntent() { return { ...await reader.getPaymentIntent(), ...mismatch }; } };
      await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => mismatched }, first.id), /intent does not match charge/);
      assert.equal(await db.prepare("select id from payment_charge where provider_charge_id=?").bind("ch_123").first(), null);
    }
    for (const mismatch of [{ payment_intent: "pi_other" }, { livemode: true }, { amount_total: 999 }, { currency: "eur" }, { client_reference_id: "co_other" }]) {
      const wrongSession = { ...reader, async getCheckout() { return { ...await reader.getCheckout(), ...mismatch }; } };
      await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => wrongSession }, first.id), /Charge does not match its provider checkout/);
      assert.equal(await db.prepare("select id from payment_charge where provider_charge_id=?").bind("ch_123").first(), null);
    }
    const wrongReturn = { ...reader, async getCheckout() { return { ...await reader.getCheckout(), success_url: "https://other.test/" }; } };
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => wrongReturn }, first.id), /Checkout return URL does not match local request/);
    assert.equal(await db.prepare("select id from payment_charge where provider_charge_id=?").bind("ch_123").first(), null);
    await db.prepare("update payment_checkout set provider_checkout_id=null where id=?").bind("co_1").run();
    for (const sessions of [[], [await reader.getCheckout(), await reader.getCheckout()]]) {
      const ambiguous = { ...reader, async listCheckoutSessionsForPaymentIntent() { return { has_more: false, data: sessions }; } };
      await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => ambiguous }, first.id), /Charge checkout association is not available/);
      assert.equal((await db.prepare("select provider_checkout_id from payment_checkout where id=?").bind("co_1").first<{ provider_checkout_id: string | null }>())?.provider_checkout_id, null);
      assert.equal(await db.prepare("select id from payment_charge where provider_charge_id=?").bind("ch_123").first(), null);
    }
    await db.prepare("update payment_checkout set provider_checkout_id=? where id=?").bind("cs_1", "co_1").run();
    await processStripeWebhook({ ...deps, createReader: () => reader }, first.id);
    const stored = await db.prepare("select status from payment_webhook where id=?").bind(first.id).first<{ status: string }>();
    assert.equal(stored?.status, "processed");
    const charge = await db.prepare("select status,amount from payment_charge where provider_charge_id=?").bind("ch_123").first<{ status: string; amount: number }>();
    assert.deepEqual(charge, { status: "succeeded", amount: 1000 });
    assert.equal((await db.prepare("select status from payment_checkout where id='co_1'").first<{ status: string }>())?.status, "completed");
    await processStripeWebhook({ ...deps, createReader: () => { throw new Error("must not query twice"); } }, first.id);
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id in (select id from payment_charge where checkout_id=?)").bind("co_1").first<{ count: number }>())?.count, 1);

    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,provider_checkout_id,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_async", "stripe", "acct_123", "test", "guest", subjectId, "order", "o_2", JSON.stringify({ kind: "one_time", amount: { amount: 500, currency: "USD" }, description: "Order" }), 500, "USD", "open", "cs_async", 1, "2020-01-01", "2020-01-01").run();
    await db.prepare("update payment_checkout set return_url=?,cancel_url=? where id=?").bind("https://site.test/success", "https://site.test/cancel", "co_async").run();
    let settled = false;
    let observedAmount = 500;
    let chargeAvailable = false;
    let oldFailure = false;
    const fetchBeforeSweep = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (path.endsWith("/checkout/sessions/cs_async")) return Response.json({ id: "cs_async", livemode: false, metadata: { checkout_id: "co_async" }, client_reference_id: "co_async", status: "complete", mode: "payment", currency: "usd", amount_total: 500, payment_intent: "pi_async", ...sessionUrls("co_async") });
      if (path.endsWith("/payment_intents/pi_async")) return Response.json({ id: "pi_async", livemode: false, amount: 500, amount_received: settled ? 500 : 0, currency: "usd", status: settled ? "succeeded" : "processing", latest_charge: chargeAvailable ? oldFailure ? "ch_async_old" : "ch_async" : null, metadata: { checkout_id: "co_async" } });
      if (path.endsWith("/charges/ch_async_old")) return Response.json({ id: "ch_async_old", livemode: false, payment_intent: "pi_async", amount: 500, currency: "usd", status: "failed" });
      if (path.endsWith("/charges/ch_async")) return Response.json({ id: "ch_async", livemode: false, payment_intent: "pi_async", amount: observedAmount, amount_captured: settled ? 500 : 0, currency: "usd", status: settled ? "succeeded" : "pending", paid: settled, captured: settled });
      throw new Error(`Unexpected Stripe path ${path}`);
    };
    try {
      await reconcilePendingCheckouts(deps);
      assert.equal((await db.prepare("select status from payment_checkout where id=?").bind("co_async").first<{ status: string }>())?.status, "completed");
      assert.equal(await db.prepare("select id from payment_charge where checkout_id=?").bind("co_async").first(), null);
      const asyncBody = new TextEncoder().encode(JSON.stringify({ id: "evt_asyncsuccess", type: "checkout.session.async_payment_succeeded", livemode: false, data: { object: { id: "cs_async" } } }));
      const asyncSig = createHmac("sha256", "whsec_test").update("1700000000.").update(asyncBody).digest("hex");
      const asyncEvent = await receiveStripeWebhook(deps, { body: asyncBody, signature: `t=1700000000,v1=${asyncSig}`, now: 1700000000000 });
      await assert.rejects(() => processStripeWebhook(deps, asyncEvent.id), /Checkout payment is not ready for reconciliation/);
      assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(asyncEvent.id).first<{ status: string }>())?.status, "retry");
      assert.equal(await db.prepare("select id from payment_charge where checkout_id=?").bind("co_async").first(), null);
      chargeAvailable = true;
      await assert.rejects(() => processStripeWebhook(deps, asyncEvent.id), /Checkout payment is not ready for reconciliation/);
      assert.equal(await db.prepare("select id from payment_charge where checkout_id=?").bind("co_async").first(), null);
      oldFailure = true;
      await assert.rejects(() => processStripeWebhook(deps, asyncEvent.id), /Checkout payment is not ready for reconciliation/);
      assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_async_old").first<{ status: string }>())?.status, "failed");
      assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(asyncEvent.id).first<{ status: string }>())?.status, "retry");
      oldFailure = false;
      settled = true;
      observedAmount = 499;
      await assert.rejects(() => processStripeWebhook(deps, asyncEvent.id), /Charge does not match local checkout/);
      assert.equal(await db.prepare("select id from payment_charge where checkout_id=? and status='succeeded'").bind("co_async").first(), null);
      await db.prepare("update payment_checkout set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", "co_async").run();
      await reconcilePendingCheckouts(deps);
      assert.equal(await db.prepare("select id from payment_charge where checkout_id=? and status='succeeded'").bind("co_async").first(), null);
      observedAmount = 500;
      await processStripeWebhook(deps, asyncEvent.id);
      assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_async").first<{ status: string }>())?.status, "succeeded");
      await processStripeWebhook(deps, asyncEvent.id);
      const staleFailureBody = new TextEncoder().encode(JSON.stringify({ id: "evt_asyncoldfailure", type: "checkout.session.async_payment_failed", livemode: false, data: { object: { id: "cs_async" } } }));
      const staleFailureSig = createHmac("sha256", "whsec_test").update("1700000000.").update(staleFailureBody).digest("hex");
      const staleFailure = await receiveStripeWebhook(deps, { body: staleFailureBody, signature: `t=1700000000,v1=${staleFailureSig}`, now: 1700000000000 });
      await processStripeWebhook(deps, staleFailure.id);
      assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(staleFailure.id).first<{ status: string }>())?.status, "processed");
      assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_async").first<{ status: string }>())?.status, "succeeded");
      const asyncCharges = await db.prepare("select id,status from payment_charge where checkout_id=? order by status").bind("co_async").all<{ id: string; status: string }>();
      assert.deepEqual(asyncCharges.results.map((item) => item.status), ["failed", "succeeded"]);
      for (const item of asyncCharges.results) {
        assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=?").bind(item.id).first<{ count: number }>())?.count, 1);
        const jobs = await db.prepare("select payload from queue_job_records where job_key=? and payload like ?").bind("payment.publish-event", `%${item.id}%`).all<{ payload: string }>();
        assert.equal(jobs.results.length, 1);
        const payload = JSON.parse(jobs.results[0]!.payload) as { event: string; data: { objectId: string; version: number; subject: unknown; reference: unknown } };
        assert.equal(payload.event, `payment.charge.${item.status}`);
        assert.deepEqual({ objectId: payload.data.objectId, version: payload.data.version }, { objectId: item.id, version: 1 });
        assert.deepEqual(payload.data.subject, { kind: "guest", id: subjectId });
        assert.deepEqual(payload.data.reference, { kind: "order", id: "o_2" });
      }
      await db.prepare("update payment_checkout set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", "co_async").run();
      await reconcilePendingCheckouts(deps);
      assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_async").first<{ status: string }>())?.status, "succeeded");
      await reconcilePendingCheckouts(deps);
      assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind("co_async").first<{ count: number }>())?.count, 2);
    } finally { globalThis.fetch = fetchBeforeSweep; }

    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,provider_checkout_id,return_url,cancel_url,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_async_fail", "stripe", "acct_123", "test", "guest", subjectId, "order", "o_fail", JSON.stringify({ kind: "one_time", amount: { amount: 500, currency: "USD" }, description: "Order" }), 500, "USD", "open", "cs_async_fail", "https://site.test/success", "https://site.test/cancel", 1, "2020-01-01", "2020-01-01").run();
    const failedBody = new TextEncoder().encode(JSON.stringify({ id: "evt_asyncfailed", type: "checkout.session.async_payment_failed", livemode: false, data: { object: { id: "cs_async_fail" } } }));
    const failedSig = createHmac("sha256", "whsec_test").update("1700000000.").update(failedBody).digest("hex");
    const failedEvent = await receiveStripeWebhook(deps, { body: failedBody, signature: `t=1700000000,v1=${failedSig}`, now: 1700000000000 });
    const asyncFailureReader = { ...reader,
      async getCheckout() { return { id: "cs_async_fail", livemode: false, mode: "payment", status: "complete", payment_intent: "pi_async_fail", currency: "usd", amount_total: 500, client_reference_id: "co_async_fail", metadata: { checkout_id: "co_async_fail" }, ...sessionUrls("co_async_fail") }; },
      async getPaymentIntent() { return { id: "pi_async_fail", livemode: false, amount: 500, amount_received: 0, currency: "usd", status: "requires_payment_method", latest_charge: "ch_async_fail", metadata: { checkout_id: "co_async_fail" } }; },
      async getCharge() { return { id: "ch_async_fail", livemode: false, status: "failed", amount: 500, currency: "usd", payment_intent: "pi_async_fail" }; },
    };
    await processStripeWebhook({ ...deps, createReader: () => asyncFailureReader }, failedEvent.id);
    assert.equal((await db.prepare("select status from payment_charge where checkout_id=?").bind("co_async_fail").first<{ status: string }>())?.status, "failed");

    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,return_url,cancel_url,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_old", "stripe", "acct_123", "test", "guest", subjectId, "order", "o_3", JSON.stringify({ kind: "one_time", amount: { amount: 700, currency: "USD" }, description: "Old" }), 700, "USD", "https://site.test/success", "https://site.test/cancel", "unknown", 1, "2020-01-01", "2020-01-01").run();
    await db.prepare("insert into payment_operation (id,driver,account,mode,kind,idempotency_key,fingerprint,provider_idempotency_key,object_id,status,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("op_old", "stripe", "acct_123", "test", "checkout", "old-key", "fingerprint", "provider-key", "co_old", "unknown", "2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z").run();
    const beforeOldCheckout = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const parsed = new URL(String(url));
      if (options?.method === "POST") throw new Error("must not create a second checkout");
      if (parsed.pathname.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (parsed.pathname.endsWith("/checkout/sessions")) return Response.json({ has_more: false, data: [{ id: "cs_old", metadata: { checkout_id: "co_old" }, client_reference_id: "co_old" }] });
      if (parsed.pathname.endsWith("/checkout/sessions/cs_old")) return Response.json({ id: "cs_old", livemode: false, metadata: { checkout_id: "co_old" }, client_reference_id: "co_old", status: "complete", mode: "payment", currency: "usd", amount_total: 700, success_url: "https://site.test/success?payment_checkout=co_old", cancel_url: "https://site.test/cancel?payment_checkout=co_old", payment_intent: null });
      throw new Error(`Unexpected Stripe path ${parsed.pathname}`);
    };
    try {
      await retryPaymentCheckouts(deps);
      assert.equal((await db.prepare("select status from payment_operation where id=?").bind("op_old").first<{ status: string }>())?.status, "succeeded");
      assert.equal((await db.prepare("select status from payment_checkout where id=?").bind("co_old").first<{ status: string }>())?.status, "unknown");
      await reconcilePendingCheckouts(deps, Date.now() + 31 * 60 * 1000);
      assert.equal((await db.prepare("select status from payment_checkout where id=?").bind("co_old").first<{ status: string }>())?.status, "completed");
      assert.equal(await db.prepare("select id from payment_charge where checkout_id=?").bind("co_old").first(), null);
      await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind("charge_old", "stripe", "acct_123", "test", "co_old", "ch_old", 700, "USD", 0, "succeeded", 1, "2020-01-01", "2020-01-01").run();
      await db.prepare("update payment_checkout set status='unknown',updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", "co_old").run();
      await reconcilePendingCheckouts(deps);
      assert.equal((await db.prepare("select status from payment_checkout where id=?").bind("co_old").first<{ status: string }>())?.status, "completed");
    } finally { globalThis.fetch = beforeOldCheckout; }
    const nextBody = new TextEncoder().encode(JSON.stringify({ id: "evt_456", type: "charge.succeeded", livemode: false, data: { object: { id: "ch_456" } } }));
    const nextSig = createHmac("sha256", "whsec_test").update("1700000000.").update(nextBody).digest("hex");
    const next = await receiveStripeWebhook(deps, { body: nextBody, signature: `t=1700000000,v1=${nextSig}`, now: 1700000000000 });
    const uncaptured = { ...reader, async getCharge() { return { id: "ch_456", livemode: false, status: "succeeded", paid: true, captured: false, amount: 1000, amount_captured: 0, currency: "usd", payment_intent: "pi_123" }; } };
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => uncaptured }, next.id), /not ready/);
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(next.id).first<{ status: string }>())?.status, "retry");
    assert.equal(await db.prepare("select id from payment_charge where provider_charge_id=?").bind("ch_456").first(), null);
    const wrongAccount = { ...reader, async getAccount() { return { id: "acct_other" }; } };
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => wrongAccount }, next.id), /Provider account does not match configured account/);
    const job = await db.prepare("select id,trace_id from queue_job_records where job_key=? and payload like ?")
      .bind("payment.process-webhook", `%${next.id}%`).first<{ id: string; trace_id: string }>();
    assert.ok(job);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (path.endsWith("/checkout/sessions/cs_1")) return Response.json(await reader.getCheckout());
      if (path.endsWith("/charges/ch_456")) return Response.json({ id: "ch_456", livemode: false, status: "succeeded", paid: true, captured: true, amount: 1000, amount_captured: 1000, currency: "usd", payment_intent: "pi_123" });
      if (path.endsWith("/payment_intents/pi_123")) return Response.json({ id: "pi_123", livemode: false, amount: 1000, amount_received: 1000, currency: "usd", status: "succeeded", latest_charge: "ch_456", metadata: { checkout_id: "co_1" } });
      throw new Error(`Unexpected Stripe path ${path}`);
    };
    try {
      await db.prepare("update payment_webhook set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", next.id).run();
      await db.prepare("update payment_webhook set error=null where id=?").bind(next.id).run();
      await retryPaymentWebhooks({ ...deps, payment: { async processWebhook() { throw new Error("Local worker interrupted"); } } });
      assert.deepEqual(await db.prepare("select status,error from payment_webhook where id=?").bind(next.id).first(),
        { status: "retry", error: "Payment webhook processing failed" });
      await db.prepare("update payment_webhook set updated_at=? where id=?").bind("2020-01-01T00:00:00.000Z", next.id).run();
      await retryPaymentWebhooks({ ...deps, payment: { processWebhook: (id) => processStripeWebhook(deps, id) } });
      assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(next.id).first<{ status: string }>())?.status, "processed");
      const outcome = await runtime.queue.consume({ kind: "job", delivery: "persistent", jobId: job.id, traceId: job.trace_id }, { attempt: 1 });
      assert.equal(outcome.status, "completed");
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(next.id).first<{ status: string }>())?.status, "processed");
    const privateBody = new TextEncoder().encode(JSON.stringify({ id: "evt_private", type: "charge.succeeded", livemode: false, data: { object: { id: "ch_private" } } }));
    const privateSig = createHmac("sha256", "whsec_test").update("1700000000.").update(privateBody).digest("hex");
    const privateEvent = await receiveStripeWebhook(deps, { body: privateBody, signature: `t=1700000000,v1=${privateSig}`, now: 1700000000000 });
    const privateJob = await db.prepare("select id,trace_id from queue_job_records where job_key=? and payload like ?")
      .bind("payment.process-webhook", `%${privateEvent.id}%`).first<{ id: string; trace_id: string }>();
    assert.ok(privateJob);
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error("sk_test_sensitive provider details"); };
    try {
      await runtime.queue.consume({ kind: "job", delivery: "persistent", jobId: privateJob.id, traceId: privateJob.trace_id }, { attempt: 1 });
    } finally { globalThis.fetch = previousFetch; }
    const failedJob = await db.prepare("select status,error_message from queue_job_records where id=?").bind(privateJob.id).first<{ status: string; error_message: string }>();
    assert.equal(failedJob?.status, "consume_failed");
    assert.equal(failedJob?.error_message, "Payment webhook processing failed");
    const failedAttempt = await db.prepare("select error_message from queue_job_attempts where job_id=?").bind(privateJob.id).first<{ error_message: string }>();
    assert.equal(failedAttempt?.error_message, "Payment webhook processing failed");
    const subscriptionBody = new TextEncoder().encode(JSON.stringify({ id: "evt_sub", type: "invoice.created", livemode: false, data: { object: { id: "in_1" } } }));
    const subscriptionSig = createHmac("sha256", "whsec_test").update("1700000000.").update(subscriptionBody).digest("hex");
    const subscription = await receiveStripeWebhook(deps, { body: subscriptionBody, signature: `t=1700000000,v1=${subscriptionSig}`, now: 1700000000000 });
    await processStripeWebhook({ ...deps, createReader: () => { throw new Error("unhandled event must not query"); } }, subscription.id);
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(subscription.id).first<{ status: string }>())?.status, "needs_reconciliation");
    await db.prepare("update payment_webhook set status='received',error=null where id=?").bind(subscription.id).run();
    let releaseFailure!: () => void, enteredFailure!: () => void;
    const waitingFailure = new Promise<void>((resolve) => { releaseFailure = resolve; }), startedFailure = new Promise<void>((resolve) => { enteredFailure = resolve; });
    const failingConfig = { ...config, async get() { enteredFailure(); await waitingFailure; throw new Error("configuration unavailable"); } };
    const delayedFailure = processStripeWebhook({ ...deps, config: failingConfig }, subscription.id);
    await startedFailure;
    await processStripeWebhook(deps, subscription.id);
    releaseFailure();
    await assert.rejects(delayedFailure, /Payment webhook processing failed/);
    assert.deepEqual(await db.prepare("select status,error from payment_webhook where id=?").bind(subscription.id).first(), { status: "needs_reconciliation", error: null });
    const offer = { key: "pro", version: 1, kind: "recurring", amount: { amount: 1000, currency: "USD" }, description: "Pro", interval: "month", trialDays: 14 };
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_sub", "stripe", "acct_123", "test", "guest", subjectId, "membership", "m_1", JSON.stringify(offer), 1000, "USD", "open", 1, "2026-01-01", "2026-01-01").run();
    await db.prepare("update payment_checkout set return_url=?,cancel_url=? where id=?").bind("https://site.test/success", "https://site.test/cancel", "co_sub").run();
    const subBody = new TextEncoder().encode(JSON.stringify({ id: "evt_sub2", type: "customer.subscription.created", livemode: false, data: { object: { id: "sub_1" } } }));
    const subSig = createHmac("sha256", "whsec_test").update("1700000000.").update(subBody).digest("hex");
    const subEvent = await receiveStripeWebhook(deps, { body: subBody, signature: `t=1700000000,v1=${subSig}`, now: 1700000000000 });
    const trialReader = { ...reader, async listCheckoutSessionsForSubscription() { return { has_more: false, data: [{ id: "cs_sub", livemode: false, metadata: { checkout_id: "co_sub" }, client_reference_id: "co_sub", mode: "subscription", currency: "usd", amount_total: 0, status: "complete", subscription: "sub_1", ...sessionUrls("co_sub") }] }; }, async getSubscription() { return {
      id: "sub_1", livemode: false, metadata: { checkout_id: "co_sub" }, status: "trialing", cancel_at_period_end: false, trial_end: 1800000000,
      items: { has_more: false, data: [{ quantity: 1, current_period_end: 1800000000, price: { id: "price_1", unit_amount: 1000, currency: "usd", billing_scheme: "per_unit", transform_quantity: null, custom_unit_amount: null, recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } }] },
    }; } };
    await processStripeWebhook({ ...deps, createReader: () => trialReader }, subEvent.id);
    assert.equal((await db.prepare("select status from payment_subscription where provider_subscription_id=?").bind("sub_1").first<{ status: string }>())?.status, "trialing");
    assert.equal((await db.prepare("select status from payment_checkout where id=?").bind("co_sub").first<{ status: string }>())?.status, "completed");
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(subEvent.id).first<{ status: string }>())?.status, "processed");
    const renewalReader = {
      ...reader,
      async getSubscription() { return { id: "sub_1", livemode: false, metadata: { checkout_id: "co_sub" }, status: "active", cancel_at_period_end: false, trial_end: 1800000000,
        items: { has_more: false, data: [{ quantity: 1, current_period_end: 1803000000, price: { id: "price_1", unit_amount: 1000, currency: "usd", billing_scheme: "per_unit", transform_quantity: null, custom_unit_amount: null, recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } }] } }; },
      async getInvoice() { return { id: "in_2", livemode: false, parent: { type: "subscription_details", subscription_details: { subscription: "sub_1" } }, status: "paid", billing_reason: "subscription_cycle", amount_due: 1000, amount_paid: 1000, amount_remaining: 0, currency: "usd" }; },
      async getInvoicePayment() { return { id: "inpay_2", livemode: false, status: "paid", invoice: "in_2" }; },
      async listInvoicePayments() { return { has_more: false, data: [{ id: "inpay_2", invoice: "in_2", livemode: false, status: "paid", amount_paid: 1000, currency: "usd", payment: { type: "payment_intent", payment_intent: "pi_2" } }] }; },
      async getPaymentIntent() { return { id: "pi_2", livemode: false, status: "succeeded", amount_received: 1000, currency: "usd", latest_charge: "ch_renewal", metadata: {} }; },
      async getCharge() { return { id: "ch_renewal", livemode: false, status: "succeeded", paid: true, captured: true, amount: 1000, amount_captured: 1000, currency: "usd", payment_intent: "pi_2" }; },
    };
    const send = async (id: string, type: string, objectId: string) => {
      const bytes = new TextEncoder().encode(JSON.stringify({ id, type, livemode: false, data: { object: { id: objectId } } }));
      const signed = createHmac("sha256", "whsec_test").update("1700000000.").update(bytes).digest("hex");
      return receiveStripeWebhook(deps, { body: bytes, signature: `t=1700000000,v1=${signed}`, now: 1700000000000 });
    };
    const checkoutEvent = await send("evt_checkout", "checkout.session.completed", "cs_sub");
    const checkoutReader = { ...trialReader, async getCheckout() { return { id: "cs_sub", livemode: false, metadata: { checkout_id: "co_sub" }, client_reference_id: "co_sub", mode: "subscription", currency: "usd", amount_total: 0, status: "complete", subscription: "sub_1", ...sessionUrls("co_sub") }; } };
    await processStripeWebhook({ ...deps, createReader: () => checkoutReader }, checkoutEvent.id);
    assert.equal((await db.prepare("select status from payment_checkout where id=?").bind("co_sub").first<{ status: string }>())?.status, "completed");
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind("co_sub").first<{ count: number }>())?.count, 0);
    const asyncSubscriptionEvent = await send("evt_subasync", "checkout.session.async_payment_succeeded", "cs_sub");
    await processStripeWebhook({ ...deps, createReader: () => ({ ...checkoutReader, getSubscription: renewalReader.getSubscription }) }, asyncSubscriptionEvent.id);
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(asyncSubscriptionEvent.id).first<{ status: string }>())?.status, "processed");
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind("co_sub").first<{ count: number }>())?.count, 0);
    let invoiceReady = false;
    const asyncInvoiceReader = { ...renewalReader,
      async getCheckout() { return { ...await checkoutReader.getCheckout(), invoice: "in_2" }; },
      async getInvoice() { return { ...await renewalReader.getInvoice(), status: invoiceReady ? "paid" : "open" }; },
    };
    const asyncInvoiceEvent = await send("evt_subasyncinvoice", "checkout.session.async_payment_succeeded", "cs_sub");
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => asyncInvoiceReader }, asyncInvoiceEvent.id), /Checkout payment is not ready for reconciliation/);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind("co_sub").first<{ count: number }>())?.count, 0);
    invoiceReady = true;
    await processStripeWebhook({ ...deps, createReader: () => asyncInvoiceReader }, asyncInvoiceEvent.id);
    assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_renewal").first<{ status: string }>())?.status, "succeeded");
    const olderAsyncFailure = await send("evt_subasyncoldfailure", "checkout.session.async_payment_failed", "cs_sub");
    await processStripeWebhook({ ...deps, createReader: () => asyncInvoiceReader }, olderAsyncFailure.id);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind("ch_renewal").first<{ count: number }>())?.count, 1);
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,provider_checkout_id,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("co_trial_sweep", "stripe", "acct_123", "test", "member", "m_2", "membership", "m_2", JSON.stringify(offer), 1000, "USD", "open", "cs_trial_sweep", 1, "2020-01-01", "2020-01-01").run();
    await db.prepare("update payment_checkout set return_url=?,cancel_url=? where id=?").bind("https://site.test/success", "https://site.test/cancel", "co_trial_sweep").run();
    const beforeTrialSweep = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (path.endsWith("/checkout/sessions/cs_trial_sweep")) return Response.json({ id: "cs_trial_sweep", livemode: false, metadata: { checkout_id: "co_trial_sweep" }, client_reference_id: "co_trial_sweep", mode: "subscription", currency: "usd", amount_total: 0, status: "complete", subscription: "sub_trial_sweep", ...sessionUrls("co_trial_sweep") });
      if (path.endsWith("/subscriptions/sub_trial_sweep")) return Response.json({ ...(await trialReader.getSubscription()), id: "sub_trial_sweep", metadata: { checkout_id: "co_trial_sweep" } });
      throw new Error(`Unexpected Stripe path ${path}`);
    };
    try {
      await reconcilePendingCheckouts(deps);
      assert.equal((await db.prepare("select status from payment_subscription where provider_subscription_id=?").bind("sub_trial_sweep").first<{ status: string }>())?.status, "trialing");
      assert.equal(await db.prepare("select id from payment_charge where checkout_id=?").bind("co_trial_sweep").first(), null);
    } finally { globalThis.fetch = beforeTrialSweep; }
    const invoice = await send("evt_invoice", "invoice.paid", "in_2");
    const cursors: (string | undefined)[] = [];
    const pagedReader = { ...renewalReader, async listInvoicePayments(_id: string, cursor?: string) {
      cursors.push(cursor);
      if (!cursor) return { has_more: true, data: [{ id: "inpay_old", invoice: "in_2", livemode: false, status: "canceled", currency: "usd", payment: { type: "charge" } }] };
      assert.equal(cursor, "inpay_old");
      return renewalReader.listInvoicePayments();
    }, async listCharges() { return { has_more: false, data: [await renewalReader.getCharge()] }; } };
    await processStripeWebhook({ ...deps, createReader: () => pagedReader }, invoice.id);
    assert.deepEqual(cursors, [undefined, "inpay_old", undefined, "inpay_old"]);
    assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_renewal").first<{ status: string }>())?.status, "succeeded");
    const invoicePayment = await send("evt_inpay", "invoice_payment.paid", "inpay_2");
    await processStripeWebhook({ ...deps, createReader: () => renewalReader }, invoicePayment.id);
    const chargeEvent = await send("evt_renewal", "charge.succeeded", "ch_renewal");
    await processStripeWebhook({ ...deps, createReader: () => renewalReader }, chargeEvent.id);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind("ch_renewal").first<{ count: number }>())?.count, 1);
    const noPayment = { ...renewalReader, async getInvoice() { return { id: "in_trial", livemode: false, parent: { type: "subscription_details", subscription_details: { subscription: "sub_1" } }, status: "paid", billing_reason: "subscription_create", amount_due: 0, amount_paid: 0, amount_remaining: 0, currency: "usd" }; },
      async listInvoicePayments() { throw new Error("zero invoice has no payment to fetch"); } };
    const trialInvoice = await send("evt_trial", "invoice.paid", "in_trial");
    await processStripeWebhook({ ...deps, createReader: () => noPayment }, trialInvoice.id);
    const asyncTrial = await send("evt_asynctrial", "checkout.session.async_payment_succeeded", "cs_sub");
    await processStripeWebhook({ ...deps, createReader: () => ({ ...noPayment, async getCheckout() { return { ...await checkoutReader.getCheckout(), invoice: "in_trial" }; } }) }, asyncTrial.id);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind("co_sub").first<{ count: number }>())?.count, 1);
    await db.prepare("update payment_subscription set reconcile_at=? where provider_subscription_id=?").bind(new Date().toISOString(), "sub_trial_sweep").run();
    const beforeInvoiceSweep = globalThis.fetch;
    let invoiceMismatch = true;
    let terminalStatus: "void" | "uncollectible" | undefined;
    globalThis.fetch = async (url) => {
      const parsed = new URL(String(url));
      const path = parsed.pathname;
      if (path.endsWith("/account")) return Response.json({ id: "acct_123" });
      if (path.endsWith("/subscriptions/sub_1")) return Response.json(await renewalReader.getSubscription());
      const terminalInvoice = { ...(await renewalReader.getInvoice()), id: `in_${terminalStatus}`, status: terminalStatus, amount_due: 0 };
      if (path.endsWith("/invoices")) {
        if (terminalStatus) return Response.json({ has_more: false, data: [terminalInvoice] });
        if (!parsed.searchParams.get("starting_after")) return Response.json({ has_more: true, data: [{ ...(await renewalReader.getInvoice()), id: "in_3" }] });
        assert.equal(parsed.searchParams.get("starting_after"), "in_3");
        return Response.json({ has_more: false, data: [await noPayment.getInvoice()] });
      }
      if (terminalStatus && path.endsWith(`/invoices/in_${terminalStatus}`)) return Response.json(terminalInvoice);
      if (path.endsWith("/invoices/in_3")) return Response.json({ ...(await renewalReader.getInvoice()), id: "in_3", ...(invoiceMismatch ? { parent: { type: "subscription_details", subscription_details: { subscription: "sub_other" } } } : {}) });
      if (path.endsWith("/invoices/in_trial")) return Response.json(await noPayment.getInvoice());
      if (path.endsWith("/invoice_payments")) {
        if (terminalStatus) return Response.json({ has_more: false, data: [{ id: `inpay_${terminalStatus}`, invoice: `in_${terminalStatus}`, livemode: false, status: "open", amount_requested: 1000, currency: "usd", payment: { type: "payment_intent", payment_intent: `pi_${terminalStatus}` } }] });
        return Response.json({ has_more: false, data: [{ id: "inpay_3", invoice: "in_3", livemode: false, status: "paid", amount_paid: 1000, amount_requested: 1000, currency: "usd", payment: { type: "payment_intent", payment_intent: "pi_3" } }] });
      }
      if (terminalStatus && path.endsWith(`/payment_intents/pi_${terminalStatus}`)) return Response.json({ id: `pi_${terminalStatus}`, livemode: false, status: "requires_payment_method", currency: "usd", latest_charge: `ch_${terminalStatus}` });
      if (path.endsWith("/payment_intents/pi_3")) return Response.json({ id: "pi_3", livemode: false, status: "succeeded", amount_received: 1000, currency: "usd", latest_charge: "ch_3" });
      if (path.endsWith("/charges")) {
        if (terminalStatus) return Response.json({ has_more: false, data: [{ id: `ch_${terminalStatus}`, livemode: false, status: "failed", amount: 1000, currency: "usd", payment_intent: `pi_${terminalStatus}` }] });
        if (!parsed.searchParams.get("starting_after")) return Response.json({ has_more: true, data: [{ id: "ch_3", livemode: false, status: "succeeded", paid: true, captured: true, amount: 1000, amount_captured: 1000, currency: "usd", payment_intent: "pi_3" }] });
        assert.equal(parsed.searchParams.get("starting_after"), "ch_3");
        return Response.json({ has_more: false, data: [{ id: "ch_oldfail", livemode: false, status: "failed", amount: 1000, currency: "usd", payment_intent: "pi_3" }] });
      }
      if (path.endsWith("/charges/ch_3")) return Response.json({ id: "ch_3", livemode: false, status: "succeeded", paid: true, captured: true, amount: 1000, amount_captured: 1000, currency: "usd", payment_intent: "pi_3" });
      throw new Error(`Unexpected Stripe path ${path}`);
    };
    try {
      await reconcilePaymentSubscriptions(deps);
      assert.equal((await db.prepare("select reconcile_cursor from payment_subscription where provider_subscription_id=?").bind("sub_1").first<{ reconcile_cursor: string | null }>())?.reconcile_cursor, "in_3");
      assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind("ch_3").first<{ count: number }>())?.count, 0);
      const stale = () => db.prepare("update payment_subscription set reconcile_at=? where provider_subscription_id=?").bind("2020-01-01T00:00:00.000Z", "sub_1").run();
      await stale();
      const working = globalThis.fetch;
      try {
        globalThis.fetch = async () => { throw new Error("Local subscription inventory unavailable"); };
        await reconcilePaymentSubscriptions(deps);
        assert.deepEqual(await db.prepare("select reconcile_error from payment_subscription where provider_subscription_id=?").bind("sub_1").first(),
          { reconcile_error: "Subscription reconciliation failed" });
      } finally { globalThis.fetch = working; }
      await stale();
      await reconcilePaymentSubscriptions(deps);
      const afterFailedPass = await db.prepare("select reconcile_cursor,reconcile_error from payment_subscription where provider_subscription_id=?").bind("sub_1").first<{ reconcile_cursor: string | null; reconcile_error: string | null }>();
      assert.equal(afterFailedPass?.reconcile_cursor, null);
      assert.equal(afterFailedPass?.reconcile_error, "One or more invoices require reconciliation");
      invoiceMismatch = false;
      await stale();
      await reconcilePaymentSubscriptions(deps);
      assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind("ch_3").first<{ count: number }>())?.count, 1);
      assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_oldfail").first<{ status: string }>())?.status, "failed");
      await stale();
      await reconcilePaymentSubscriptions(deps);
      const afterCleanPass = await db.prepare("select reconcile_cursor,reconcile_error from payment_subscription where provider_subscription_id=?").bind("sub_1").first<{ reconcile_cursor: string | null; reconcile_error: string | null }>();
      assert.equal(afterCleanPass?.reconcile_cursor, null);
      assert.equal(afterCleanPass?.reconcile_error, null);
      assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind("co_sub").first<{ count: number }>())?.count, 3);
      for (const status of ["void", "uncollectible"] as const) {
        terminalStatus = status;
        await stale();
        await reconcilePaymentSubscriptions(deps);
        assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind(`ch_${status}`).first<{ status: string }>())?.status, "failed");
        await stale();
        await reconcilePaymentSubscriptions(deps);
        assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind(`ch_${status}`).first<{ count: number }>())?.count, 1);
      }
    } finally { globalThis.fetch = beforeInvoiceSweep; }
    const partialReader = { ...renewalReader, async listInvoicePayments() { return { has_more: true, data: [] }; } };
    const partialEvent = await send("evt_partial", "invoice.paid", "in_2");
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => partialReader }, partialEvent.id), /require reconciliation/);
    assert.equal((await db.prepare("select status from payment_webhook where id=?").bind(partialEvent.id).first<{ status: string }>())?.status, "retry");
    const repeatedReader = { ...renewalReader, async listInvoicePayments() { return { has_more: true, data: [{ id: "inpay_repeat" }] }; } };
    const repeatedEvent = await send("evt_repeatedpage", "invoice.paid", "in_2");
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => repeatedReader }, repeatedEvent.id), /require reconciliation/);
    const failureReader = { ...renewalReader, async getSubscription() { const current = await renewalReader.getSubscription(); return { ...current, status: "past_due" }; },
      async getInvoice() { const current = await renewalReader.getInvoice(); return { ...current, status: "open" }; } };
    const failedInvoice = await send("evt_failed", "invoice.payment_failed", "in_2");
    await processStripeWebhook({ ...deps, createReader: () => failureReader }, failedInvoice.id);
    assert.equal((await db.prepare("select status from payment_subscription where provider_subscription_id=?").bind("sub_1").first<{ status: string }>())?.status, "past_due");
    assert.equal((await db.prepare("select count(*) as count from payment_charge where checkout_id=?").bind("co_sub").first<{ count: number }>())?.count, 5);
    const declineReader = { ...failureReader,
      async listInvoicePayments() { return { has_more: false, data: [{ id: "inpay_fail", invoice: "in_2", livemode: false, status: "open", amount_requested: 1000, currency: "usd", payment: { type: "payment_intent", payment_intent: "pi_fail" } }] }; },
      async getPaymentIntent() { return { id: "pi_fail", livemode: false, currency: "usd", status: "requires_payment_method", latest_charge: "ch_fail" }; },
      async getCharge() { return { id: "ch_fail", livemode: false, status: "failed", amount: 1000, currency: "usd", payment_intent: "pi_fail" }; },
    };
    const asyncDecline = await send("evt_subasyncdecline", "checkout.session.async_payment_failed", "cs_sub");
    await processStripeWebhook({ ...deps, createReader: () => ({ ...declineReader, async getCheckout() { return { ...await checkoutReader.getCheckout(), invoice: "in_2" }; } }) }, asyncDecline.id);
    assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_fail").first<{ status: string }>())?.status, "failed");
    const declined = await send("evt_declined", "invoice.payment_failed", "in_2");
    await processStripeWebhook({ ...deps, createReader: () => declineReader }, declined.id);
    assert.equal((await db.prepare("select status from payment_charge where provider_charge_id=?").bind("ch_fail").first<{ status: string }>())?.status, "failed");
    const duplicateDecline = await send("evt_declinedagain", "invoice.payment_failed", "in_2");
    await processStripeWebhook({ ...deps, createReader: () => declineReader }, duplicateDecline.id);
    assert.equal((await db.prepare("select count(*) as count from payment_charge where provider_charge_id=?").bind("ch_fail").first<{ count: number }>())?.count, 1);
    const declinedCharge = await db.prepare("select id from payment_charge where provider_charge_id=?").bind("ch_fail").first<{ id: string }>();
    assert.ok(declinedCharge);
    assert.equal((await db.prepare("select count(*) as count from payment_transition where object_id=? and event_key='payment.charge.failed'").bind(declinedCharge.id).first<{ count: number }>())?.count, 1);
    const variableReader = { ...renewalReader,
      async getInvoice() { return { ...(await renewalReader.getInvoice()), id: "in_var", amount_due: 900, amount_paid: 900 }; },
      async listInvoicePayments() { return { has_more: false, data: [{ id: "inpay_var", invoice: "in_var", livemode: false, status: "paid", amount_paid: 900, currency: "usd", payment: { type: "payment_intent", payment_intent: "pi_var" } }] }; },
      async getPaymentIntent() { return { id: "pi_var", livemode: false, status: "succeeded", amount_received: 900, currency: "usd", latest_charge: "ch_var" }; },
      async getCharge() { return { id: "ch_var", livemode: false, status: "succeeded", paid: true, captured: true, amount: 900, amount_captured: 900, currency: "usd", payment_intent: "pi_var" }; },
    };
    const mismatch = await send("evt_varwrong", "invoice.paid", "in_var");
    await assert.rejects(() => processStripeWebhook({ ...deps, createReader: () => ({ ...variableReader, async getCharge() { return { ...(await variableReader.getCharge()), amount_captured: 899 }; } }) }, mismatch.id), /Payment webhook processing failed/);
    assert.equal(await db.prepare("select id from payment_charge where provider_charge_id='ch_var'").first(), null);
    const variable = await send("evt_varpaid", "invoice.paid", "in_var");
    await processStripeWebhook({ ...deps, createReader: () => variableReader }, variable.id);
    await processStripeWebhook({ ...deps, createReader: () => variableReader }, variable.id);
    assert.deepEqual(await db.prepare("select amount,currency,status from payment_charge where provider_charge_id='ch_var'").first(), { amount: 900, currency: "USD", status: "succeeded" });
    const variableDeclineReader = { ...failureReader,
      async getInvoice() { return { ...(await failureReader.getInvoice()), id: "in_varfail", amount_due: 1100 }; },
      async listInvoicePayments() { return { has_more: false, data: [{ id: "inpay_varfail", invoice: "in_varfail", livemode: false, status: "open", amount_requested: 1100, currency: "usd", payment: { type: "payment_intent", payment_intent: "pi_varfail" } }] }; },
      async getPaymentIntent() { return { id: "pi_varfail", livemode: false, currency: "usd", status: "requires_payment_method", latest_charge: "ch_varfail" }; },
      async getCharge() { return { id: "ch_varfail", livemode: false, status: "failed", amount: 1100, currency: "usd", payment_intent: "pi_varfail" }; },
    };
    const variableDecline = await send("evt_varfail", "invoice.payment_failed", "in_varfail");
    await processStripeWebhook({ ...deps, createReader: () => variableDeclineReader }, variableDecline.id);
    assert.deepEqual(await db.prepare("select amount,currency,status from payment_charge where provider_charge_id='ch_varfail'").first(), { amount: 1100, currency: "USD", status: "failed" });
  } finally {
    globalThis.fetch = originalFetch;
    await transport.close?.();
  }
}
