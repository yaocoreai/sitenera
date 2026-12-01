import { orm } from "@platform/database/builder.ts";
import { expr, increment } from "@platform/database/expression.ts";
import { isStripeApiKey } from "./drivers/stripe-config.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import { isDatabaseConstraintError } from "../database/error.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import { recordChargeObservation } from "./charge.ts";
import { recordRefundObservation } from "./refund.ts";
import { reconcileStripeSubscription } from "./drivers/stripe-subscription.ts";
import { reconcileStripeInvoice } from "./invoice.ts";
import { reconcileStripeCheckout } from "./checkout.ts";
import { reconcileStripeCheckoutCharge } from "./checkout-charge.ts";
import { paymentProcessWebhookJob } from "./events.ts";
import { StripeWebhookRejected, verifyStripeWebhook } from "./drivers/stripe-webhook.ts";
import { createStripeDriver, normalizeStripeRefund } from "./drivers/stripe.ts";
import { assertStripeCheckoutReturnUrls } from "./return-url.ts";
import { dispatchPaymentJob } from "./dispatch.ts";
import { SubscriptionChangedError } from "./subscription.ts";

type PaymentDeps = Readonly<{ database: Database; config: Config; queue: Queue }>;
type StripeReader = Readonly<{
  getAccount(): Promise<Readonly<Record<string, unknown>>>;
  getCheckout(id: string): Promise<Readonly<Record<string, unknown>>>;
  listCheckoutSessionsForPaymentIntent?(id: string): Promise<Readonly<Record<string, unknown>>>;
  getCharge(id: string): Promise<Readonly<Record<string, unknown>>>;
  getPaymentIntent(id: string): Promise<Readonly<Record<string, unknown>>>;
  getRefund(id: string): Promise<Readonly<Record<string, unknown>>>;
  getSubscription(id: string): Promise<Readonly<Record<string, unknown>>>;
  getInvoice(id: string): Promise<Readonly<Record<string, unknown>>>;
  getInvoicePayment(id: string): Promise<Readonly<Record<string, unknown>>>;
  listInvoicePayments(id: string, startingAfter?: string): Promise<Readonly<Record<string, unknown>>>;
}>;
type WebhookRow = Readonly<{
  id: string; driver: string; account: string; mode: string; event_type: string; status: string; payload: string;
}>;

// Only persist fixed, locally defined diagnostics; provider errors can contain credentials or personal data.
const webhookDiagnostics = new Map<string, string>([
  ["Payment refund has conflicting terminal status", "Refund terminal status conflicts with provider"],
  ["Payment charge has conflicting terminal status", "Charge terminal status conflicts with provider"],
  ["Invalid provider refund response", "Provider refund response is invalid or mismatched"],
  ["Stripe refund is not linked to a local refund", "Provider refund is not linked to a local refund"],
  ["Stripe refund does not match local payment", "Provider refund does not match a local payment"],
  ["Stripe API account mismatch", "Provider account does not match configured account"],
  ["Payment source configuration changed", "Payment account or environment configuration changed"],
  ["Stripe checkout amount or currency mismatch", "Checkout amount or currency does not match provider"],
  ["Stripe checkout return URL mismatch", "Checkout return URL does not match local request"],
  ["Stripe checkout identity mismatch", "Provider checkout conflicts with local checkout"],
  ["Stripe charge checkout association mismatch", "Charge does not match its provider checkout"],
  ["Stripe charge checkout is not available", "Charge checkout association is not available"],
  ["Stripe subscription checkout is not available", "Subscription checkout association is not available"],
  ["Stripe subscription checkout association mismatch", "Subscription does not match its provider checkout"],
  ["Payment charge does not match checkout", "Charge does not match local checkout"],
  ["Stripe payment intent does not match charge", "Payment intent does not match charge"],
  ["Stripe charge is not ready for reconciliation", "Charge is not ready for reconciliation"],
  ["Stripe invoice payments require reconciliation", "Invoice payments require reconciliation"],
  ["Invalid Stripe invoice response", "Provider invoice response is invalid or mismatched"],
  ["Stripe checkout payment is not ready for reconciliation", "Checkout payment is not ready for reconciliation"],
]);

function webhookDiagnostic(error: unknown): string {
  if (error instanceof SubscriptionChangedError) return "Subscription changed during reconciliation";
  return error instanceof Error ? webhookDiagnostics.get(error.message) ?? "Payment webhook processing failed" : "Payment webhook processing failed";
}

export async function receiveStripeWebhook(deps: PaymentDeps, input: Readonly<{ body: Uint8Array; signature: string | null; now?: number }>) {
  const settings = await stripeSettings(deps.config);
  const event = await verifyStripeWebhook({ body: input.body, signature: input.signature, secret: settings.webhookSecret, ...(input.now === undefined ? {} : { now: input.now }) });
  if (!/^evt_[a-zA-Z0-9]+$/.test(event.id) || !/^[a-z][a-z0-9_.]{0,254}$/.test(event.type) ||
    event.live !== (settings.mode === "live") || (event.account !== undefined && event.account !== settings.accountId)) {
    throw new StripeWebhookRejected("Stripe webhook account or mode mismatch");
  }
  const find = () => orm(deps.database)
    .table("payment_webhook")
    .select("id")
    .where("driver", "stripe")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .where("provider_event_id", event.id)
    .first<{ id: string }>();
  const existing = await find();
  if (existing) return { id: existing.id, duplicate: true };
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
          driver: "stripe",
          account: settings.accountId,
          mode: settings.mode,
          provider_event_id: event.id,
          event_type: event.type,
          status: "received",
          payload: new TextDecoder("utf-8", { fatal: true }).decode(input.body),
          created_at: now,
          updated_at: now,
        })
        .statement(),
      ...job.statements,
    ]);
  } catch (error) {
    if (!isDatabaseConstraintError(error, "unique", "payment_webhook")) throw error;
    const duplicate = await find();
    if (!duplicate) throw error;
    return { id: duplicate.id, duplicate: true };
  }
  await dispatchPaymentJob(deps.queue, job);
  return { id, duplicate: false };
}

export async function processStripeWebhook(deps: PaymentDeps & Readonly<{
  createReader?: (apiKey: string) => StripeReader;
}>, webhookId: string): Promise<void> {
  const db = deps.database;
  const queries = orm(db);
  const row = await queries
    .table("payment_webhook")
    .select("id", "driver", "account", "mode", "event_type", "status", "payload")
    .where("id", webhookId)
    .first<WebhookRow>();
  if (!row || row.status === "processed") return;
  try {
    if (row.driver !== "stripe" || (row.mode !== "test" && row.mode !== "live")) throw new Error("Invalid stored payment source");
    const settings = await stripeSettings(deps.config);
    if (settings.accountId !== row.account || settings.mode !== row.mode) throw new Error("Payment source configuration changed");
    const stored: unknown = JSON.parse(row.payload);
    if (!stored || typeof stored !== "object" || !("data" in stored) || !stored.data || typeof stored.data !== "object" ||
      !("object" in stored.data) || !stored.data.object || typeof stored.data.object !== "object" ||
      !("id" in stored.data.object) || typeof stored.data.object.id !== "string") throw new Error("Invalid stored Stripe event");
    const refundEvent = ["refund.created", "refund.updated", "refund.failed"].includes(row.event_type);
    const subscriptionEvent = ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed"].includes(row.event_type);
    const invoiceEvent = ["invoice.paid", "invoice.payment_succeeded", "invoice.payment_failed", "invoice_payment.paid"].includes(row.event_type);
    const checkoutEvent = ["checkout.session.completed", "checkout.session.expired", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"].includes(row.event_type);
    if (row.event_type !== "charge.succeeded" && row.event_type !== "charge.failed" && !refundEvent && !subscriptionEvent && !invoiceEvent && !checkoutEvent) {
      const queries = orm(db);
      await queries
        .table("payment_webhook")
        .where("id", row.id)
        .whereIn("status", ["received", "retry"])
        .update({ status: "needs_reconciliation", updated_at: new Date().toISOString() })
        .run();
      return;
    }
    const reader = deps.createReader?.(settings.apiKey) ?? createStripeDriver({ apiKey: settings.apiKey });
    const account = await reader.getAccount();
    if (account.id !== row.account) throw new Error("Stripe API account mismatch");
    if (checkoutEvent) {
      const session = await reconcileStripeCheckout(deps, { account: row.account, mode: row.mode, providerCheckoutId: stored.data.object.id, reader });
      if (session.mode === "payment" && (row.event_type === "checkout.session.async_payment_succeeded" || row.event_type === "checkout.session.async_payment_failed")) {
        const chargeStatus = await reconcileStripeCheckoutCharge(deps, { account: row.account, mode: row.mode, session, reader });
        if (!chargeStatus || (row.event_type === "checkout.session.async_payment_succeeded" && chargeStatus !== "succeeded")) {
          throw new Error("Stripe checkout payment is not ready for reconciliation");
        }
      } else if (session.mode === "subscription" && typeof session.invoice === "string" && typeof session.subscription === "string" &&
        (row.event_type === "checkout.session.async_payment_succeeded" || row.event_type === "checkout.session.async_payment_failed")) {
        const invoice = await reader.getInvoice(session.invoice);
        if (row.event_type === "checkout.session.async_payment_succeeded" && invoice.status !== "paid") throw new Error("Stripe checkout payment is not ready for reconciliation");
        await reconcileStripeInvoice(deps, { account: row.account, mode: row.mode, objectId: session.invoice,
          eventType: invoice.status === "paid" ? "invoice.paid" : "invoice.payment_failed", expectedSubscriptionId: session.subscription, reader });
      }
      const queries = orm(db);
      await queries
        .table("payment_webhook")
        .where("id", row.id)
        .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
        .run();
      return;
    }
    if (invoiceEvent) {
      await reconcileStripeInvoice(deps, { account: row.account, mode: row.mode,
        eventType: row.event_type as "invoice.paid" | "invoice.payment_succeeded" | "invoice.payment_failed" | "invoice_payment.paid",
        objectId: stored.data.object.id, reader });
      const queries = orm(db);
      await queries
        .table("payment_webhook")
        .where("id", row.id)
        .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
        .run();
      return;
    }
    if (subscriptionEvent) {
      await reconcileStripeSubscription(deps, { account: row.account, mode: row.mode, providerSubscriptionId: stored.data.object.id, reader });
      const queries = orm(db);
      await queries
        .table("payment_webhook")
        .where("id", row.id)
        .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
        .run();
      return;
    }
    if (refundEvent) {
      const providerRefundId = stored.data.object.id;
      const refund = await reader.getRefund(providerRefundId);
      if (refund.id !== providerRefundId) throw new Error("Invalid provider refund response");
      if (!refund.metadata || typeof refund.metadata !== "object" || !("refund_id" in refund.metadata) || typeof refund.metadata.refund_id !== "string") {
        throw new Error("Stripe refund is not linked to a local refund");
      }
      const queries = orm(db);
      const local = await queries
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
            expr.eq(expr.col("r.id"), refund.metadata.refund_id),
            expr.eq(expr.col("r.driver"), "stripe"),
            expr.eq(expr.col("r.account"), row.account),
            expr.eq(expr.col("r.mode"), row.mode),
          ),
        )
        .first<{ id: string; amount: number; currency: string; provider_charge_id: string }>();
      if (!local) throw new Error("Stripe refund does not match local payment");
      const observed = normalizeStripeRefund(refund, { chargeId: local.provider_charge_id, amount: Number(local.amount), currency: local.currency, mode: row.mode });
      await recordRefundObservation(deps, { refundId: local.id, providerRefundId: observed.id, status: observed.status });
      await queries
        .table("payment_webhook")
        .where("id", row.id)
        .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
        .run();
      return;
    }
    const chargeId = stored.data.object.id;
    const charge = await reader.getCharge(chargeId);
    if (charge.id !== chargeId || charge.livemode !== (row.mode === "live") ||
      (charge.status !== "succeeded" && charge.status !== "failed") ||
      (charge.status === "succeeded" && (charge.paid !== true || charge.captured !== true || charge.amount_captured !== charge.amount)) ||
      typeof charge.payment_intent !== "string" || typeof charge.currency !== "string" ||
      typeof charge.amount !== "number") throw new Error("Stripe charge is not ready for reconciliation");
    const intent = await reader.getPaymentIntent(charge.payment_intent);
    if (intent.id !== charge.payment_intent || intent.livemode !== (row.mode === "live")) throw new Error("Stripe payment intent mismatch");
    if (!intent.metadata || typeof intent.metadata !== "object" || !("checkout_id" in intent.metadata) || typeof intent.metadata.checkout_id !== "string") {
      const queries = orm(db);
      const recorded = await queries
        .table("payment_charge")
        .select("id")
        .where("driver", "stripe")
        .where("account", row.account)
        .where("mode", row.mode)
        .where("provider_charge_id", chargeId)
        .where("amount", charge.amount)
        .where("currency", charge.currency.toUpperCase())
        .where("status", charge.status)
        .first<{ id: string }>();
      if (recorded) {
        const queries = orm(db);
        await queries
          .table("payment_webhook")
          .where("id", row.id)
          .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
          .run();
        return;
      }
      throw new Error("Stripe charge is not linked to a checkout");
    }
    if (intent.amount !== charge.amount || intent.currency !== charge.currency ||
      (charge.status === "succeeded" && (intent.status !== "succeeded" || intent.amount_received !== charge.amount || intent.latest_charge !== chargeId))) {
      throw new Error("Stripe payment intent does not match charge");
    }
    await verifyChargeCheckout(db, reader, { checkoutId: intent.metadata.checkout_id, intentId: charge.payment_intent,
      account: row.account, mode: row.mode, amount: charge.amount, currency: charge.currency });
    await recordChargeObservation(deps, {
      driver: "stripe", account: row.account, mode: row.mode, checkoutId: intent.metadata.checkout_id,
      providerChargeId: chargeId, amount: { amount: charge.amount, currency: charge.currency.toUpperCase() }, status: charge.status,
      ...(charge.status === "succeeded" ? { completeCheckout: true } : {}),
    });
    const queries = orm(db);
    await queries
      .table("payment_webhook")
      .where("id", row.id)
      .update({ status: "processed", error: null, updated_at: new Date().toISOString() })
      .run();
  } catch (error) {
    const diagnostic = webhookDiagnostic(error);
    const queries = orm(db);
    await queries
      .table("payment_webhook")
      .where("id", row.id)
      .whereIn("status", ["received", "retry"])
      .update({ status: "retry", error: diagnostic, updated_at: new Date().toISOString() })
      .run();
    // Queue persistence also records thrown messages, so never rethrow provider details.
    throw new Error(isWorkersPlatformLimitError(error) ? "Payment reconciliation exceeded resource limits" : diagnostic);
  }
}

async function verifyChargeCheckout(db: Database, reader: StripeReader, input: Readonly<{
  checkoutId: string; intentId: string; account: string; mode: "test" | "live"; amount: number; currency: string;
}>): Promise<void> {
  const queries = orm(db);
  const local = await queries
    .table("payment_checkout")
    .select(
      "id",
      "provider_checkout_id",
      "purchase_snapshot",
      "amount",
      "currency",
      "return_url",
      "cancel_url",
    )
    .where("id", input.checkoutId)
    .where("driver", "stripe")
    .where("account", input.account)
    .where("mode", input.mode)
    .first<{
      id: string;
      provider_checkout_id: string | null;
      purchase_snapshot: string;
      amount: number;
      currency: string;
      return_url: string | null;
      cancel_url: string | null;
    }>();
  if (!local || Number(local.amount) !== input.amount || local.currency.toLowerCase() !== input.currency ||
    (JSON.parse(local.purchase_snapshot) as { kind?: unknown }).kind !== "one_time") throw new Error("Stripe charge checkout association mismatch");
  let session: Readonly<Record<string, unknown>>;
  if (local.provider_checkout_id) session = await reader.getCheckout(local.provider_checkout_id);
  else {
    if (!reader.listCheckoutSessionsForPaymentIntent) throw new Error("Stripe charge checkout is not available");
    const page = await reader.listCheckoutSessionsForPaymentIntent(input.intentId);
    if (page.has_more !== false || !Array.isArray(page.data) || page.data.length !== 1 ||
      !page.data[0] || typeof page.data[0] !== "object" || Array.isArray(page.data[0])) throw new Error("Stripe charge checkout is not available");
    session = page.data[0] as Readonly<Record<string, unknown>>;
  }
  if (typeof session.id !== "string" || !session.id || (local.provider_checkout_id && session.id !== local.provider_checkout_id) ||
    session.livemode !== (input.mode === "live") || session.mode !== "payment" || session.payment_intent !== input.intentId ||
    session.currency !== input.currency || session.amount_total !== input.amount || session.client_reference_id !== input.checkoutId ||
    !session.metadata || typeof session.metadata !== "object" || !("checkout_id" in session.metadata) || session.metadata.checkout_id !== input.checkoutId) {
    throw new Error("Stripe charge checkout association mismatch");
  }
  assertStripeCheckoutReturnUrls(session, local);
  await queries
    .table("payment_checkout")
    .where("id", local.id)
    .whereNull("provider_checkout_id")
    .update({
      provider_checkout_id: session.id,
      version: increment("version", 1),
      updated_at: new Date().toISOString(),
    })
    .run();
  const linked = await queries
    .table("payment_checkout")
    .select("provider_checkout_id")
    .where("id", local.id)
    .first<{ provider_checkout_id: string | null }>();
  if (linked?.provider_checkout_id !== session.id) throw new Error("Stripe checkout identity mismatch");
}

async function stripeSettings(config: Config): Promise<Readonly<{ accountId: string; mode: "test" | "live"; apiKey: string; webhookSecret: string }>> {
  const record = await config.get("payment.driver.stripe");
  const value = record?.value;
  if (record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Stripe is not configured");
  const settings = value as Readonly<Record<string, unknown>>;
  if (typeof settings.accountId !== "string" || !/^acct_[a-zA-Z0-9]+$/.test(settings.accountId) ||
    (settings.mode !== "test" && settings.mode !== "live") || !isStripeApiKey(settings.apiKey, settings.mode) ||
    typeof settings.webhookSecret !== "string" || !settings.webhookSecret.startsWith("whsec_")) throw new Error("Stripe is not configured");
  return { accountId: settings.accountId, mode: settings.mode, apiKey: settings.apiKey, webhookSecret: settings.webhookSecret };
}
