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
import { createPayPalClient } from "./paypal-client.ts";
import { parsePayPalCheckoutSettings } from "./paypal-config.ts";
import { reconcilePayPalOrder } from "./paypal-reconcile.ts";
import { reconcilePayPalSubscription } from "./paypal-subscription-reconcile.ts";
import { reconcilePayPalSubscriptionPayment } from "./paypal-subscription-payment.ts";
import { createPayPalDriver } from "./paypal.ts";
import { verifyPayPalWebhook } from "./paypal-webhook.ts";

type Dependencies = Readonly<{ database: Database; config: Config; queue: Queue }>;

async function source(config: Config) {
  const record = await config.get("payment.driver.paypal");
  if (record?.visibility !== "private" || !record.value || typeof record.value !== "object" || Array.isArray(record.value)) throw new Error("Payment driver is not configured");
  const value = record.value as Readonly<Record<string, unknown>>;
  const settings = parsePayPalCheckoutSettings(value);
  return { settings, webhookId: value.webhookId as string };
}

export async function receivePayPalWebhook(deps: Dependencies, input: Readonly<{ body: Uint8Array; headers: Headers; fetch?: typeof fetch }>) {
  const { settings, webhookId } = await source(deps.config);
  const client = createPayPalClient({ clientId: settings.accountId, clientSecret: settings.apiKey, mode: settings.mode, ...(input.fetch ? { fetch: input.fetch } : {}) });
  const event = await verifyPayPalWebhook({ client, body: input.body, headers: input.headers, webhookId });
  if (!/^[A-Za-z0-9-]{1,128}$/.test(event.id) || !/^[A-Z][A-Z0-9_.]{0,127}$/.test(event.event_type)) throw new PaymentWebhookRejected("Invalid PayPal webhook");
  const resource = event.resource && typeof event.resource === "object" && !Array.isArray(event.resource) ? event.resource as Record<string, unknown> : {};
  const supplementary = resource.supplementary_data && typeof resource.supplementary_data === "object" ? resource.supplementary_data as Record<string, unknown> : {};
  const related = supplementary.related_ids && typeof supplementary.related_ids === "object" ? supplementary.related_ids as Record<string, unknown> : {};
  const relevant = ["CHECKOUT.ORDER.APPROVED", "PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.PENDING", "PAYMENT.CAPTURE.DENIED"].includes(event.event_type);
  const orderId = event.event_type === "CHECKOUT.ORDER.APPROVED" ? resource.id : related.order_id;
  if (relevant && (typeof orderId !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(orderId))) throw new PaymentWebhookRejected("Invalid PayPal webhook order");
  const subscriptionEvent = ["BILLING.SUBSCRIPTION.CREATED", "BILLING.SUBSCRIPTION.ACTIVATED", "BILLING.SUBSCRIPTION.UPDATED", "BILLING.SUBSCRIPTION.EXPIRED", "BILLING.SUBSCRIPTION.CANCELLED", "BILLING.SUBSCRIPTION.SUSPENDED"].includes(event.event_type);
  const saleEvent = event.event_type === "PAYMENT.SALE.COMPLETED";
  if (subscriptionEvent && (typeof resource.id !== "string" || !/^I-[A-Za-z0-9-]{1,62}$/.test(resource.id))) throw new PaymentWebhookRejected("Invalid PayPal subscription event");
  if (saleEvent && (typeof resource.id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(resource.id))) throw new PaymentWebhookRejected("Invalid PayPal sale event");
  const payload = JSON.stringify({ orderId: relevant ? orderId : null, ...(subscriptionEvent ? { subscriptionId: resource.id } : {}), ...(saleEvent ? { saleId: resource.id } : {}) });
  const find = () => orm(deps.database)
    .table("payment_webhook")
    .select("id", "event_type", "payload")
    .where("driver", "paypal")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .where("provider_event_id", event.id)
    .first<{ id: string; event_type: string; payload: string }>();
  const duplicate = (row: { id: string; event_type: string; payload: string }) => {
    if (row.event_type !== event.event_type || row.payload !== payload) throw new PaymentWebhookRejected("Conflicting PayPal webhook");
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
          driver: "paypal",
          account: settings.accountId,
          mode: settings.mode,
          provider_event_id: event.id,
          event_type: event.event_type,
          status: "received",
          payload,
          created_at: now,
          updated_at: now,
        })
        .statement(),
      ...job.statements,
    ]);
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique", "payment_webhook")) throw error;
    const row = await find();
    if (!row) throw error;
    return duplicate(row);
  }
  await dispatchPaymentJob(deps.queue, job);
  return { id, duplicate: false };
}

export async function processPayPalWebhook(deps: Dependencies, webhookId: string, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  const db = orm(deps.database);
  const row = await db
    .table("payment_webhook")
    .select("driver", "account", "mode", "status", "payload")
    .where("id", webhookId)
    .first<{ driver: string; account: string; mode: string; status: string; payload: string }>();
  if (!row || row.status === "processed") return;
  try {
    const { settings } = await source(deps.config);
    if (row.driver !== "paypal" || row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
    const payload: unknown = JSON.parse(row.payload);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Invalid PayPal event");
    const orderId = (payload as Record<string, unknown>).orderId;
    if (orderId !== null) {
      if (typeof orderId !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(orderId)) throw new Error("Invalid PayPal event");
      await reconcilePayPalOrder(deps, { settings, orderId, ...options });
    }
    const { subscriptionId, saleId } = payload as Record<string, unknown>;
    if (subscriptionId !== undefined) {
      if (typeof subscriptionId !== "string" || !/^I-[A-Za-z0-9-]{1,62}$/.test(subscriptionId)) throw new Error("Invalid PayPal subscription event");
      await reconcilePayPalSubscription(deps, { account: settings.accountId, mode: settings.mode, providerSubscriptionId: subscriptionId, reader: createPayPalDriver(settings, options) });
    }
    if (saleId !== undefined) {
      if (typeof saleId !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(saleId)) throw new Error("Invalid PayPal sale event");
      await reconcilePayPalSubscriptionPayment(deps, { settings, saleId, ...options });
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
        error: "PayPal reconciliation failed",
        updated_at: new Date().toISOString(),
      })
      .run();
    throw new Error(isWorkersPlatformLimitError(error) ? "Payment reconciliation exceeded resource limits" : "PayPal reconciliation failed");
  }
}

export async function reconcilePayPalPayments(deps: Dependencies, now: number, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid reconciliation time");
  const cutoff = new Date(now - 15 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const checkouts = await db
    .table("payment_checkout")
    .select("id", "account", "mode", "provider_checkout_id", "purchase_snapshot", "updated_at")
    .where("driver", "paypal")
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
      purchase_snapshot: string;
      updated_at: string;
    }>();
  const refunds = await db
    .table("payment_refund")
    .as("r")
    .project(
      expr.col("r.id"),
      expr.col("r.account"),
      expr.col("r.mode"),
      expr.col("r.provider_refund_id"),
      expr.col("r.amount"),
      expr.col("r.currency"),
      expr.col("r.updated_at"),
      expr.col("c.provider_charge_id"),
    )
    .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
    .where(
      expr.all(
        expr.eq(expr.col("r.driver"), "paypal"),
        expr.eq(expr.col("r.status"), "pending"),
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
      provider_refund_id: string;
      provider_charge_id: string;
      amount: number;
      currency: string;
      updated_at: string;
    }>();
  const subscriptions = await db
    .table("payment_subscription")
    .as("s")
    .project(
      expr.col("s.id"),
      expr.col("s.account"),
      expr.col("s.mode"),
      expr.col("s.checkout_id"),
      expr.col("s.provider_subscription_id"),
      expr.col("s.reconcile_cursor"),
      expr.col("s.reconcile_failed_at"),
      expr.col("c.created_at"),
    )
    .join("payment_checkout", "c", expr.eq(expr.col("c.id"), expr.col("s.checkout_id")))
    .where(
      expr.all(
        expr.eq(expr.col("s.driver"), "paypal"),
        expr.any(
          expr.isNull(expr.col("s.reconcile_at")),
          expr.lt(expr.col("s.reconcile_at"), cutoff),
        ),
      ),
    )
    .orderByExpression(expr.col("s.reconcile_at"))
    .orderByExpression(expr.col("s.id"))
    .limit(10)
    .getResult<{
      id: string;
      account: string;
      mode: string;
      checkout_id: string;
      provider_subscription_id: string;
      reconcile_cursor: string | null;
      reconcile_failed_at: string | null;
      created_at: string;
    }>();
  if (!checkouts.results.length && !refunds.results.length && !subscriptions.results.length) return;
  const { settings } = await source(deps.config);
  const driver = createPayPalDriver(settings, options);
  let failed = false;
  for (const row of checkouts.results) {
    const db = orm(deps.database);
    const claim = await db
      .table("payment_checkout")
      .where("id", row.id)
      .where("status", "open")
      .where("updated_at", row.updated_at)
      .update({ updated_at: new Date(now).toISOString() })
      .run();
    if (!claim.rowsWritten) continue;
    try {
      if (row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
      const purchase: unknown = JSON.parse(row.purchase_snapshot);
      if (purchase && typeof purchase === "object" && !Array.isArray(purchase) && (purchase as Record<string, unknown>).kind === "recurring") {
        await reconcilePayPalSubscription(deps, { account: settings.accountId, mode: settings.mode, providerSubscriptionId: row.provider_checkout_id, expectedCheckoutId: row.id, reader: driver });
      } else await reconcilePayPalOrder(deps, { settings, orderId: row.provider_checkout_id, ...options, now });
    } catch (error) {
      if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
      failed = true;
    }
  }
  for (const row of refunds.results) {
    const db = orm(deps.database);
    const claim = await db
      .table("payment_refund")
      .where("id", row.id)
      .where("status", "pending")
      .where("updated_at", row.updated_at)
      .update({ updated_at: new Date(now).toISOString() })
      .run();
    if (!claim.rowsWritten) continue;
    try {
      if (row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
      const result = await driver.getRefund(row.provider_refund_id, row.provider_charge_id);
      const refund = driver.normalizeRefund(result, { chargeId: row.provider_charge_id, amount: Number(row.amount), currency: row.currency, mode: settings.mode });
      if (refund.id !== row.provider_refund_id) throw new Error("PayPal refund identity mismatch");
      await recordRefundObservation(deps, { refundId: row.id, providerRefundId: refund.id, status: refund.status });
    } catch (error) {
      if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
      failed = true;
    }
  }
  for (const row of subscriptions.results) {
    const timestamp = new Date(now).toISOString();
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
      await reconcilePayPalSubscription(deps, { account: row.account, mode: settings.mode, providerSubscriptionId: row.provider_subscription_id, expectedCheckoutId: row.checkout_id, reader: driver });
      const start = Date.parse(row.reconcile_cursor ?? row.created_at), created = Date.parse(row.created_at);
      const previousFailure = row.reconcile_failed_at === null ? null : Date.parse(row.reconcile_failed_at);
      if (!Number.isFinite(start) || !Number.isFinite(created) || start > now || (previousFailure !== null && (!Number.isFinite(previousFailure) || previousFailure > start || previousFailure < created))) throw new Error("Invalid PayPal reconciliation cursor");
      let end = Math.min(now, start + 30 * 24 * 60 * 60 * 1000);
      let transactions: unknown[] | undefined;
      for (let attempt = 0; attempt < 8; attempt++) {
        const page = await driver.listSubscriptionTransactions(row.provider_subscription_id, new Date(start).toISOString(), new Date(end).toISOString());
        const links = page.links === undefined ? [] : page.links;
        if (!Array.isArray(page.transactions) || !Array.isArray(links) || links.some((link) => !link || typeof link !== "object" || Array.isArray(link) || typeof (link as Record<string, unknown>).rel !== "string") ||
          (page.total_items !== undefined && (!Number.isSafeInteger(page.total_items) || Number(page.total_items) < page.transactions.length)) ||
          (page.total_pages !== undefined && (!Number.isSafeInteger(page.total_pages) || Number(page.total_pages) < 0))) throw new Error("Invalid PayPal transaction page");
        const incomplete = links.some((link) => (link as Record<string, unknown>).rel === "next") ||
          (page.total_items !== undefined && Number(page.total_items) > page.transactions.length) || Number(page.total_pages ?? 0) > 1 || page.transactions.length > 100;
        if (!incomplete) { transactions = page.transactions; break; }
        if (end - start <= 1) break;
        end = start + Math.floor((end - start) / 2);
      }
      if (!transactions) throw new Error("Incomplete PayPal transaction page");
      let pageFailed = false;
      for (const item of transactions) {
        try {
          if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid PayPal transaction");
          const transaction = item as Record<string, unknown>;
          if (["COMPLETED", "PARTIALLY_REFUNDED", "REFUNDED"].includes(String(transaction.status))) {
            if (typeof transaction.id !== "string") throw new Error("Invalid PayPal transaction ID");
            await reconcilePayPalSubscriptionPayment(deps, { settings, saleId: transaction.id, expectedSubscriptionId: row.provider_subscription_id, ...options });
          } else if (!["DECLINED", "FAILED"].includes(String(transaction.status))) throw new Error("PayPal transaction is not final");
        } catch (error) {
          if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
          pageFailed = true;
        }
      }
      const earliestFailure = previousFailure ?? (pageFailed ? start : null);
      const completed = end === now;
      const next = completed ? earliestFailure ?? Math.max(created, now - 24 * 60 * 60 * 1000) : end;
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
          reconcile_cursor: new Date(next).toISOString(),
          reconcile_failed_at:
            !completed && earliestFailure !== null ? new Date(earliestFailure).toISOString() : null,
          reconcile_error:
            earliestFailure !== null ? "One or more PayPal transactions require reconciliation" : null,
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
        .update({ reconcile_error: "PayPal reconciliation failed" })
        .run();
      failed = true;
    }
  }
  if (failed) throw new Error("PayPal reconciliation failed");
}
