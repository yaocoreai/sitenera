import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createSqliteDatabase, loadSqliteConstructor } from "@platform/database/sqlite.ts";
import { createMemoryQueueRuntime } from "@platform/queue/memory.ts";
import { appQueues } from "@service/app/background-modules.ts";
import { renderSqlSchema } from "@platform/database/schema-sql.ts";
import { paypalSubscriptionProductId } from "@service/common/payment/drivers/paypal-subscriptions.ts";
import { reconcilePayPalSubscription } from "@service/common/payment/drivers/paypal-subscription-reconcile.ts";
import { reconcilePayPalSubscriptionPayment } from "@service/common/payment/drivers/paypal-subscription-payment.ts";
import { createStaticBackgroundCatalog } from "@service/common/queue/catalog.ts";
import { defineBackgroundModule, defineBackgroundModules } from "@service/common/queue/contribution.ts";
import { loadBackgroundDefinitions } from "@service/common/queue/definitions.ts";
import { createBackgroundRuntime } from "@service/common/queue/runtime.ts";
import { applicationDatabaseSchema } from "../../../database/schema.ts";

it("binds a verified PayPal trial to its checkout and reconciles later states", async () => {
  const dir = await mkdtemp(join(tmpdir(), "paypal-subscription-"));
  const db = createSqliteDatabase(join(dir, "db.sqlite"), await loadSqliteConstructor());
  const transport = createMemoryQueueRuntime([{ key: "default", maxDeliveryAttempts: 3, deadLetterQueue: "default-dlq" }]);
  try {
    db.execute(renderSqlSchema(applicationDatabaseSchema));
    const definitions = await loadBackgroundDefinitions({ queues: appQueues, modules: defineBackgroundModules([defineBackgroundModule("payment", () => import("@service/common/payment/background.ts"))]) });
    const runtime = createBackgroundRuntime({ database: db, transport, catalog: createStaticBackgroundCatalog(definitions), capabilities: { async get(name) { if (name === "event") return runtime.event; throw new Error(`Unexpected capability ${name}`); } } });
    const at = new Date().toISOString();
    await db.prepare("insert into payment_checkout (id,driver,account,mode,subject_kind,subject_id,reference_kind,reference_id,purchase_snapshot,amount,currency,status,version,created_at,updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("checkout", "paypal", "client", "test", "member", "member", "order", "order", '{"kind":"recurring","interval":"month","trialDays":14}', 1200, "USD", "unknown", 1, at, at).run();
    const plan = { id: "P-123", product_id: await paypalSubscriptionProductId("checkout"), billing_cycles: [
      { tenure_type: "TRIAL", sequence: 1, total_cycles: 1, frequency: { interval_unit: "DAY", interval_count: 14 } },
      { tenure_type: "REGULAR", sequence: 2, total_cycles: 0, frequency: { interval_unit: "MONTH", interval_count: 1 }, pricing_scheme: { fixed_price: { currency_code: "USD", value: "12.00" } } },
    ], payment_preferences: { auto_bill_outstanding: false } };
    const remote: Record<string, unknown> = { id: "I-123", plan_id: "P-123", custom_id: "checkout", status: "ACTIVE", billing_info: { next_billing_time: "2027-01-15T00:00:00Z", cycle_executions: [{ tenure_type: "TRIAL", sequence: 1, cycles_completed: 0, cycles_remaining: 1 }] } };
    const deps = { database: db, queue: runtime.queue }, input = { account: "client", mode: "test" as const, providerSubscriptionId: "I-123", reader: { getSubscription: async () => remote, getPlan: async () => plan } };
    await assert.rejects(() => reconcilePayPalSubscription(deps, { ...input, expectedCheckoutId: "wrong" }), /association mismatch/);
    assert.deepEqual(await db.prepare("select status,provider_checkout_id from payment_checkout where id='checkout'").first(), { status: "unknown", provider_checkout_id: null });
    assert.equal((await db.prepare("select count(*) as count from payment_subscription").first<{ count: number }>())?.count, 0);
    assert.equal((await reconcilePayPalSubscription(deps, input)).status, "trialing");
    remote.billing_info = { next_billing_time: "2027-01-15T00:00:00Z", cycle_executions: [{ tenure_type: "TRIAL", sequence: 1, cycles_completed: 0 }] };
    assert.equal((await reconcilePayPalSubscription(deps, input)).status, "trialing");
    remote.billing_info = { next_billing_time: "2027-01-15T00:00:00Z", cycle_executions: [{ tenure_type: "TRIAL", sequence: 1, cycles_completed: 0, cycles_remaining: 0 }] };
    await assert.rejects(() => reconcilePayPalSubscription(deps, input), /Invalid PayPal trial state/);
    assert.deepEqual(await db.prepare("select status,provider_checkout_id from payment_checkout where id='checkout'").first(), { status: "completed", provider_checkout_id: "I-123" });
    assert.equal((await db.prepare("select count(*) as count from payment_charge").first<{ count: number }>())?.count, 0);
    remote.billing_info = { next_billing_time: "2027-01-15T00:00:00Z", cycle_executions: [{ tenure_type: "TRIAL", sequence: 1, cycles_completed: 0 }] };
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; }), started = new Promise<void>((resolve) => { entered = resolve; });
    const staleRemote = structuredClone(remote);
    const stale = reconcilePayPalSubscription(deps, { ...input, reader: { getPlan: async () => plan, getSubscription: async () => { entered(); await waiting; return staleRemote; } } });
    await started;
    remote.billing_info = { next_billing_time: "2027-02-15T00:00:00Z", cycle_executions: [{ tenure_type: "TRIAL", sequence: 1, cycles_completed: 1, cycles_remaining: 0 }] };
    assert.equal((await reconcilePayPalSubscription(deps, input)).status, "active");
    release();
    await assert.rejects(stale, /subscription changed during reconciliation/);
    remote.billing_info = { next_billing_time: "2027-02-15T00:00:00Z", cycle_executions: [{ tenure_type: "TRIAL", sequence: 1, cycles_completed: 1 }] };
    assert.equal((await reconcilePayPalSubscription(deps, input)).status, "active");
    const sale: Record<string, unknown> = { id: "SALE-1", billing_agreement_id: "I-123", state: "completed", amount: { currency: "USD", total: "12.00" } };
    const fetcher: typeof fetch = async (request) => {
      const path = new URL(String(request)).pathname;
      const response = path === "/v1/oauth2/token" ? { access_token: "token", expires_in: 3600 } : path === "/v1/payments/sale/SALE-1" ? sale :
        path === "/v1/billing/subscriptions/I-123" ? remote : path === "/v1/billing/plans/P-123" ? plan : null;
      if (!response) throw new Error(`Unexpected PayPal path ${path}`);
      return Response.json(response);
    };
    const saleInput = { settings: { accountId: "client", apiKey: "secret", mode: "test" as const, options: { merchantId: "MERCHANT" } }, saleId: "SALE-1", expectedSubscriptionId: "I-123", fetch: fetcher };
    assert.equal((await reconcilePayPalSubscriptionPayment(deps, saleInput)).changed, true);
    assert.equal((await reconcilePayPalSubscriptionPayment(deps, saleInput)).changed, false);
    assert.deepEqual(await db.prepare("select provider_charge_id,amount,currency from payment_charge").first(), { provider_charge_id: "sale:SALE-1", amount: 1200, currency: "USD" });
    sale.amount = { currency: "USD", total: "13.00" };
    await assert.rejects(() => reconcilePayPalSubscriptionPayment(deps, saleInput), /amount mismatch/);
    remote.status = "CANCELLED";
    assert.equal((await reconcilePayPalSubscription(deps, input)).status, "canceled");
    await db.prepare("update payment_checkout set status='open' where id='checkout'").run();
    sale.amount = { currency: "USD", total: "12.00" };
    assert.equal((await reconcilePayPalSubscriptionPayment(deps, saleInput)).changed, false);
    assert.equal((await db.prepare("select status from payment_checkout where id='checkout'").first<{ status: string }>())?.status, "completed");
    remote.custom_id = "wrong";
    await assert.rejects(() => reconcilePayPalSubscription(deps, input), /association mismatch/);
  } finally { await transport.close?.(); db.close(); await rm(dir, { recursive: true, force: true }); }
});
