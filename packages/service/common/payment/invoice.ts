import type { Database } from "@platform/capability/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { recordChargeObservation } from "./charge.ts";
import { reconcileStripeSubscription } from "./drivers/stripe-subscription.ts";

type StripeInvoiceReader = Readonly<{
  getInvoice(id: string): Promise<Readonly<Record<string, unknown>>>;
  getInvoicePayment(id: string): Promise<Readonly<Record<string, unknown>>>;
  listInvoicePayments(id: string, startingAfter?: string): Promise<Readonly<Record<string, unknown>>>;
  getSubscription(id: string): Promise<Readonly<Record<string, unknown>>>;
  getPaymentIntent(id: string): Promise<Readonly<Record<string, unknown>>>;
  getCharge(id: string): Promise<Readonly<Record<string, unknown>>>;
  listCharges?(paymentIntent: string, startingAfter?: string): Promise<Readonly<Record<string, unknown>>>;
}>;

export async function reconcileStripeInvoice(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{
  account: string; mode: "test" | "live"; eventType: "invoice.paid" | "invoice.payment_succeeded" | "invoice.payment_failed" | "invoice_payment.paid";
  objectId: string; expectedSubscriptionId?: string; reader: StripeInvoiceReader;
}>): Promise<void> {
  const live = input.mode === "live";
  let invoiceId = input.objectId;
  let triggeringPaymentId: string | undefined;
  if (input.eventType === "invoice_payment.paid") {
    const payment = await input.reader.getInvoicePayment(input.objectId);
    if (payment.id !== input.objectId || payment.livemode !== live || payment.status !== "paid" || typeof payment.invoice !== "string") {
      throw new Error("Stripe invoice payment is not ready for reconciliation");
    }
    invoiceId = payment.invoice;
    triggeringPaymentId = input.objectId;
  }
  const invoice = await input.reader.getInvoice(invoiceId);
  if (invoice.id !== invoiceId || invoice.livemode !== live || !invoice.parent || typeof invoice.parent !== "object" ||
    !("type" in invoice.parent) || invoice.parent.type !== "subscription_details" || !("subscription_details" in invoice.parent) ||
    !invoice.parent.subscription_details || typeof invoice.parent.subscription_details !== "object" ||
    !("subscription" in invoice.parent.subscription_details) || typeof invoice.parent.subscription_details.subscription !== "string") {
    throw new Error("Stripe invoice is not linked to a subscription");
  }
  if (input.expectedSubscriptionId && invoice.parent.subscription_details.subscription !== input.expectedSubscriptionId) throw new Error("Stripe invoice subscription mismatch");
  const subscription = await reconcileStripeSubscription(deps, { account: input.account, mode: input.mode,
    providerSubscriptionId: invoice.parent.subscription_details.subscription, reader: input.reader });
  const providerSubscriptionId = invoice.parent.subscription_details.subscription;
  if (input.eventType === "invoice.payment_failed") {
    await reconcileFailedInvoiceCharge(deps, { invoice, invoiceId, checkoutId: subscription.checkoutId, providerSubscriptionId,
      account: input.account, mode: input.mode, reader: input.reader });
    return;
  }
  if (invoice.status !== "paid" || !["subscription_create", "subscription_cycle"].includes(String(invoice.billing_reason)) ||
    !Number.isSafeInteger(invoice.amount_due) || !Number.isSafeInteger(invoice.amount_paid) || invoice.amount_due !== invoice.amount_paid ||
    invoice.amount_remaining !== 0 || typeof invoice.currency !== "string") throw new Error("Stripe invoice is not ready for reconciliation");
  if (invoice.amount_due === 0) return;
  if (input.reader.listCharges) await reconcileFailedInvoiceCharge(deps, { invoice, invoiceId, checkoutId: subscription.checkoutId, providerSubscriptionId,
    account: input.account, mode: input.mode, reader: input.reader });
  const payments = await listInvoicePayments(input.reader, invoiceId);
  const paid = payments.filter((item) => item.status === "paid");
  if (paid.length !== 1) throw new Error("Stripe invoice payments require reconciliation");
  const payment = paid[0]!;
  if (payment.invoice !== invoiceId || payment.livemode !== live || payment.amount_paid !== invoice.amount_paid ||
    payment.currency !== invoice.currency || (triggeringPaymentId && payment.id !== triggeringPaymentId) ||
    !payment.payment || typeof payment.payment !== "object" || !("type" in payment.payment) || payment.payment.type !== "payment_intent" ||
    !("payment_intent" in payment.payment) || typeof payment.payment.payment_intent !== "string") {
    throw new Error("Stripe invoice payment does not match invoice");
  }
  const intentId = payment.payment.payment_intent;
  const intent = await input.reader.getPaymentIntent(intentId);
  if (intent.id !== intentId || intent.livemode !== live || intent.status !== "succeeded" ||
    intent.amount_received !== payment.amount_paid || intent.currency !== invoice.currency || typeof intent.latest_charge !== "string") {
    throw new Error("Stripe invoice payment intent does not match invoice");
  }
  const charge = await input.reader.getCharge(intent.latest_charge);
  if (charge.id !== intent.latest_charge || charge.livemode !== live || charge.status !== "succeeded" ||
    charge.paid !== true || charge.captured !== true || charge.payment_intent !== intentId ||
    charge.amount !== payment.amount_paid || charge.amount_captured !== charge.amount || charge.currency !== invoice.currency) {
    throw new Error("Stripe invoice charge does not match payment");
  }
  await recordChargeObservation(deps, { driver: "stripe", account: input.account, mode: input.mode,
    checkoutId: subscription.checkoutId, providerChargeId: intent.latest_charge,
    amount: { amount: charge.amount as number, currency: (charge.currency as string).toUpperCase() }, status: "succeeded", verifiedSubscriptionId: providerSubscriptionId });
}

async function reconcileFailedInvoiceCharge(deps: Readonly<{ database: Database; queue: Queue }>, input: Readonly<{
  invoice: Readonly<Record<string, unknown>>; invoiceId: string; checkoutId: string; providerSubscriptionId: string; account: string; mode: "test" | "live"; reader: StripeInvoiceReader;
}>) {
  const { invoice, reader } = input;
  if (typeof invoice.currency !== "string") throw new Error("Invalid Stripe invoice currency");
  const payments = await listInvoicePayments(reader, input.invoiceId);
  for (const raw of payments) {
    if (!raw || typeof raw !== "object") throw new Error("Invalid Stripe invoice payment");
    const payment = raw as Readonly<Record<string, unknown>>;
    if (payment.invoice !== input.invoiceId || payment.livemode !== (input.mode === "live") || payment.currency !== invoice.currency ||
      !payment.payment || typeof payment.payment !== "object" || !("type" in payment.payment)) throw new Error("Stripe invoice payment mismatch");
    if (payment.payment.type !== "payment_intent" || !("payment_intent" in payment.payment) || typeof payment.payment.payment_intent !== "string") continue;
    const intentId = payment.payment.payment_intent;
    const intent = await reader.getPaymentIntent(intentId);
    if (intent.id !== intentId || intent.livemode !== (input.mode === "live") || intent.currency !== invoice.currency) throw new Error("Stripe invoice payment intent mismatch");
    if (intent.latest_charge === null || intent.latest_charge === undefined) continue;
    if (typeof intent.latest_charge !== "string") throw new Error("Invalid Stripe charge identity");
    const charges: Readonly<Record<string, unknown>>[] = [];
    if (reader.listCharges) {
      let cursor: string | undefined;
      for (let pageNumber = 0; ; pageNumber += 1) {
        if (pageNumber >= 100) throw new Error("Stripe charge history requires reconciliation");
        const page = await reader.listCharges(intentId, cursor);
        if (typeof page.has_more !== "boolean" || !Array.isArray(page.data) || (page.has_more && !page.data.length)) throw new Error("Invalid Stripe charge page");
        for (const item of page.data) {
          if (!item || typeof item !== "object" || typeof item.id !== "string" || item.id === cursor) throw new Error("Invalid Stripe charge page");
          charges.push(item as Readonly<Record<string, unknown>>);
        }
        if (!page.has_more) break;
        const next = (page.data[page.data.length - 1] as { id: string }).id;
        if (next === cursor) throw new Error("Invalid Stripe charge cursor");
        cursor = next;
      }
    } else charges.push(await reader.getCharge(intent.latest_charge));
    for (const charge of charges) {
      if (typeof charge.id !== "string" || charge.livemode !== (input.mode === "live") || charge.payment_intent !== intentId ||
        charge.currency !== invoice.currency) throw new Error("Stripe invoice charge mismatch");
      if (charge.status !== "failed") continue;
      if (!Number.isSafeInteger(payment.amount_requested) || Number(payment.amount_requested) <= 0 || charge.amount !== payment.amount_requested) throw new Error("Stripe failed charge amount mismatch");
      await recordChargeObservation(deps, { driver: "stripe", account: input.account, mode: input.mode, checkoutId: input.checkoutId,
        providerChargeId: charge.id, amount: { amount: charge.amount as number, currency: (invoice.currency as string).toUpperCase() }, status: "failed", verifiedSubscriptionId: input.providerSubscriptionId });
    }
  }
}

async function listInvoicePayments(reader: StripeInvoiceReader, invoiceId: string): Promise<Readonly<Record<string, unknown>>[]> {
  const payments: Readonly<Record<string, unknown>>[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
    const page = await reader.listInvoicePayments(invoiceId, cursor);
    if (typeof page.has_more !== "boolean" || !Array.isArray(page.data) || (page.has_more && !page.data.length)) throw new Error("Stripe invoice payments require reconciliation");
    for (const item of page.data) {
      if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.id !== "string" || !item.id || seen.has(item.id)) throw new Error("Stripe invoice payments require reconciliation");
      seen.add(item.id);
      payments.push(item as Readonly<Record<string, unknown>>);
    }
    if (!page.has_more) return payments;
    cursor = payments[payments.length - 1]!.id as string;
  }
  throw new Error("Stripe invoice payments require reconciliation");
}
