import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "@service/app/background-modules.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { openBackgroundRuntime } from "@service/common/queue/open.ts";
import { createConfigService } from "@service/common/config/service.ts";
import { openCache } from "@platform/cache/standalone.ts";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";
import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { refundRetryJob, cancellationRetryJob } from "@service/common/payment/schedule.ts";

const created = Date.parse("2026-01-01T00:00:00Z");
const minute = 60_000;
const firstCycle = created + 30 * minute;
const deadline = created + stripeIdempotencyWindowMs;
type Operation = "refund" | "period_end" | "now";

async function setup(t: TestContext, operation: Operation) {
  t.mock.timers.enable({ apis: ["Date"], now: firstCycle });
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema(applicationDatabaseSchema));
  const messages: unknown[] = [];
  const app = createServiceAppContext({ deployment: "workers", mode: "test", database: db,
    environment: { QUEUE: { async send(message: unknown) { messages.push(message); } } } });
  const dir = await mkdtemp(join(tmpdir(), "stripe-replay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = createConfigService({ database: db, cache: await openCache({ CACHE_DIR: dir }) });
  const runtime = await openBackgroundRuntime({ ...app, config: async () => config });
  await config.set("payment.driver.stripe", { visibility: "private", value: {
    enabled: false, accountId: "acct_123", mode: "test", apiKey: "sk_test_fixture",
  } });
  const at = new Date(created).toISOString();
  const offer = JSON.stringify({ kind: "recurring", interval: "month", amount: { amount: 500, currency: "USD" } });
  await db.prepare(`insert into payment_checkout (id, driver, account, mode, subject_kind, subject_id, reference_kind, reference_id,
    purchase_snapshot, amount, currency, status, version, created_at, updated_at)
    values ('co','stripe','acct_123','test','member','member','order','order',?,500,'USD','completed',1,?,?)`)
    .bind(offer, at, at).run();
  const refund = operation === "refund";
  if (refund) {
    await db.prepare(`insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,
      refunded_amount,refund_reserved,status,version,created_at,updated_at)
      values ('charge','stripe','acct_123','test','co','ch_1',500,'USD',0,200,'succeeded',1,?,?)`).bind(at, at).run();
    await db.prepare(`insert into payment_refund (id,driver,account,mode,charge_id,amount,currency,status,version,created_at,updated_at)
      values ('refund','stripe','acct_123','test','charge',200,'USD','unknown',1,?,?)`).bind(at, at).run();
  } else {
    await db.prepare(`insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,
      purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at)
      values ('subscription','stripe','acct_123','test','co','sub_1',?,'active',0,1,?,?)`).bind(offer, at, at).run();
  }
  const fingerprint = refund ? ["charge", 200, "USD", null] : ["subscription", operation, null];
  await db.prepare(`insert into payment_operation (id,driver,account,mode,kind,idempotency_key,fingerprint,provider_idempotency_key,
    object_id,status,created_at,updated_at,retry_until) values ('op','stripe','acct_123','test',?,'business-key',?,'provider-key',?,'unknown',?,?,?)`)
    .bind(refund ? "refund" : "cancel", JSON.stringify(fingerprint), refund ? "refund" : "subscription", at, at, new Date(deadline).toISOString()).run();

  const remote = { accepted: false, mutations: 0 };
  const postBodies = new Map<string, string>();
  const writes: { method: string; key: string | null; body: string; time: number }[] = [];
  const reads: string[] = [];
  const result = { id: "re_1", charge: "ch_1", amount: 200, currency: "usd", status: "succeeded", metadata: { refund_id: "refund" } };
  const subscription = () => ({ id: "sub_1", livemode: false, metadata: { checkout_id: "co" },
    status: remote.accepted && operation === "now" ? "canceled" : "active",
    cancel_at_period_end: remote.accepted && operation === "period_end",
    items: { data: [{ quantity: 1, price: { id: "price", unit_amount: 500, currency: "usd", billing_scheme: "per_unit",
      recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } }] } });
  const intercept = { beforeWrite: async () => {}, afterWrite: async () => {}, onAccount: () => {} };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit) => {
    const url = new URL(String(input));
    const method = init.method;
    if (method === "GET") {
      reads.push(url.pathname);
      if (url.pathname === "/v1/account") { intercept.onAccount(); return Response.json({ id: "acct_123" }); }
      if (!refund && url.pathname === "/v1/subscriptions/sub_1") return Response.json(subscription());
      if (refund && url.pathname === "/v1/refunds" && url.searchParams.get("charge") === "ch_1")
        return Response.json({ has_more: false, data: remote.accepted ? [result] : [] });
    }
    if (url.pathname !== (refund ? "/v1/refunds" : "/v1/subscriptions/sub_1") || method !== (operation === "now" ? "DELETE" : "POST"))
      throw new Error("Unexpected Stripe request " + method + " " + url);
    const key = new Headers(init.headers).get("idempotency-key");
    const body = String(init.body ?? "");
    writes.push({ method, key, body, time: Date.now() });
    await intercept.beforeWrite();
    if (operation === "now" && remote.accepted) return Response.json({ error: { message: "Already canceled" } }, { status: 400 });
    if (key && postBodies.has(key)) {
      if (postBodies.get(key) !== body) return Response.json({ error: { message: "Different parameters" } }, { status: 400 });
      return Response.json(refund ? result : subscription());
    }
    if (key) postBodies.set(key, body);
    remote.mutations++;
    remote.accepted = true;
    await intercept.afterWrite();
    return Response.json(refund ? result : subscription());
  });
  async function enqueue() {
    const index = messages.length;
    await runtime.queue.enqueue({ job: refund ? refundRetryJob : cancellationRetryJob, payload: { scheduledAt: new Date().toISOString() } });
    assert.equal(messages.length, index + 1);
    const message = messages[index];
    return async () => assert.deepEqual(await runtime.consume(message, { attempt: 1 }), { status: "completed" });
  }
  return { remote, reads, writes, intercept, enqueue,
    async run() { const consume = await enqueue(); await consume(); },
    async verifyClaimTime(time: number) {
      assert.deepEqual(await db.prepare("select updated_at from payment_operation where id='op'").first(), { updated_at: new Date(time).toISOString() });
    },
    async verify(succeeded: boolean) {
      assert.deepEqual(await db.prepare("select status from payment_operation where id='op'").first(), { status: succeeded ? "succeeded" : "unknown" });
      if (refund) {
        assert.deepEqual(await db.prepare("select refunded_amount,refund_reserved from payment_charge").first(),
          { refunded_amount: succeeded ? 200 : 0, refund_reserved: succeeded ? 0 : 200 });
        assert.deepEqual(await db.prepare("select status,provider_refund_id from payment_refund").first(),
          { status: succeeded ? "succeeded" : "unknown", provider_refund_id: succeeded ? "re_1" : null });
      } else {
        assert.deepEqual(await db.prepare("select status,cancel_at_period_end from payment_subscription").first(),
          { status: succeeded && operation === "now" ? "canceled" : "active", cancel_at_period_end: Number(succeeded && operation === "period_end") });
      }
    },
  };
}

for (const operation of ["refund", "period_end", "now"] as const) {
  const key = operation === "now" ? null : "provider-key";
  it(operation + " can be reclaimed while a previous cycle is still in flight", async t => {
    const f = await setup(t, operation);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.intercept.beforeWrite = async () => { if (f.writes.length === 1) { entered.resolve(); await release.promise; } };
    const first = f.run();
    try {
      await Promise.race([entered.promise, first.then(() => { throw new Error("First write never started"); })]);
      await f.run();
      assert.equal(f.writes.length, 1);
      t.mock.timers.setTime(firstCycle + 15 * minute);
      await f.run();
      assert.deepEqual(f.writes.map(w => w.key), [key, key]);
      assert.equal(f.writes[0]?.body, f.writes[1]?.body);
    } finally { release.resolve(); await first; }
    assert.equal(f.remote.mutations, 1);
    await f.verify(true);
  });

  it(operation + " recovers an accepted request after its response is lost", async t => {
    const f = await setup(t, operation);
    f.intercept.afterWrite = async () => { if (f.writes.length === 1) throw new TypeError("Response lost"); };
    await f.run();
    assert.equal(f.remote.accepted, true);
    await f.verify(false);
    t.mock.timers.setTime(firstCycle + 15 * minute);
    await f.run();
    assert.deepEqual(f.writes.map(w => w.key), operation === "refund" ? [key, key] : [key]);
    assert.equal(f.remote.mutations, 1);
    if (operation === "refund") assert.equal(f.writes[0]?.body, f.writes[1]?.body);
    await f.verify(true);
  });

  it(operation + " only reads provider state when a scheduled retry starts after expiry", async t => {
    const f = await setup(t, operation);
    const consume = await f.enqueue();
    t.mock.timers.setTime(deadline + minute);
    await consume();
    await f.verifyClaimTime(deadline + minute);
    await f.verify(false);
    f.remote.accepted = true;
    t.mock.timers.setTime(deadline + 16 * minute);
    await f.run();
    const path = operation === "refund" ? "/v1/refunds" : "/v1/subscriptions/sub_1";
    assert.equal(f.reads.filter(read => read === path).length, 2);
    assert.equal(f.writes.length, 0);
    await f.verify(true);
  });
}

for (const accepted of [false, true]) {
  it(`refund consults history at the send deadline when provider acceptance is ${accepted}`, async t => {
    const f = await setup(t, "refund");
    f.remote.accepted = accepted;
    t.mock.timers.setTime(deadline - 100);
    f.intercept.onAccount = () => t.mock.timers.setTime(deadline);
    await f.run();
    assert.deepEqual(f.reads, ["/v1/account", "/v1/refunds"]);
    assert.equal(f.writes.length, 0);
    await f.verify(accepted);
  });
}
