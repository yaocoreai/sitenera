import "@service/app/background-modules.ts";
import { createServiceAppContext } from "@sitenera/service/scope.ts";
import { openBackgroundRuntime } from "@service/common/queue/open.ts";
import { matchesQueryPrefix } from "./query-shape.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import type { Database, DatabaseStatement } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { reconcilePaymentSubscriptions } from "@service/common/payment/reconciliation.ts";
import type { Queue } from "@service/common/queue/model/contracts.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("only the worker that claims a stale subscription starts provider reconciliation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "payment-claim-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const old = "2020-01-01T00:00:00.000Z";
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout", "stripe", "acct_test", "test", "member", "member", "order", "order", '{"kind":"recurring"}', 100, "USD", "completed", 1, old, old).run();
    await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("subscription", "stripe", "acct_test", "test", "checkout", "sub_test", '{"kind":"recurring"}', "active", 0, 1, old, old).run();
    let reads = 0, release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const database: Database = {
      batch: (statements) => db.batch(statements),
      prepare(query) {
        const statement = db.prepare(query);
        if (!matchesQueryPrefix(query, "select id,driver,account,mode,provider_subscription_id,reconcile_cursor")) return statement;
        return new Proxy(statement, { get(target, property) {
          if (property !== "bind") { const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value; }
          return (...values: unknown[]): DatabaseStatement => {
            const bound = target.bind(...values);
            return new Proxy(bound, { get(inner, key) {
              if (key === "all") return async () => { const result = await inner.all(); if (++reads === 2) release(); await barrier; return result; };
              const value = Reflect.get(inner, key); return typeof value === "function" ? value.bind(inner) : value;
            } });
          };
        } });
      },
    };
    let sourceReads = 0;
    const config = { async get() { sourceReads++; return null; } } as unknown as Config;
    const deps = { database, config, queue: {} as Queue };
    const now = Date.now();
    await Promise.all([reconcilePaymentSubscriptions(deps, now), reconcilePaymentSubscriptions(deps, now)]);
    assert.equal(reads, 2);
    assert.equal(sourceReads, 1);
    const result = await db.prepare("select reconcile_at,reconcile_error from payment_subscription where id=?").bind("subscription").first<{ reconcile_at: string; reconcile_error: string }>();
    assert.equal(result?.reconcile_at, new Date(now).toISOString());
    assert.equal(result?.reconcile_error, "Subscription reconciliation failed");

    await db.prepare("update payment_subscription set reconcile_at=null,reconcile_error=null where id=?").bind("subscription").run();
    let signal!: () => void, finish!: () => void;
    const started = new Promise<void>((resolve) => { signal = resolve; });
    const waiting = new Promise<void>((resolve) => { finish = resolve; });
    const delayedConfig = { async get() { signal(); await waiting; return null; } } as unknown as Config;
    const delayed = reconcilePaymentSubscriptions({ database: db, config: delayedConfig, queue: {} as Queue }, now);
    await started;
    const newer = new Date(now + 31 * 60_000).toISOString();
    await db.prepare("update payment_subscription set reconcile_at=?,reconcile_error=? where id=?").bind(newer, "newer result", "subscription").run();
    finish();
    await delayed;
    assert.deepEqual(await db.prepare("select reconcile_at,reconcile_error from payment_subscription where id=?").bind("subscription").first(), { reconcile_at: newer, reconcile_error: "newer result" });
  } finally { db.close(); await rm(directory, { recursive: true, force: true }); }
});

it("only one scheduled worker retries a webhook selected concurrently", async () => {
  const directory = await mkdtemp(join(tmpdir(), "payment-webhook-claim-"));
  const db = createSqliteDatabase(join(directory, "db.sqlite"), await loadSqliteConstructor());
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const old = "2020-01-01T00:00:00.000Z";
    await db.prepare("insert into payment_webhook (id,driver,account,mode,provider_event_id,event_type,status,payload,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?)")
      .bind("webhook", "paypal", "account", "test", "provider-event", "event", "retry", "{}", old, old).run();
    let reads = 0, release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const database: Database = {
      batch: (statements) => db.batch(statements),
      prepare(query) {
        const statement = db.prepare(query);
        if (!matchesQueryPrefix(query, "select id from payment_webhook where status")) return statement;
        return new Proxy(statement, { get(target, property) {
          if (property !== "bind") { const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value; }
          return (...values: unknown[]): DatabaseStatement => {
            const bound = target.bind(...values);
            return new Proxy(bound, { get(inner, key) {
              if (key === "all") return async () => { const result = await inner.all(); if (++reads === 2) release(); await barrier; return result; };
              const value = Reflect.get(inner, key); return typeof value === "function" ? value.bind(inner) : value;
            } });
          };
        } });
      },
    };
    const { retryPaymentWebhooks } = await import("@service/common/payment/reconciliation.ts");
    let attempts = 0;
    const deps = { database, payment: { async processWebhook(id: string) { assert.equal(id, "webhook"); attempts++; } } };
    const now = Date.now();
    await Promise.all([retryPaymentWebhooks(deps, now), retryPaymentWebhooks(deps, now)]);
    assert.equal(reads, 2);
    assert.equal(attempts, 1);
    assert.equal((await db.prepare("select updated_at from payment_webhook where id=?").bind("webhook").first<{ updated_at: string }>())?.updated_at, new Date(now).toISOString());
    await db.prepare("update payment_webhook set updated_at=?,error=null where id=?").bind(old, "webhook").run();
    const newer = new Date(now + 11 * 60_000).toISOString();
    await retryPaymentWebhooks({ database: db, payment: { async processWebhook() {
      await db.prepare("update payment_webhook set updated_at=?,error=null where id=?").bind(newer, "webhook").run();
      throw new Error("older task failed");
    } } }, now);
    assert.deepEqual(await db.prepare("select updated_at,error from payment_webhook where id=?").bind("webhook").first(), { updated_at: newer, error: null });
  } finally { db.close(); await rm(directory, { recursive: true, force: true }); }
});

it("deduplicates each reconciliation branch and claims by execution time when consecutive cycles overlap", async t => {
  const db = createSqliteDatabase(":memory:", await loadSqliteConstructor());
  t.after(() => db.close());
  db.execute(renderSqlSchema(applicationDatabaseSchema));
  const sent: unknown[] = [];
  const app = createServiceAppContext({
    deployment: "workers", mode: "test", database: db,
    environment: { QUEUE: { async send(body: unknown) { sent.push(body); } } },
  });
  let calls = 0, webhookCalls = 0;
  let entered!: () => void, release!: () => void;
  const allClaimed = new Promise<void>(resolve => { entered = resolve; });
  const waiting = new Promise<void>(resolve => { release = resolve; });
  async function afterClaim() {
    calls++;
    if (calls === 4) entered();
    if (calls <= 4) await waiting;
  }
  const runtime = await openBackgroundRuntime({
    ...app,
    config: async () => ({ async get() { await afterClaim(); return null; } }),
    payment: async () => ({
      async processWebhook() { webhookCalls++; await afterClaim(); },
      async reconcileDrivers() {},
    }),
  });
  const schedule = "payment.reconcile-webhooks";
  const submit = (scheduledAt: string) => runtime.schedule.trigger({
    schedule, scheduledAt, triggerSource: "cron", traceId: crypto.randomUUID(),
  });
  const first = "2020-01-01T10:00:00.000Z";
  db.execute(`create trigger block_refund_job before insert on queue_job_records
    when new.job_key='payment.reconcile-stripe-refunds'
    begin select raise(fail, 'simulated submission failure'); end;`);
  await assert.rejects(() => submit(first), /Payment reconciliation failed/);
  assert.equal(sent.length, 5);
  db.execute("drop trigger block_refund_job");
  assert.equal((await submit(first)).accepted, true);
  assert.equal(sent.length, 6);
  assert.equal((await submit("2020-01-01T10:15:00.000Z")).accepted, true);
  assert.equal(sent.length, 12);
  const byBranch = await db.prepare("select job_key, count(*) as n from queue_job_records group by job_key order by job_key").all();
  assert.deepEqual(byBranch.results, [
    { job_key: "payment.reconcile-stripe-checkouts", n: 2 },
    { job_key: "payment.reconcile-stripe-refunds", n: 2 },
    { job_key: "payment.reconcile-stripe-subscriptions", n: 2 },
    { job_key: "payment.recover-webhooks", n: 2 },
    { job_key: "payment.retry-stripe-cancellations", n: 2 },
    { job_key: "payment.retry-stripe-refunds", n: 2 },
  ]);
  const old = "2021-01-01";
  await db.prepare("insert into payment_webhook (id,driver,account,mode,provider_event_id,event_type,status,payload,created_at,updated_at) values ('wh','stripe','acct','test','evt','test','retry','{}',?,?)").bind(old, old).run();
  await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,provider_checkout_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values ('co','stripe','acct','test','member','m','order','o','cs_test',?,100,'USD','open',1,?,?)").bind(JSON.stringify({kind:"one_time"}), old, old).run();
  await db.prepare("insert into payment_charge (id,driver,account,mode,checkout_id,provider_charge_id,amount,currency,refunded_amount,status,version,created_at,updated_at) values ('ch','stripe','acct','test','co','ch_test',100,'USD',0,'succeeded',1,?,?)").bind(old, old).run();
  await db.prepare("insert into payment_refund (id,driver,account,mode,charge_id,provider_refund_id,amount,currency,status,version,created_at,updated_at) values ('re','stripe','acct','test','ch','re_test',20,'USD','pending',1,?,?)").bind(old, old).run();
  await db.prepare("insert into payment_subscription (id,driver,account,mode,checkout_id,provider_subscription_id,purchase_snapshot,status,cancel_at_period_end,version,created_at,updated_at) values ('sub','stripe','acct','test','co','sub_test','{}','active',0,1,?,?)").bind(old, old).run();

  const consume = (messages: unknown[]) => Promise.all(messages.map(async message => {
    assert.deepEqual(await runtime.consume(message, { attempt: 1 }), { status: "completed" });
  }));
  const startedAt = new Date().toISOString();
  const running = consume(sent.slice(0, 6));
  try {
    await Promise.race([allClaimed, running]);
    assert.equal(calls, 4);
    await consume(sent.slice(6));
    assert.equal(calls, 4);
    assert.equal(webhookCalls, 1);
  } finally {
    release();
    await running;
  }
  const clocks = await db.prepare("select updated_at as stamp from payment_webhook union all select updated_at from payment_checkout union all select updated_at from payment_refund union all select reconcile_at from payment_subscription").all<{ stamp: string }>();
  assert.equal(clocks.results.length, 4);
  assert.ok(clocks.results.every(row => row.stamp >= startedAt && row.stamp <= new Date().toISOString()));
  await db.prepare("update schedule_runs set status='consume_failed' where schedule_key=? and scheduled_at=?").bind(schedule, first).run();
  assert.equal((await submit(first)).accepted, true);
  assert.equal(sent.length, 12);
});
