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
import { recordChargeObservation } from "../charge.ts";
import { verifyKnownWaffoPaymentEvidence, waffoBusinessEventId, WaffoPaymentEvidenceError } from "./waffo-payment-evidence.ts";
import { parseWaffoSourceSettings } from "./waffo-config.ts";
import { verifyWaffoWebhook } from "./waffo-signature.ts";
import { createWaffoDriver } from "./waffo.ts";
import { matchesWaffoMoney } from "./waffo-money.ts";
import { reconcileWaffoRefund, validWaffoRefundId } from "./waffo-refund.ts";
import { reconcileWaffoSubscription } from "./waffo-subscription.ts";
import { reconcileWaffoOneTime } from "./waffo-onetime.ts";

type Dependencies = Readonly<{ database: Database; config: Config; queue: Queue }>;
const object = (value: unknown): Readonly<Record<string, unknown>> => value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
const validId = (value: unknown, prefix: string): value is string => typeof value === "string" && new RegExp(`^${prefix}_[A-Za-z0-9]{22}$`).test(value);

export async function receiveWaffoWebhook(deps: Dependencies, input: Readonly<{ body: Uint8Array; headers: Headers; publicKey?: string }>) {
  const record = await deps.config.get("payment.driver.waffo");
  if (record?.visibility !== "private" || !record.value || typeof record.value !== "object" || Array.isArray(record.value)) throw new Error("Payment driver is not configured");
  const settings = parseWaffoSourceSettings(record.value as Readonly<Record<string, unknown>>);
  const storeId = settings.options?.storeId;
  if (typeof storeId !== "string") throw new Error("Payment driver is not configured");
  const event = verifyWaffoWebhook({ body: input.body, signature: input.headers.get("x-waffo-signature"), mode: settings.mode, storeId, ...(input.publicKey ? { publicKey: input.publicKey } : {}) });
  const data = object(event.data);
  let payload: Readonly<Record<string, unknown>> = {};
  if (event.eventType === "order.completed" || String(event.eventType).startsWith("subscription.") || String(event.eventType).startsWith("refund.")) {
    if (!validId(data.orderId, "ORD") || typeof data.orderMerchantExternalId !== "string" || !/^[A-Za-z0-9_-]{1,36}$/.test(data.orderMerchantExternalId)) throw new PaymentWebhookRejected("Invalid Waffo event");
    if ((event.eventType === "order.completed" || event.eventType === "subscription.payment_succeeded" || String(event.eventType).startsWith("refund.")) && !validId(data.paymentId, "PAY")) throw new PaymentWebhookRejected("Invalid Waffo payment event");
    if ((event.eventType === "order.completed" || event.eventType === "subscription.payment_succeeded") && event.eventId !== data.paymentId) throw new PaymentWebhookRejected("Invalid Waffo payment event");
    if ((event.eventType === "refund.succeeded" || event.eventType === "refund.failed") && !validWaffoRefundId(event.eventId)) throw new PaymentWebhookRejected("Invalid Waffo refund event");
    if (String(event.eventType).startsWith("refund.") && (typeof data.refundTicketMerchantExternalId !== "string" || !/^[A-Za-z0-9_-]{1,36}$/.test(data.refundTicketMerchantExternalId))) throw new PaymentWebhookRejected("Invalid Waffo refund event");
    for (const amount of [data.chargedAmount, data.refundedAmount]) if (amount !== undefined && (typeof amount !== "string" || amount.length > 40 || !/^(0|[1-9]\d*)(?:\.\d+)?$/.test(amount))) throw new PaymentWebhookRejected("Invalid Waffo event amount");
    if ((data.chargedAmount !== undefined || data.refundedAmount !== undefined) && (typeof data.currency !== "string" || !/^[A-Z]{3}$/.test(data.currency))) throw new PaymentWebhookRejected("Invalid Waffo event currency");
    payload = { eventId: event.eventId, orderId: data.orderId, checkoutId: data.orderMerchantExternalId, ...(data.paymentId ? { paymentId: data.paymentId } : {}),
      ...(data.refundTicketMerchantExternalId ? { refundId: data.refundTicketMerchantExternalId } : {}),
      ...(data.chargedAmount !== undefined ? { chargedAmount: data.chargedAmount, currency: data.currency } : {}),
      ...(data.refundedAmount !== undefined ? { refundedAmount: data.refundedAmount, currency: data.currency } : {}) };
  }
  const stored = JSON.stringify(payload);
  const businessEventId = await waffoBusinessEventId(event.eventType as string, event.eventId as string);
  const find = () => orm(deps.database)
    .table("payment_webhook")
    .select("id", "event_type", "payload")
    .where("driver", "waffo")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .where("provider_event_id", businessEventId)
    .first<{ id: string; event_type: string; payload: string }>();
  const duplicate = (row: { id: string; event_type: string; payload: string }) => {
    if (row.event_type !== event.eventType || row.payload !== stored) throw new PaymentWebhookRejected("Conflicting Waffo webhook");
    return { id: row.id, duplicate: true };
  };
  const existing = await find();
  if (existing) return duplicate(existing);
  const id = crypto.randomUUID(), job = await deps.queue.prepare({ job: paymentProcessWebhookJob, payload: { webhookId: id } }), now = new Date().toISOString();
  try {
    const db = orm(deps.database);
    await deps.database.batch([
      db
        .table("payment_webhook")
        .insert({
          id,
          driver: "waffo",
          account: settings.accountId,
          mode: settings.mode,
          provider_event_id: businessEventId,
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

export async function processWaffoWebhook(deps: Dependencies, webhookId: string, options: Readonly<{ fetch?: typeof fetch }> = {}) {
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
  if (!row || row.status === "processed" || row.status === "needs_reconciliation") return;
  try {
    const record = await deps.config.get("payment.driver.waffo");
    if (record?.visibility !== "private" || !record.value || typeof record.value !== "object" || Array.isArray(record.value)) throw new Error("Payment driver is not configured");
    const settings = parseWaffoSourceSettings(record.value as Readonly<Record<string, unknown>>);
    if (row.driver !== "waffo" || row.account !== settings.accountId || row.mode !== settings.mode) throw new Error("Payment source configuration changed");
    const payload = object(JSON.parse(row.payload));
    if ((row.event_type === "order.completed" || row.event_type === "subscription.payment_succeeded") && typeof payload.chargedAmount !== "string") {
      if (!validId(payload.paymentId, "PAY") || typeof payload.checkoutId !== "string" || !/^[A-Za-z0-9_-]{1,36}$/.test(payload.checkoutId)) throw new Error("Invalid Waffo payment event");
      const db = orm(deps.database);
      await db
        .table("payment_webhook")
        .where("id", webhookId)
        .whereIn("status", ["received", "retry"])
        .update({
          status: "needs_reconciliation",
          error: `Waffo did not report the charged amount for payment ${payload.paymentId}, checkout ${payload.checkoutId}`,
          updated_at: new Date().toISOString(),
        })
        .run();
      if (row.event_type === "order.completed") await db
        .table("payment_checkout")
        .where("id", payload.checkoutId)
        .where("driver", "waffo")
        .where("account", row.account)
        .where("mode", row.mode)
        .whereIn("status", ["open", "unknown"])
        .update({ reconcile_error: "Waffo charged amount requires reconciliation" })
        .run();
      return;
    }
    const driver = createWaffoDriver(settings, options);
    if ((await driver.getAccount()).id !== row.account) throw new Error("Waffo account mismatch");
    if (row.event_type === "order.completed") {
      if (!validId(payload.orderId, "ORD") || !validId(payload.paymentId, "PAY") || typeof payload.checkoutId !== "string" || typeof payload.chargedAmount !== "string" || typeof payload.currency !== "string") throw new Error("Waffo payment facts are incomplete");
      await reconcileWaffoOneTime(deps, { settings, checkoutId: payload.checkoutId, orderId: payload.orderId, paymentId: payload.paymentId,
        ...(typeof payload.chargedAmount === "string" ? { eventAmount: payload.chargedAmount } : {}), ...(typeof payload.currency === "string" ? { eventCurrency: payload.currency } : {}), ...options });
    } else if (row.event_type === "refund.succeeded" || row.event_type === "refund.failed") {
      if (typeof payload.refundId !== "string" || !validId(payload.paymentId, "PAY") || !validWaffoRefundId(payload.eventId)) throw new Error("Invalid Waffo refund event");
      await reconcileWaffoRefund(deps, { settings, refundId: payload.refundId, paymentId: payload.paymentId, eventId: payload.eventId, eventType: row.event_type,
        ...(typeof payload.refundedAmount === "string" ? { eventAmount: payload.refundedAmount } : {}), ...(typeof payload.currency === "string" ? { eventCurrency: payload.currency } : {}), ...options });
    } else if (row.event_type.startsWith("subscription.")) {
      if (!validId(payload.orderId, "ORD") || typeof payload.checkoutId !== "string") throw new Error("Invalid Waffo subscription event");
      const subscription = await reconcileWaffoSubscription(deps, { account: row.account, mode: settings.mode, providerSubscriptionId: payload.orderId, expectedCheckoutId: payload.checkoutId, reader: driver });
      if (row.event_type === "subscription.payment_succeeded") {
        if (!validId(payload.paymentId, "PAY") || typeof payload.chargedAmount !== "string" || typeof payload.currency !== "string") throw new Error("Waffo payment facts are incomplete");
        const db = orm(deps.database);
        const checkout = await db
          .table("payment_checkout")
          .select("amount", "currency")
          .where("id", subscription.checkoutId)
          .first<{ amount: number; currency: string }>();
        if (!checkout || checkout.currency !== payload.currency) throw new Error("Waffo payment amount mismatch");
        if (/^0+(?:\.0+)?$/.test(payload.chargedAmount)) {
          const db = orm(deps.database);
          await db
            .table("payment_webhook")
            .where("id", webhookId)
            .where("status", "<>", "processed")
            .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
            .run();
          return;
        }
        if (!matchesWaffoMoney(payload.chargedAmount, { amount: Number(checkout.amount), currency: checkout.currency })) throw new Error("Waffo payment amount mismatch");
        const remote = await driver.getSubscription(payload.orderId), payments = Array.isArray(remote.payments) ? remote.payments : [];
        if (!payments.some((entry) => { const payment = object(entry), snapshot = object(payment.snapshotAmountDetails); return payment.id === payload.paymentId && payment.status === "succeeded" &&
          snapshot.currency === checkout.currency && matchesWaffoMoney(snapshot.total, { amount: Number(checkout.amount), currency: checkout.currency }); })) throw new Error("Waffo subscription payment mismatch");
        await recordChargeObservation(deps, { driver: "waffo", account: row.account, mode: settings.mode, checkoutId: subscription.checkoutId, verifiedSubscriptionId: payload.orderId,
          providerChargeId: payload.paymentId, amount: { amount: Number(checkout.amount), currency: checkout.currency }, status: "succeeded" });
      }
    } else if (row.event_type.startsWith("refund.")) {
      throw new Error("Waffo reconciliation is pending");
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
      .whereIn("status", ["received", "retry"])
      .update({
        status: "retry",
        error: "Waffo reconciliation failed",
        updated_at: new Date().toISOString(),
      })
      .run();
    throw new Error(isWorkersPlatformLimitError(error) ? "Payment reconciliation exceeded resource limits" : "Waffo reconciliation failed");
  }
}

export async function reconcileWaffoPayments(deps: Dependencies, now: number, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  if (!Number.isFinite(now)) throw new TypeError("Invalid reconciliation time");
  const cutoff = new Date(now - 15 * 60_000).toISOString(), timestamp = new Date(now).toISOString();
  const db = orm(deps.database);
  const checkouts = await db
    .table("payment_checkout")
    .select("id", "account", "mode", "purchase_snapshot", "updated_at")
    .where("driver", "waffo")
    .whereIn("status", ["open", "unknown"])
    .where("updated_at", "<", cutoff)
    .orderBy("updated_at")
    .orderBy("id")
    .limit(10)
    .getResult<{
      id: string;
      account: string;
      mode: string;
      purchase_snapshot: string;
      updated_at: string;
    }>();
  const refunds = await db
    .table("payment_refund")
    .select("id", "account", "mode", "updated_at")
    .where("driver", "waffo")
    .whereIn("status", ["pending", "unknown"])
    .where("updated_at", "<", cutoff)
    .orderBy("updated_at")
    .orderBy("id")
    .limit(10)
    .getResult<{ id: string; account: string; mode: string; updated_at: string }>();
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
        expr.eq(expr.col("driver"), "waffo"),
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
  const record = await deps.config.get("payment.driver.waffo");
  if (record?.visibility !== "private" || !record.value || typeof record.value !== "object" || Array.isArray(record.value)) throw new Error("Payment driver is not configured");
  const settings = parseWaffoSourceSettings(record.value as Readonly<Record<string, unknown>>), driver = createWaffoDriver(settings, options);
  if ((await driver.getAccount()).id !== settings.accountId) throw new Error("Waffo account mismatch");
  let failed = false;
  for (const row of checkouts.results) {
    const db = orm(deps.database);
    const claim = await db
      .table("payment_checkout")
      .where("id", row.id)
      .whereIn("status", ["open", "unknown"])
      .where("updated_at", row.updated_at)
      .update({ updated_at: timestamp })
      .run();
    if (!claim.rowsWritten) continue;
    try {
      if (row.account !== settings.accountId || row.mode !== settings.mode || typeof settings.options?.storeId !== "string") throw new Error("Payment source configuration changed");
      const purchase = object(JSON.parse(row.purchase_snapshot));
      if (purchase.kind === "one_time") {
        const result = await driver.query<{ onetimeOrders: unknown }>(`query ($store: String!, $ref: String!) { onetimeOrders(storeId: $store, filter: { orderMerchantExternalId: { eq: $ref } }, limit: 10) { id status orderMerchantExternalId } }`, { store: settings.options.storeId, ref: row.id });
        if (!Array.isArray(result.onetimeOrders) || result.onetimeOrders.length >= 10) throw new Error("Invalid Waffo order page");
        const completed = result.onetimeOrders.map(object).filter((order) => ["completed", "paid"].includes(String(order.status)) && order.orderMerchantExternalId === row.id);
        if (completed.length > 1) throw new Error("Waffo checkout has multiple completed orders");
        if (completed.length === 1) {
          if (!validId(completed[0]?.id, "ORD")) throw new Error("Invalid Waffo order");
          await reconcileWaffoOneTime(deps, { settings, checkoutId: row.id, orderId: completed[0].id, ...options });
        }
      } else if (purchase.kind === "recurring") {
        const result = await driver.query<{ subscriptionOrders: unknown }>(`query ($store: String!, $ref: String!) { subscriptionOrders(storeId: $store, filter: { orderMerchantExternalId: { eq: $ref } }, limit: 10) { id status orderMerchantExternalId } }`, { store: settings.options.storeId, ref: row.id });
        if (!Array.isArray(result.subscriptionOrders) || result.subscriptionOrders.length >= 10) throw new Error("Invalid Waffo order page");
        const active = result.subscriptionOrders.map(object).filter((order) => ["active", "trialing", "canceling", "past_due"].includes(String(order.status)) && order.orderMerchantExternalId === row.id);
        if (active.length > 1) throw new Error("Waffo checkout has multiple subscriptions");
        if (active.length === 1) {
          if (!validId(active[0]?.id, "ORD")) throw new Error("Invalid Waffo subscription");
          await reconcileWaffoSubscription(deps, { account: row.account, mode: settings.mode, providerSubscriptionId: active[0].id, expectedCheckoutId: row.id, reader: driver });
        }
      } else throw new Error("Invalid Waffo purchase");
    } catch (error) {
      if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
      const db = orm(deps.database);
      if (error instanceof WaffoPaymentEvidenceError) await db
        .table("payment_checkout")
        .where("id", row.id)
        .where("driver", "waffo")
        .where("account", row.account)
        .where("mode", row.mode)
        .whereIn("status", ["open", "unknown"])
        .where("updated_at", timestamp)
        .update({ reconcile_error: error.message })
        .run();
      failed = true;
    }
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
      await reconcileWaffoRefund(deps, { settings, refundId: row.id, ...options });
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
      await reconcileWaffoSubscription(deps, { account: row.account, mode: settings.mode, providerSubscriptionId: row.provider_subscription_id, expectedCheckoutId: row.checkout_id, reader: driver });
      const db = orm(deps.database);
      const checkout = await db
        .table("payment_checkout")
        .select("amount", "currency")
        .where("id", row.checkout_id)
        .first<{ amount: number; currency: string }>();
      if (!checkout) throw new Error("Waffo checkout is unavailable");
      const offset = row.reconcile_cursor === null ? 0 : Number(row.reconcile_cursor);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw new Error("Invalid Waffo transaction cursor");
      const result = await driver.query<{ payments: unknown }>(`query ($ref: String!, $offset: Int!) { payments(filter: { orderMerchantExternalId: { eq: $ref } }, limit: 20, offset: $offset, orderBy: [created_at_asc]) { id orderId status amountDetails { amount currency } snapshotAmountDetails { total currency } } }`, { ref: row.checkout_id, offset });
      if (!Array.isArray(result.payments) || result.payments.length > 20) throw new Error("Invalid Waffo payment page");
      let pageFailed = false;
      for (const value of result.payments) {
        try {
          const payment = object(value), actual = object(payment.amountDetails), snapshot = object(payment.snapshotAmountDetails);
          if (!validId(payment.id, "PAY") || payment.orderId !== row.provider_subscription_id) throw new Error("Waffo payment association mismatch");
          if (payment.status !== "succeeded") continue;
          if (typeof actual.amount === "string" && /^0+(?:\.0+)?$/.test(actual.amount)) continue;
          if (actual.currency !== checkout.currency || snapshot.currency !== checkout.currency || !matchesWaffoMoney(actual.amount, { amount: Number(checkout.amount), currency: checkout.currency }) ||
            !matchesWaffoMoney(snapshot.total, { amount: Number(checkout.amount), currency: checkout.currency })) throw new Error("Waffo payment amount mismatch");
          await verifyKnownWaffoPaymentEvidence(deps.database, { account: row.account, mode: settings.mode, eventType: "subscription.payment_succeeded", paymentId: payment.id, checkoutId: row.checkout_id, amount: { amount: Number(checkout.amount), currency: checkout.currency } });
          await recordChargeObservation(deps, { driver: "waffo", account: row.account, mode: settings.mode, checkoutId: row.checkout_id, verifiedSubscriptionId: row.provider_subscription_id,
            providerChargeId: payment.id, amount: { amount: Number(checkout.amount), currency: checkout.currency }, status: "succeeded" });
        } catch (error) {
          if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
          pageFailed = true;
        }
      }
      const passFailed = pageFailed || Number(row.reconcile_pass_error) !== 0;
      const hasNext = result.payments.length === 20;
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
          reconcile_cursor: hasNext ? String(offset + 20) : null,
          reconcile_error: passFailed ? "One or more Waffo payments require reconciliation" : null,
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
        .update({ reconcile_error: "Waffo subscription reconciliation failed" })
        .run();
      failed = true;
    }
  }
  if (failed) throw new Error("Waffo reconciliation failed");
}
