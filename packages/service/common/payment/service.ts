import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { readPaymentCurrency } from "./currency.ts";
export { preparePaymentCurrency, preparePaymentCurrencyRemoval, readPaymentCurrency } from "./currency.ts";
import { describePaymentDrivers, updatePaymentDriverSettings } from "./driver-settings.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { BaseAppContext } from "../app/context.ts";
import type { Config } from "../config/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import { createCheckoutService } from "./checkout.ts";
import { PaymentUnsupportedError } from "./driver-capabilities.ts";
import type { Charge, Payment, PaymentCapabilities } from "./contracts.ts";
import type { CheckoutSettings, PaymentSourceSettings } from "./registry.ts";
import type { definePaymentRegistry } from "./registry.ts";
import { createRefundService, validateRefundInput, type RefundDriver } from "./refund.ts";
import { createSubscriptionService, validateCancellationInput, type SubscriptionDriver } from "./subscription.ts";
import { paymentChargeFailed, paymentChargeSucceeded, paymentRefundUpdated, paymentSubscriptionUpdated } from "./events.ts";
import { paymentSubjectIdentity } from "./subject-identity.ts";
export { assertCheckoutLines, type CheckoutLine } from "./contracts.ts";

export function getPaymentChargeSucceededEvent() {
  return paymentChargeSucceeded;
}
export function getPaymentChargeFailedEvent() {
  return paymentChargeFailed;
}
export function getPaymentRefundUpdatedEvent() {
  return paymentRefundUpdated;
}
export function getPaymentSubscriptionUpdatedEvent() {
  return paymentSubscriptionUpdated;
}

export function createPaymentService(input: Readonly<{
  database: Database;
  app: BaseAppContext;
  config: Config;
  queue: Queue;
  registry: ReturnType<typeof definePaymentRegistry>;
  allowedOrigins: readonly string[];
}>): Payment {
  const resolveDriver = async (driver: { key: string; settings: PaymentSourceSettings }) => {
    const definition = input.registry.drivers.find((item) => item.key === driver.key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    const factory = await definition.load();
    if (typeof factory !== "function") throw new TypeError("Invalid payment driver factory");
    const instance = factory(driver.settings);
    if (!instance || typeof instance.getAccount !== "function" || typeof instance.createCheckout !== "function" || typeof instance.normalizeCheckout !== "function") {
      throw new TypeError("Payment driver checkout implementation is missing");
    }
    return instance;
  };
  const retryWindowMs = (key: string) => {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.idempotencyWindowMs;
  };
  const checkout = createCheckoutService({ ...input, resolveDriver, retryWindowMs, createCheckoutId(key) {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.createCheckoutId?.() ?? crypto.randomUUID();
  }, validateProviderCheckout(key, request) {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    definition.validateCheckoutInput?.(request);
  }, checkoutReplaySafety(key) {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.checkoutReplaySafety ?? "manual";
  }, parseCheckoutSettings(key, value) {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.parseCheckoutSettings(value);
  } });
  const parseSourceSettings = (key: string, value: Readonly<Record<string, unknown>>) => {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.parseSourceSettings(value);
  };
  const refund = createRefundService({ ...input, async resolveDriver(driverInput) {
    const driver = await resolveDriver(driverInput);
    if (typeof driver.createRefund !== "function" || typeof driver.normalizeRefund !== "function") throw new TypeError("Payment driver refund implementation is missing");
    return driver as RefundDriver;
  }, parseSourceSettings, retryWindowMs, singleRefundPerCharge(key) {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.singleRefundPerCharge === true;
  }, refundReplaySafety(key) {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.refundReplaySafety ?? "manual";
  } });
  const subscription = createSubscriptionService({ ...input, async resolveDriver(driverInput) {
    const driver = await resolveDriver(driverInput);
    if (typeof driver.getSubscription !== "function" || typeof driver.cancelSubscription !== "function") throw new TypeError("Payment driver subscription implementation is missing");
    return driver as SubscriptionDriver;
  }, parseSourceSettings, retryWindowMs, cancellationReplaySafety(key) {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.cancellationReplaySafety ?? "manual";
  }, async reconcileSubscription(request) {
    const definition = input.registry.drivers.find((item) => item.key === request.driver);
    if (!definition?.reconcileSubscription) throw new PaymentUnsupportedError("subscription reconciliation");
    return definition.reconcileSubscription(input, request);
  } });
  const capabilities = (key: string) => {
    const definition = input.registry.drivers.find((item) => item.key === key);
    if (!definition) throw new PaymentUnsupportedError("driver");
    return definition.capabilities;
  };
  const checkoutCurrency = async (idempotencyKey: string) => {
    const db = orm(input.database);
    const existing = await db
      .table("payment_operation")
      .as("o")
      .project(expr.col("c.currency"))
      .join("payment_checkout", "c", expr.eq(expr.col("c.id"), expr.col("o.object_id")))
      .where(
        expr.all(
          expr.eq(expr.col("o.kind"), "checkout"),
          expr.eq(expr.col("o.idempotency_key"), idempotencyKey),
        ),
      )
      .first<{ currency: string }>();
    return existing?.currency ?? readPaymentCurrency(input.config);
  };
  const createCheckout: Payment["createCheckout"] = async (request) => {
    request = structuredClone(request);
    request = { ...request, purchase: { ...request.purchase, amount: { ...request.purchase.amount, currency: await checkoutCurrency(request.idempotencyKey) } } };
    const caps = capabilities(request.driver);
    const purchase = request.purchase;
    const unsupported = purchase.kind === "one_time" && (!caps.oneTime || !caps.adHocAmount) ? "ad hoc payment" :
      purchase.kind === "recurring" && (!caps.recurring || !caps.adHocAmount) ? "ad hoc subscription" :
      purchase.kind === "recurring" && purchase.trialDays && !caps.trial ? "trial" : undefined;
    if (unsupported) {
      const record = await input.config.get(`payment.driver.${request.driver}`);
      const value = record?.value;
      let settings: CheckoutSettings | undefined;
      if (record?.visibility === "private" && value && typeof value === "object" && !Array.isArray(value)) {
        try { settings = input.registry.drivers.find((item) => item.key === request.driver)?.parseCheckoutSettings(value as Readonly<Record<string, unknown>>); }
        catch {   }
      }
      const db = orm(input.database);
      const existing = settings
        ? await db
          .table("payment_operation")
          .select("id")
          .where("kind", "checkout")
          .where("idempotency_key", request.idempotencyKey)
          .first<{ id: string }>() : null;
      if (!existing) throw new PaymentUnsupportedError(unsupported);
    }
    return checkout.createCheckout(request);
  };
  const validateNewCheckout: Payment["validateNewCheckout"] = async (request) => {
    request = structuredClone(request);
    request = { ...request, purchase: { ...request.purchase, amount: { ...request.purchase.amount, currency: await readPaymentCurrency(input.config) } } };
    const caps = capabilities(request.driver);
    const purchase = request.purchase;
    const unsupported = purchase.kind === "one_time" && (!caps.oneTime || !caps.adHocAmount) ? "ad hoc payment" :
      purchase.kind === "recurring" && (!caps.recurring || !caps.adHocAmount) ? "ad hoc subscription" :
      purchase.kind === "recurring" && purchase.trialDays && !caps.trial ? "trial" : undefined;
    if (unsupported) throw new PaymentUnsupportedError(unsupported);
    await checkout.validateNewCheckout(request);
  };
  const createRefund: Payment["createRefund"] = async (request) => {
    request = structuredClone(request);
    validateRefundInput(request);
    const db = orm(input.database);
    const row = await db
      .table("payment_charge")
      .select("driver", "account", "mode", "amount", "refunded_amount", "refund_reserved")
      .where("id", request.chargeId)
      .first<{
        driver: string;
        account: string;
        mode: string;
        amount: number;
        refunded_amount: number;
        refund_reserved: number;
      }>();
    if (row) {
      const caps = capabilities(row.driver);
      const unsupported = caps.refund === "none" ? "refund" :
        caps.refund === "full" && request.amount && request.amount.amount !== Number(row.amount) - Number(row.refunded_amount) - Number(row.refund_reserved) ? "partial refund" : undefined;
      if (unsupported) {
        const db = orm(input.database);
        const existing = await db
          .table("payment_operation")
          .select("id")
          .where("kind", "refund")
          .where("idempotency_key", request.idempotencyKey)
          .first<{ id: string }>();
        if (!existing) throw new PaymentUnsupportedError(unsupported);
      }
    }
    return refund.createRefund(request);
  };
  const cancelSubscription: Payment["cancelSubscription"] = async (request) => {
    request = structuredClone(request);
    validateCancellationInput(request);
    const db = orm(input.database);
    const row = await db
      .table("payment_subscription")
      .select("driver", "account", "mode")
      .where("id", request.subscriptionId)
      .first<{ driver: string; account: string; mode: string }>();
    if (row && !capabilities(row.driver).cancellation.includes(request.when)) {
      const db = orm(input.database);
      const existing = await db
        .table("payment_operation")
        .select("id")
        .where("kind", "cancel")
        .where("idempotency_key", request.idempotencyKey)
        .first<{ id: string }>();
      if (!existing) throw new PaymentUnsupportedError("subscription cancellation");
    }
    return subscription.cancelSubscription(request);
  };
  return Object.freeze({
    async describeDrivers() { return describePaymentDrivers(input.config, input.registry.drivers); },
    async updateDriverSettings(request: Parameters<Payment["updateDriverSettings"]>[0]) {
      await updatePaymentDriverSettings({ config: input.config, database: input.database, definitions: input.registry.drivers }, request);
    },
    async receiveWebhook(request: Parameters<Payment["receiveWebhook"]>[0]) {
      const definition = input.registry.drivers.find((item) => item.key === request.driver);
      if (!definition?.webhook) throw new PaymentUnsupportedError("webhook driver");
      await definition.webhook.receive(input, request);
    },
    async reconcileDrivers(now: number) {
      if (!Number.isFinite(now)) throw new TypeError("Invalid payment reconciliation time");
      const results = await Promise.allSettled(input.registry.drivers.filter((driver) => driver.reconcile).map((driver) => driver.reconcile!(input, now)));
      if (results.some((result) => result.status === "rejected" && isWorkersPlatformLimitError(result.reason))) throw new Error("Payment reconciliation exceeded resource limits");
      if (results.some((result) => result.status === "rejected")) throw new Error("Payment driver reconciliation failed");
    },
    async processWebhook(webhookId: string) {
      const db = orm(input.database);
      const row = await db
        .table("payment_webhook")
        .select("driver")
        .where("id", webhookId)
        .first<{ driver: string }>();
      if (!row) return;
      const definition = input.registry.drivers.find((item) => item.key === row.driver);
      if (!definition?.webhook) throw new PaymentUnsupportedError("webhook driver");
      await definition.webhook.process(input, webhookId);
    },
    ...checkout,
    validateNewCheckout,
    ...refund,
    ...subscription,
    createCheckout,
    createRefund,
    cancelSubscription,
    async testDriver(request: Parameters<Payment["testDriver"]>[0]) {
      const record = await input.config.get(`payment.driver.${request.driver}`);
      const value = record?.value;
      if (record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Payment driver is not configured");
      const settings = parseSourceSettings(request.driver, value as Readonly<Record<string, unknown>>);
      const driver = await resolveDriver({ key: request.driver, settings });
      if ((await driver.getAccount()).id !== settings.accountId) throw new Error("Payment API account mismatch");
      return { accountId: settings.accountId, mode: settings.mode };
    },
    async getOwnedCheckout(request: Parameters<Payment["getOwnedCheckout"]>[0]) {
      let value = await checkout.getCheckout(request.id);
      if (!value || value.subject.kind !== request.subject.kind || value.subject.id !== request.subject.id) return null;
      if (request.open && value.status === "open" && value.clientAction) {
        const db = orm(input.database);
        const source = await db
          .table("payment_checkout")
          .select("account", "mode")
          .where("id", value.id)
          .where("driver", value.driver)
          .first<{ account: string; mode: string }>();
        const record = await input.config.get(`payment.driver.${value.driver}`);
        const stored = record?.value;
        if (!source || record?.visibility !== "private" || !stored || typeof stored !== "object" || Array.isArray(stored)) throw new Error("Payment source configuration changed");
        const settings = parseSourceSettings(value.driver, stored as Readonly<Record<string, unknown>>);
        if (settings.accountId !== source.account || settings.mode !== source.mode) throw new Error("Payment source configuration changed");
        const driver = await resolveDriver({ key: value.driver, settings });
        if (driver.openCheckout) {
          if ((await driver.getAccount()).id !== source.account) throw new Error("Payment API account mismatch");
          const opened = await driver.openCheckout({ action: value.clientAction, subjectIdentity: await paymentSubjectIdentity(value.subject.kind, value.subject.id) });
          const url = new URL(opened.url);
          if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid provider checkout URL");
          const latest = await checkout.getCheckout(value.id);
          if (!latest) return null;
          value = latest.status === "open" ? { ...latest, url: url.toString(), clientAction: undefined } : latest;
        }
      }
      const db = orm(input.database);
      const charge = await db
        .table("payment_charge")
        .project(expr.col("status"))
        .where(expr.eq(expr.col("checkout_id"), value.id))
        .orderByExpression(
          expr.choose(expr.eq(expr.col("status"), "succeeded"), expr.number(0), expr.number(1)),
        )
        .orderByExpression(expr.col("created_at"), "desc")
        .orderByExpression(expr.col("id"), "desc")
        .limit(1)
        .first<{ status: Charge["status"] }>();
      const subscription = await db
        .table("payment_subscription")
        .select("status")
        .where("checkout_id", value.id)
        .orderBy("created_at", "desc")
        .orderBy("id", "desc")
        .limit(1)
        .first<{ status: import("./contracts.ts").SubscriptionStatus }>();
      return { ...value, ...(charge ? { chargeStatus: charge.status } : {}), ...(subscription ? { subscriptionStatus: subscription.status } : {}) };
    },
    async listMethods() {
      const methods: { key: string; capabilities: PaymentCapabilities }[] = [];
      for (const definition of input.registry.drivers) {
        const record = await input.config.get(`payment.driver.${definition.key}`);
        const value = record?.value;
        if (record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) continue;
        try {
          if (!definition.parseCheckoutSettings(value as Readonly<Record<string, unknown>>).enabled) continue;
        } catch { continue; }
        methods.push({ key: definition.key, capabilities: definition.capabilities });
      }
      return methods;
    },
    async getCharge(id: string): Promise<Charge | null> {
      const db = orm(input.database);
      const row = await db
        .table("payment_charge")
        .select("id", "checkout_id", "amount", "currency", "refunded_amount", "status", "version")
        .where("id", id)
        .first<{
          id: string;
          checkout_id: string;
          amount: number;
          currency: string;
          refunded_amount: number;
          status: Charge["status"];
          version: number;
        }>();
      return row ? { id: row.id, checkoutId: row.checkout_id, amount: { amount: Number(row.amount), currency: row.currency },
        refundedAmount: Number(row.refunded_amount), status: row.status, version: Number(row.version) } : null;
    },
  });
}

export async function findPaymentCheckouts(database: Database, input: Readonly<{ subject: { kind: string; id: string }; reference: { kind: string; id: string } }>) {
  const db = orm(database);
  const rows = await db
    .table("payment_checkout")
    .select("id")
    .where("subject_kind", input.subject.kind)
    .where("subject_id", input.subject.id)
    .where("reference_kind", input.reference.kind)
    .where("reference_id", input.reference.id)
    .orderBy("created_at")
    .orderBy("id")
    .limit(2)
    .getResult<{ id: string }>();
  return rows.results.map((row) => row.id);
}

export async function findSuccessfulPaymentCharges(database: Database, checkoutId: string) {
  const db = orm(database);
  const rows = await db
    .table("payment_charge")
    .select("id")
    .where("checkout_id", checkoutId)
    .where("status", "succeeded")
    .orderBy("created_at")
    .orderBy("id")
    .limit(2)
    .getResult<{ id: string }>();
  return rows.results.map((row) => row.id);
}
