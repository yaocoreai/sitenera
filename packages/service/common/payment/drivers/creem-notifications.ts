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
import { parseCreemCheckoutSettings } from "./creem-config.ts";
import { reconcileCreemCheckout } from "./creem-reconcile.ts";
import { reconcileCreemSubscription } from "./creem-subscription.ts";
import { createCreemDriver } from "./creem.ts";
import { verifyCreemWebhook } from "./hmac-webhooks.ts";

type Dependencies = Readonly<{ database: Database; config: Config; queue: Queue }>;
const object = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const entityId = (value: unknown) => typeof value === "string" ? value : object(value).id;
const validId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);

async function source(config: Config) {
  const record = await config.get("payment.driver.creem");
  if (record?.visibility !== "private" || !record.value || typeof record.value !== "object" || Array.isArray(record.value)) throw new Error("Payment driver is not configured");
  const value = record.value as Readonly<Record<string, unknown>>;
  return { settings: parseCreemCheckoutSettings(value), secret: value.webhookSecret as string };
}

export async function receiveCreemWebhook(deps: Dependencies, input: Readonly<{ body: Uint8Array; headers: Headers }>) {
  const { settings, secret } = await source(deps.config);
  const event = await verifyCreemWebhook({ body: input.body, signature: input.headers.get("creem-signature"), secret });
  const item = object(event.object);
  if (!validId(event.id) || typeof event.eventType !== "string" || !/^[a-z][a-z0-9_.]{0,127}$/.test(event.eventType)) throw new PaymentWebhookRejected("Invalid Creem webhook");
  const mode = settings.mode === "live" ? "prod" : "test";
  let payload: Readonly<Record<string, unknown>> = {};
  if (event.eventType === "checkout.completed") {
    if (!validId(item.id) || !validId(item.request_id) || item.mode !== mode) throw new PaymentWebhookRejected("Invalid Creem checkout event");
    payload = { checkoutId: item.id, localId: item.request_id };
  } else if (event.eventType === "refund.created") {
    const transactionId = entityId(item.transaction);
    if (!validId(item.id) || !validId(transactionId) || item.mode !== mode || !Number.isSafeInteger(item.refund_amount) || Number(item.refund_amount) < 1 ||
      typeof item.refund_currency !== "string" || !/^[A-Z]{3}$/.test(item.refund_currency) || typeof item.status !== "string") throw new PaymentWebhookRejected("Invalid Creem refund event");
    payload = { refundId: item.id, transactionId, amount: item.refund_amount, currency: item.refund_currency, status: item.status };
  } else if (event.eventType.startsWith("subscription.")) {
    if (!validId(item.id) || (item.mode !== undefined && item.mode !== mode) || (event.eventType === "subscription.paid" && !validId(item.last_transaction_id))) throw new PaymentWebhookRejected("Invalid Creem subscription event");
    payload = { subscriptionId: item.id, ...(event.eventType === "subscription.paid" ? { transactionId: item.last_transaction_id } : {}) };
  }
  const stored = JSON.stringify(payload);
  const find = () => orm(deps.database)
    .table("payment_webhook")
    .select("id", "event_type", "payload")
    .where("driver", "creem")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .where("provider_event_id", event.id)
    .first<{ id: string; event_type: string; payload: string }>();
  const duplicate = (row: { id: string; event_type: string; payload: string }) => {
    if (row.event_type !== event.eventType || row.payload !== stored) throw new PaymentWebhookRejected("Conflicting Creem webhook");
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
          driver: "creem",
          account: settings.accountId,
          mode: settings.mode,
          provider_event_id: event.id,
          event_type: event.eventType,
          status: "received",
          payload: stored,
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

export async function processCreemWebhook(deps: Dependencies, webhookId: string, options: Readonly<{ fetch?: typeof fetch }> = {}) {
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
    if (row.driver !== "creem" || row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
    const data = object(JSON.parse(row.payload));
    const driver = createCreemDriver(settings, options);
    if ((await driver.getAccount()).id !== row.account) throw new Error("Creem account mismatch");
    if (row.event_type === "checkout.completed") {
      if (!validId(data.checkoutId) || !validId(data.localId)) throw new Error("Invalid Creem checkout event");
      await reconcileCheckoutPayment(deps, { settings, checkoutId: data.checkoutId, localId: data.localId, ...options });
    } else if (row.event_type === "refund.created") {
      if (!validId(data.refundId) || !validId(data.transactionId) || !Number.isSafeInteger(data.amount) || typeof data.currency !== "string") throw new Error("Invalid Creem refund event");
      const db = orm(deps.database);
      const matches = await db
        .table("payment_refund")
        .as("r")
        .project(
          expr.col("r.id"),
          expr.col("r.amount"),
          expr.col("r.currency"),
          expr.col("r.provider_refund_id"),
        )
        .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
        .where(
          expr.all(
            expr.eq(expr.col("r.driver"), "creem"),
            expr.eq(expr.col("r.account"), row.account),
            expr.eq(expr.col("r.mode"), row.mode),
            expr.eq(expr.col("c.provider_charge_id"), data.transactionId),
            expr.in(expr.col("r.status"), ["pending", "unknown", "succeeded", "failed"]),
            expr.any(
              expr.eq(expr.col("r.provider_refund_id"), data.refundId),
              expr.all(
                expr.isNull(expr.col("r.provider_refund_id")),
                expr.eq(expr.col("r.amount"), data.amount),
                expr.eq(expr.col("r.currency"), data.currency),
              ),
            ),
          ),
        )
        .getResult<{
          id: string;
          amount: number;
          currency: string;
          provider_refund_id: string | null;
        }>();
      const linked = matches.results.filter((item) => item.provider_refund_id === data.refundId);
      const refund = linked.length === 1 ? linked[0] : linked.length === 0 && matches.results.length === 1 ? matches.results[0] : undefined;
      if (!refund || Number(refund.amount) !== data.amount || refund.currency !== data.currency) throw new Error("Creem refund is not linked to a local refund");
      const statuses = { pending: "pending", requiresAction: "pending", succeeded: "succeeded", failed: "failed", canceled: "failed" } as const;
      const status = typeof data.status === "string" && Object.hasOwn(statuses, data.status) ? statuses[data.status as keyof typeof statuses] : undefined;
      if (!status) throw new Error("Invalid Creem refund status");
      const transaction = await driver.getTransaction(data.transactionId);
      if (transaction.id !== data.transactionId || transaction.mode !== (settings.mode === "live" ? "prod" : "test") || transaction.currency !== data.currency || transaction.amount_paid !== data.amount ||
        (status === "succeeded" && (transaction.status !== "refunded" || transaction.refunded_amount !== data.amount))) throw new Error("Creem refund transaction mismatch");
      await recordRefundObservation(deps, { refundId: refund.id, providerRefundId: data.refundId, status });
    } else if (row.event_type.startsWith("subscription.")) {
      if (!validId(data.subscriptionId)) throw new Error("Invalid Creem subscription event");
      const subscription = await reconcileCreemSubscription(deps, { account: row.account, mode: settings.mode, providerSubscriptionId: data.subscriptionId, reader: driver });
      if (row.event_type === "subscription.paid") {
        if (!validId(data.transactionId)) throw new Error("Creem transaction is missing");
        const transaction = await driver.getTransaction(data.transactionId);
        if (transaction.id !== data.transactionId || transaction.mode !== (settings.mode === "live" ? "prod" : "test") || entityId(transaction.subscription) !== data.subscriptionId ||
          !["paid", "partialRefund", "refunded", "chargedBack"].includes(String(transaction.status)) || !Number.isSafeInteger(transaction.amount_paid) || Number(transaction.amount_paid) < 1 || typeof transaction.currency !== "string") throw new Error("Creem subscription transaction mismatch");
        await recordChargeObservation(deps, { driver: "creem", account: row.account, mode: settings.mode, checkoutId: subscription.checkoutId, verifiedSubscriptionId: data.subscriptionId,
          providerChargeId: data.transactionId, amount: { amount: Number(transaction.amount_paid), currency: transaction.currency }, status: "succeeded" });
      }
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
        error: "Creem reconciliation failed",
        updated_at: new Date().toISOString(),
      })
      .run();
    throw new Error(isWorkersPlatformLimitError(error) ? "Payment reconciliation exceeded resource limits" : "Creem reconciliation failed");
  }
}

async function reconcileCheckoutPayment(deps: Dependencies, input: Readonly<{ settings: import("../registry.ts").PaymentSourceSettings; checkoutId: string; localId: string; fetch?: typeof fetch }>) {
  const outcome = await reconcileCreemCheckout(deps, input);
  if (outcome.product.billing_type !== "recurring") return;
  const subscriptionId = entityId(outcome.checkout.subscription);
  if (!validId(subscriptionId)) throw new Error("Creem subscription is unavailable");
  const driver = createCreemDriver(input.settings, input.fetch ? { fetch: input.fetch } : {});
  await reconcileCreemSubscription(deps, { account: input.settings.accountId, mode: input.settings.mode, providerSubscriptionId: subscriptionId, reader: driver, localCheckoutId: input.localId });
  if (!outcome.trial) {
    const transaction = outcome.transaction;
    if (entityId(transaction.subscription) !== subscriptionId || !validId(transaction.id)) throw new Error("Creem subscription transaction mismatch");
    await recordChargeObservation(deps, { driver: "creem", account: input.settings.accountId, mode: input.settings.mode, checkoutId: input.localId, verifiedSubscriptionId: subscriptionId,
      providerChargeId: transaction.id, amount: { amount: Number(transaction.amount_paid), currency: String(transaction.currency) }, status: "succeeded" });
  }
}

export async function reconcileCreemPayments(deps: Dependencies, now: number, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid reconciliation time");
  const cutoff = new Date(now - 15 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const checkouts = await db
    .table("payment_checkout")
    .select("id", "account", "mode", "provider_checkout_id", "updated_at")
    .where("driver", "creem")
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
        expr.eq(expr.col("r.driver"), "creem"),
        expr.in(expr.col("r.status"), ["pending", "unknown"]),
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
      provider_refund_id: string | null;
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
      expr.col("reconcile_at"),
      expr.col("reconcile_cursor"),
      expr.col("reconcile_pass_error"),
    )
    .where(
      expr.all(
        expr.eq(expr.col("driver"), "creem"),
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
      reconcile_at: string | null;
      reconcile_cursor: string | null;
      reconcile_pass_error: number;
    }>();
  if (!checkouts.results.length && !refunds.results.length && !subscriptions.results.length) return;
  const { settings } = await source(deps.config);
  const driver = createCreemDriver(settings, options);
  if ((await driver.getAccount()).id !== settings.accountId) throw new Error("Creem account mismatch");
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
      const remote = await driver.getCheckout(row.provider_checkout_id);
      if (remote.status === "pending" || remote.status === "processing") continue;
      await reconcileCheckoutPayment(deps, { settings, checkoutId: row.provider_checkout_id, localId: row.id, ...options });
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
      const remote = await driver.getTransaction(row.provider_charge_id);
      if (remote.id !== row.provider_charge_id || remote.mode !== (settings.mode === "live" ? "prod" : "test") || remote.currency !== row.currency || remote.amount_paid !== Number(row.amount)) throw new Error("Creem refund transaction mismatch");
      if (remote.status === "refunded" && remote.refunded_amount === Number(row.amount)) await recordRefundObservation(deps, { refundId: row.id, providerRefundId: row.provider_refund_id, status: "succeeded" });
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
      const subscription = await reconcileCreemSubscription(deps, { account: row.account, mode: settings.mode, providerSubscriptionId: row.provider_subscription_id, localCheckoutId: row.checkout_id, reader: driver });
      const remote = await driver.getSubscription(row.provider_subscription_id);
      const productId = entityId(remote.product);
      if (!validId(productId)) throw new Error("Creem subscription product is missing");
      const page = row.reconcile_cursor === null ? 1 : Number(row.reconcile_cursor);
      const result = await driver.listProductTransactions(productId, page);
      const pagination = object(result.pagination);
      if (!Array.isArray(result.items) || !Number.isSafeInteger(pagination.total_pages) || !Number.isSafeInteger(pagination.current_page) || pagination.current_page !== page || Number(pagination.total_pages) < 0) throw new Error("Invalid Creem transaction page");
      let pageFailed = false;
      for (const item of result.items) {
        try {
          const transaction = object(item);
          if (entityId(transaction.subscription) !== row.provider_subscription_id) continue;
          if (["pending", "uncollectible", "declined", "canceled", "void"].includes(String(transaction.status))) continue;
          if (!validId(transaction.id) || transaction.mode !== (settings.mode === "live" ? "prod" : "test") || !["paid", "partialRefund", "refunded", "chargedBack"].includes(String(transaction.status)) ||
            !Number.isSafeInteger(transaction.amount_paid) || Number(transaction.amount_paid) < 1 || typeof transaction.currency !== "string") throw new Error("Invalid Creem subscription transaction");
          await recordChargeObservation(deps, { driver: "creem", account: row.account, mode: settings.mode, checkoutId: subscription.checkoutId, verifiedSubscriptionId: row.provider_subscription_id,
            providerChargeId: transaction.id, amount: { amount: Number(transaction.amount_paid), currency: transaction.currency }, status: "succeeded" });
        } catch (error) {
          if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
          pageFailed = true;
        }
      }
      const hasNext = page < Number(pagination.total_pages), passFailed = pageFailed || Number(row.reconcile_pass_error) !== 0;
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
          reconcile_cursor: hasNext ? String(page + 1) : null,
          reconcile_error: passFailed ? "One or more Creem transactions require reconciliation" : null,
          reconcile_pass_error: hasNext && passFailed ? 1 : 0,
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
        .update({ reconcile_error: "Creem subscription reconciliation failed" })
        .run();
      failed = true;
    }
  }
  if (failed) throw new Error("Creem reconciliation failed");
}
