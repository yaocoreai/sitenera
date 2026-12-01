import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../config/contracts.ts";
import { isDatabaseConstraintError } from "../../database/error.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import { isWorkersPlatformLimitError } from "../../queue/service.ts";
import { dispatchPaymentJob } from "../dispatch.ts";
import { PaymentWebhookRejected } from "../driver-capabilities.ts";
import { paymentProcessWebhookJob } from "../events.ts";
import { recordRefundObservation } from "../refund.ts";
import { recordChargeObservation } from "../charge.ts";
import { verifyPaddleWebhook } from "./hmac-webhooks.ts";
import { parsePaddleCheckoutSettings } from "./paddle-config.ts";
import { reconcilePaddleTransaction } from "./paddle-reconcile.ts";
import { reconcilePaddleSubscription } from "./paddle-subscription.ts";
import { createPaddleDriver } from "./paddle.ts";

type Dependencies = Readonly<{ database: Database; config: Config; queue: Queue }>;
const obj = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const identifier = (value: unknown, prefix: string): value is string => typeof value === "string" && new RegExp(`^${prefix}_[a-z0-9]{26}$`).test(value);

async function source(config: Config) {
  const record = await config.get("payment.driver.paddle");
  if (record?.visibility !== "private" || !record.value || typeof record.value !== "object" || Array.isArray(record.value)) throw new Error("Payment driver is not configured");
  const value = record.value as Readonly<Record<string, unknown>>;
  return { settings: parsePaddleCheckoutSettings(value), secret: value.webhookSecret as string };
}

export async function receivePaddleWebhook(deps: Dependencies, input: Readonly<{ body: Uint8Array; headers: Headers; now?: number }>) {
  const { settings, secret } = await source(deps.config);
  const event = await verifyPaddleWebhook({ body: input.body, signature: input.headers.get("paddle-signature"), secret, ...(input.now === undefined ? {} : { now: input.now }) });
  const data = obj(event.data);
  if (!identifier(event.event_id, "evt") || typeof event.event_type !== "string" || !/^[a-z][a-z0-9_.]{0,127}$/.test(event.event_type)) throw new PaymentWebhookRejected("Invalid Paddle webhook");
  const prefix = event.event_type.startsWith("transaction.") ? "txn" : event.event_type.startsWith("subscription.") ? "sub" : event.event_type.startsWith("adjustment.") ? "adj" : null;
  if (prefix && !identifier(data.id, prefix)) throw new PaymentWebhookRejected("Invalid Paddle webhook object");
  const payload = JSON.stringify({ objectId: prefix ? data.id : null });
  const find = () => orm(deps.database)
    .table("payment_webhook")
    .select("id", "event_type", "payload")
    .where("driver", "paddle")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .where("provider_event_id", event.event_id)
    .first<{ id: string; event_type: string; payload: string }>();
  const duplicate = (row: { id: string; event_type: string; payload: string }) => {
    if (row.event_type !== event.event_type || row.payload !== payload) throw new PaymentWebhookRejected("Conflicting Paddle webhook");
    return { id: row.id, duplicate: true };
  };
  const existing = await find();
  if (existing) return duplicate(existing);
  const id = crypto.randomUUID();
  const job = await deps.queue.prepare({ job: paymentProcessWebhookJob, payload: { webhookId: id } });
  const now = new Date().toISOString();
  try {
    const db = orm(deps.database);
    await deps.database.batch([
      db
        .table("payment_webhook")
        .insert({
          id,
          driver: "paddle",
          account: settings.accountId,
          mode: settings.mode,
          provider_event_id: event.event_id,
          event_type: event.event_type,
          status: "received",
          payload,
          created_at: now,
          updated_at: now,
        })
        .statement(), ...job.statements,
    ]);
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique", "payment_webhook")) throw error;
    const found = await find();
    if (!found) throw error;
    return duplicate(found);
  }
  await dispatchPaymentJob(deps.queue, job);
  return { id, duplicate: false };
}

export async function processPaddleWebhook(deps: Dependencies, webhookId: string, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  const db = orm(deps.database);
  const row = await db
    .table("payment_webhook")
    .select("driver", "account", "mode", "event_type", "status", "payload")
    .where("id", webhookId)
    .first<{
      driver: string;
      account: string;
      mode: string;
      event_type: string;
      status: string;
      payload: string;
    }>();
  if (!row || row.status === "processed") return;
  try {
    const { settings } = await source(deps.config);
    if (row.driver !== "paddle" || row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
    const id = obj(JSON.parse(row.payload)).objectId;
    const driver = createPaddleDriver(settings, options);
    if ((await driver.getAccount()).id !== row.account) throw new Error("Paddle account mismatch");
    if (row.event_type === "transaction.completed") {
      if (!identifier(id, "txn")) throw new Error("Invalid Paddle transaction event");
      await reconcileTransactionPayment(deps, settings, id, options);
    } else if (row.event_type.startsWith("adjustment.")) {
      if (!identifier(id, "adj")) throw new Error("Invalid Paddle adjustment event");
      const adjustment = await driver.getAdjustment(id);
      if (adjustment.action !== "refund") {
        const db = orm(deps.database);
        await db
          .table("payment_webhook")
          .where("id", webhookId)
          .where("status", "<>", "processed")
          .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
          .run();
        return;
      }
      const db = orm(deps.database);
      const refund = await db
        .table("payment_refund")
        .as("r")
        .project(
          expr.col("r.id"),
          expr.col("r.amount"),
          expr.col("r.currency"),
          expr.col("c.provider_charge_id"),
        )
        .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
        .where(
          expr.all(
            expr.eq(expr.col("r.driver"), "paddle"),
            expr.eq(expr.col("r.account"), row.account),
            expr.eq(expr.col("r.mode"), row.mode),
            expr.eq(expr.col("r.provider_refund_id"), id),
          ),
        )
        .first<{ id: string; amount: number; currency: string; provider_charge_id: string }>();
      if (!refund) throw new Error("Paddle refund is not linked to a local refund");
      const normalized = driver.normalizeRefund(adjustment, { chargeId: refund.provider_charge_id, amount: Number(refund.amount), currency: refund.currency, mode: settings.mode });
      if (normalized.id !== id) throw new Error("Paddle refund identity mismatch");
      await recordRefundObservation(deps, { refundId: refund.id, providerRefundId: id, status: normalized.status });
    } else if (row.event_type.startsWith("subscription.")) {
      if (!identifier(id, "sub")) throw new Error("Invalid Paddle subscription event");
      await reconcilePaddleSubscription(deps, { settings, subscriptionId: id, ...options });
    }
    const db = orm(deps.database);
    await db
      .table("payment_webhook")
      .where("id", webhookId)
      .where("status", "<>", "processed")
      .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
      .run();
  } catch (error) {
    const db = orm(deps.database);
    await db
      .table("payment_webhook")
      .where("id", webhookId)
      .where("status", "<>", "processed")
      .update({
        status: "retry",
        error: "Paddle reconciliation failed",
        updated_at: new Date().toISOString(),
      })
      .run();
    throw new Error(isWorkersPlatformLimitError(error) ? "Payment reconciliation exceeded resource limits" : "Paddle reconciliation failed");
  }
}

async function reconcileTransactionPayment(deps: Dependencies, settings: import("../registry.ts").PaymentSourceSettings, id: string, options: Readonly<{ fetch?: typeof fetch; expectedCheckoutId?: string; expectedSubscriptionId?: string }> = {}) {
  const driver = createPaddleDriver(settings, options);
  const transaction = await driver.getTransaction(id);
  if (transaction.id !== id || (options.expectedSubscriptionId !== undefined && transaction.subscription_id !== options.expectedSubscriptionId)) throw new Error("Paddle transaction identity mismatch");
  if (transaction.origin === "subscription_payment_method_change") return;
  if (transaction.origin === "subscription_recurring") {
    if (!identifier(transaction.subscription_id, "sub")) throw new Error("Paddle renewal subscription is missing");
    const subscription = await reconcilePaddleSubscription(deps, { settings, subscriptionId: transaction.subscription_id, ...options });
    const db = orm(deps.database);
    const checkout = await db
      .table("payment_checkout")
      .select("amount", "currency")
      .where("id", subscription.checkoutId)
      .first<{ amount: number; currency: string }>();
    const items = Array.isArray(transaction.items) ? transaction.items : [];
    const item = obj(items[0]), price = obj(item.price), unit = obj(price.unit_price), totals = obj(obj(transaction.details).totals);
    if (!checkout || transaction.id !== id || transaction.status !== "completed" || transaction.currency_code !== checkout.currency ||
      items.length !== 1 || item.quantity !== 1 || unit.amount !== String(checkout.amount) || unit.currency_code !== checkout.currency ||
      price.tax_mode !== "internal" || totals.grand_total !== String(checkout.amount)) throw new Error("Paddle renewal amount mismatch");
    await recordChargeObservation(deps, { driver: "paddle", account: settings.accountId, mode: settings.mode, checkoutId: subscription.checkoutId,
      verifiedSubscriptionId: transaction.subscription_id, providerChargeId: id, amount: { amount: Number(checkout.amount), currency: checkout.currency }, status: "succeeded" });
  } else {
    const result = await reconcilePaddleTransaction(deps, { settings, transactionId: id, expectedCheckoutId: options.expectedCheckoutId, getTransaction: driver.getTransaction });
    if (result.kind === "recurring") {
      if (!identifier(result.transaction.subscription_id, "sub")) throw new Error("Paddle subscription is not ready");
      const subscription = await reconcilePaddleSubscription(deps, { settings, subscriptionId: result.transaction.subscription_id, expectedCheckoutId: result.checkoutId, ...options });
      if (!result.freeTrial) {
        const db = orm(deps.database);
        const checkout = await db
          .table("payment_checkout")
          .select("amount", "currency")
          .where("id", result.checkoutId)
          .first<{ amount: number; currency: string }>();
        if (!checkout) throw new Error("Paddle subscription checkout is missing");
        await recordChargeObservation(deps, { driver: "paddle", account: settings.accountId, mode: settings.mode, checkoutId: subscription.checkoutId,
          verifiedSubscriptionId: result.transaction.subscription_id, providerChargeId: id, amount: { amount: Number(checkout.amount), currency: checkout.currency }, status: "succeeded" });
      }
    }
  }
}

export async function reconcilePaddlePayments(deps: Dependencies, now: number, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid reconciliation time");
  const cutoff = new Date(now - 15 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const checkouts = await db
    .table("payment_checkout")
    .select("id", "account", "mode", "provider_checkout_id", "updated_at")
    .where("driver", "paddle")
    .where("status", "open")
    .whereNotNull("provider_checkout_id")
    .where("updated_at", "<", cutoff)
    .orderBy("updated_at")
    .orderBy("id")
    .limit(10)
    .getResult<{
      id: string;
      account: string;
      mode: string;
      provider_checkout_id: string;
      updated_at: string;
    }>();
  const refunds = await db
    .table("payment_refund")
    .as("r")
    .project(
      expr.col("r.id"),
      expr.col("r.account"),
      expr.col("r.mode"),
      expr.col("r.amount"),
      expr.col("r.currency"),
      expr.col("r.updated_at"),
      expr.col("r.provider_refund_id"),
      expr.col("c.provider_charge_id"),
    )
    .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
    .where(
      expr.all(
        expr.eq(expr.col("r.driver"), "paddle"),
        expr.in(expr.col("r.status"), ["pending", "unknown"]),
        expr.not(expr.isNull(expr.col("r.provider_refund_id"))),
        expr.lt(expr.col("r.updated_at"), cutoff),
      ),
    )
    .orderByExpression(expr.col("r.updated_at"))
    .orderByExpression(expr.col("r.id"))
    .limit(10)
    .getResult<{
      id: string;
      account: string;
      mode: string;
      amount: number;
      currency: string;
      updated_at: string;
      provider_refund_id: string;
      provider_charge_id: string;
    }>();
  const subscriptions = await db
    .table("payment_subscription")
    .project(
      expr.col("id"),
      expr.col("account"),
      expr.col("mode"),
      expr.col("checkout_id"),
      expr.col("provider_subscription_id"),
      expr.col("reconcile_cursor"),
      expr.col("reconcile_pass_error"),
    )
    .where(
      expr.all(
        expr.eq(expr.col("driver"), "paddle"),
        expr.any(expr.isNull(expr.col("reconcile_at")), expr.lt(expr.col("reconcile_at"), cutoff)),
      ),
    )
    .orderBy("reconcile_at")
    .orderBy("id")
    .limit(10)
    .getResult<{
      id: string;
      account: string;
      mode: string;
      checkout_id: string;
      provider_subscription_id: string;
      reconcile_cursor: string | null;
      reconcile_pass_error: number;
    }>();
  if (!checkouts.results.length && !refunds.results.length && !subscriptions.results.length) return;
  const { settings } = await source(deps.config);
  const driver = createPaddleDriver(settings, options);
  if ((await driver.getAccount()).id !== settings.accountId) throw new Error("Paddle account mismatch");
  const timestamp = new Date(now).toISOString();
  let failed = false;
  for (const row of checkouts.results) {
    const db = orm(deps.database);
    const claim = await db
      .table("payment_checkout")
      .where("id", row.id)
      .where("status", "open")
      .where("updated_at", row.updated_at)
      .update({ updated_at: timestamp })
      .run();
    if (!claim.rowsWritten) continue;
    try {
      if (row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
      const transaction = await driver.getTransaction(row.provider_checkout_id);
      if (transaction.status !== "completed") continue;
      await reconcileTransactionPayment(deps, settings, row.provider_checkout_id, { ...options, expectedCheckoutId: row.id });
    } catch (error) { if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits"); failed = true; }
  }
  for (const row of refunds.results) {
    const db = orm(deps.database);
    const claim = await db
      .table("payment_refund")
      .where("id", row.id)
      .whereIn("status", ["pending", "unknown"])
      .where("updated_at", row.updated_at)
      .update({ updated_at: timestamp })
      .run();
    if (!claim.rowsWritten) continue;
    try {
      if (row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
      const result = driver.normalizeRefund(await driver.getAdjustment(row.provider_refund_id), { chargeId: row.provider_charge_id, amount: Number(row.amount), currency: row.currency, mode: settings.mode });
      if (result.id !== row.provider_refund_id) throw new Error("Paddle refund identity mismatch");
      await recordRefundObservation(deps, { refundId: row.id, providerRefundId: result.id, status: result.status });
    } catch (error) { if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits"); failed = true; }
  }
  for (const row of subscriptions.results) {
    const db = orm(deps.database);
    const claim = await db
      .table("payment_subscription")
      .where(
        expr.all(
          expr.eq(expr.col("id"), row.id),
          expr.any(expr.isNull(expr.col("reconcile_at")), expr.lt(expr.col("reconcile_at"), cutoff)),
        ),
      )
      .update({ reconcile_at: timestamp })
      .run();
    if (!claim.rowsWritten) continue;
    try {
      if (row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
      await reconcilePaddleSubscription(deps, { settings, subscriptionId: row.provider_subscription_id, expectedCheckoutId: row.checkout_id, ...options });
      const page = await driver.listSubscriptionTransactions(row.provider_subscription_id, row.reconcile_cursor);
      let pageFailed = false;
      for (const value of page.items) {
        try {
          const transaction = obj(value);
          if (transaction.subscription_id !== row.provider_subscription_id || !identifier(transaction.id, "txn")) throw new Error("Invalid Paddle transaction page");
          if (transaction.status === "completed" && transaction.origin === "subscription_recurring") await reconcileTransactionPayment(deps, settings, transaction.id, { ...options, expectedCheckoutId: row.checkout_id, expectedSubscriptionId: row.provider_subscription_id });
        } catch (error) {
          if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
          pageFailed = true;
        }
      }
      const passFailed = pageFailed || Number(row.reconcile_pass_error) !== 0;
      const db = orm(deps.database);
      await db
        .table("payment_subscription")
        .where(
          expr.all(
            expr.eq(expr.col("id"), row.id),
            expr.eq(expr.col("reconcile_at"), timestamp),
            expr.any(
              expr.eq(expr.col("reconcile_cursor"), row.reconcile_cursor),
              expr.all(expr.isNull(expr.col("reconcile_cursor")), expr.isNull(row.reconcile_cursor)),
            ),
          ),
        )
        .update({
          reconcile_cursor: page.next,
          reconcile_error: passFailed ? "One or more Paddle transactions require reconciliation" : null,
          reconcile_pass_error: page.next && passFailed ? 1 : 0,
        })
        .run();
      if (pageFailed) failed = true;
    } catch (error) {
      if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
      const db = orm(deps.database);
      await db
        .table("payment_subscription")
        .where("id", row.id)
        .where("reconcile_at", timestamp)
        .update({ reconcile_error: "Paddle subscription reconciliation failed" })
        .run();
      failed = true;
    }
  }
  if (failed) throw new Error("Paddle reconciliation failed");
}
