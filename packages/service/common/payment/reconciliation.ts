import { orm } from "@platform/database/builder.ts";
import { expr } from "@platform/database/expression.ts";
import { retryOtherDriverOperations } from "./generic-recovery.ts";
export { retryOtherDriverOperations } from "./generic-recovery.ts";
import { isStripeApiKey } from "./drivers/stripe-config.ts";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../config/contracts.ts";
import type { Queue } from "../queue/model/contracts.ts";
import { defineJobHandler, defineScheduleHandler, enqueueScheduledJob } from "../queue/service.ts";
import { defineBackgroundHandlers } from "../queue/service.ts";
import { isWorkersPlatformLimitError } from "../queue/service.ts";
import type { Payment } from "./contracts.ts";
import { stripeIdempotencyWindowMs } from "./driver-capabilities.ts";
import { capPaymentRetryDeadline, paymentRetryAllowed } from "./retry-window.ts";
import { paymentReconcileSchedule, reconciliationJobs, webhookRecoveryJob, checkoutStatusJob, refundStatusJob, subscriptionStatusJob, refundRetryJob, cancellationRetryJob } from "./schedule.ts";

export async function retryPaymentWebhooks(deps: Readonly<{ database: Database; payment: Pick<Payment, "processWebhook"> }>, now?: number) {
  const before = new Date((now ?? Date.now()) - 10 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_webhook")
    .select("id")
    .whereIn("status", ["received", "retry"])
    .where("updated_at", "<", before)
    .orderBy("updated_at")
    .limit(50)
    .getResult<{ id: string }>();
  for (const row of rows.results) {
    const claimedAt = new Date(now ?? Date.now()).toISOString();
    const db = orm(deps.database);
    const claim = await db
      .table("payment_webhook")
      .where("id", row.id)
      .whereIn("status", ["received", "retry"])
      .where("updated_at", "<", before)
      .update({ updated_at: claimedAt })
      .run();
    if (!claim.rowsWritten) continue;
    try { await deps.payment.processWebhook(row.id); }
    catch (error) {
      rethrowWorkersLimit(error);
      const db = orm(deps.database);
      await db
        .table("payment_webhook")
        .where(
          expr.all(
            expr.eq(expr.col("id"), row.id),
            expr.eq(expr.col("updated_at"), claimedAt),
            expr.in(expr.col("status"), ["received", "retry"]),
          ),
        )
        .update({ error: expr.coalesce(expr.col("error"), "Payment webhook processing failed") })
        .run();
    }
  }
}

function stripeReconciliationHandler(job: typeof checkoutStatusJob, reconcile: typeof reconcilePendingRefunds) {
  return defineJobHandler(job, {
    required: ["database", "config", "queue"],
    create(capabilities) {
      const deps = {
        database: capabilities.get("database") as Database,
        config: capabilities.get("config") as Config,
        queue: capabilities.get("queue") as Queue,
      };
      return () => reconcile(deps);
    },
  });
}

export const handlers = defineBackgroundHandlers([
  defineJobHandler(webhookRecoveryJob, {
    required: ["database", "payment"],
    create(capabilities) {
      const database = capabilities.get("database") as Database;
      const payment = capabilities.get("payment") as Payment;
      return () => retryPaymentWebhooks({ database, payment });
    },
  }),
  stripeReconciliationHandler(checkoutStatusJob, reconcilePendingCheckouts),
  stripeReconciliationHandler(refundStatusJob, reconcilePendingRefunds),
  stripeReconciliationHandler(subscriptionStatusJob, reconcilePaymentSubscriptions),
  stripeReconciliationHandler(refundRetryJob, retryPaymentRefunds),
  stripeReconciliationHandler(cancellationRetryJob, retryPaymentCancellations),
  defineScheduleHandler(paymentReconcileSchedule, {
    required: ["database", "config", "queue", "payment"],
    create(capabilities) {
      const deps = { database: capabilities.get("database") as Database, config: capabilities.get("config") as Config, queue: capabilities.get("queue") as Queue, payment: capabilities.get("payment") as Payment };
      return async (trigger, context) => {
        const now = Date.parse(trigger.scheduledAt);
        const results = await Promise.allSettled([
          ...reconciliationJobs.map(job => enqueueScheduledJob(deps.queue, paymentReconcileSchedule, job, trigger.scheduledAt, { scheduledAt: trigger.scheduledAt }, context.requestId)),
          retryPaymentCheckouts(deps, now), retryOtherDriverOperations(deps, now),
          deps.payment.reconcileDrivers(now),
        ]);
        for (const result of results) if (result.status === "rejected") rethrowWorkersLimit(result.reason);
        if (results.some((result) => result.status === "rejected")) throw new Error("Payment reconciliation failed");
      };
    },
  }),
]);

export async function retryPaymentRefunds(deps: Readonly<{ database: Database; config: Config; queue: Queue }>, now?: number) {
  const before = new Date((now ?? Date.now()) - 10 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_operation")
    .as("o")
    .project(
      expr.col("o.id"),
      expr.col("o.idempotency_key"),
      expr.col("o.fingerprint"),
      expr.col("o.actor"),
      expr.col("r.charge_id"),
    )
    .join(
      "payment_refund",
      "r",
      expr.all(
        expr.eq(expr.col("r.id"), expr.col("o.object_id")),
        expr.eq(expr.col("r.driver"), expr.col("o.driver")),
        expr.eq(expr.col("r.account"), expr.col("o.account")),
        expr.eq(expr.col("r.mode"), expr.col("o.mode")),
      ),
    )
    .join(
      "payment_charge",
      "c",
      expr.all(
        expr.eq(expr.col("c.id"), expr.col("r.charge_id")),
        expr.eq(expr.col("c.driver"), expr.col("o.driver")),
        expr.eq(expr.col("c.account"), expr.col("o.account")),
        expr.eq(expr.col("c.mode"), expr.col("o.mode")),
      ),
    )
    .where(
      expr.all(
        expr.eq(expr.col("o.driver"), "stripe"),
        expr.eq(expr.col("o.kind"), "refund"),
        expr.in(expr.col("o.status"), ["pending", "unknown"]),
        expr.lt(expr.col("o.updated_at"), before),
      ),
    )
    .orderByExpression(expr.col("o.updated_at"))
    .limit(50)
    .getResult<{
      id: string;
      idempotency_key: string;
      fingerprint: string;
      actor: string | null;
      charge_id: string;
    }>();
  const { createRefundService } = await import("./refund.ts");
  const { createStripeDriver } = await import("./drivers/stripe.ts");
  const { parseStripeSourceSettings } = await import("./drivers/stripe-config.ts");
  const service = createRefundService({ ...deps, retryWindowMs: () => stripeIdempotencyWindowMs, parseSourceSettings: (_key, value) => parseStripeSourceSettings(value), async resolveDriver(input) {
    if (input.key !== "stripe") throw new Error("Unsupported payment driver");
    return createStripeDriver({ apiKey: input.settings.apiKey });
  } });
  for (const row of rows.results) {
    try {
      const db = orm(deps.database);
      const claim = await db
        .table("payment_operation")
        .where("id", row.id)
        .whereIn("status", ["pending", "unknown"])
        .where("updated_at", "<", before)
        .update({ updated_at: new Date(now ?? Date.now()).toISOString() })
        .run();
      if (!claim.rowsWritten) continue;
      const parts: unknown = JSON.parse(row.fingerprint);
      if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== row.charge_id || parts[3] !== row.actor ||
        (parts[1] === null ? parts[2] !== null : !Number.isSafeInteger(parts[1]) || typeof parts[2] !== "string")) throw new Error("Invalid stored refund operation");
      await service.createRefund({ chargeId: row.charge_id, idempotencyKey: row.idempotency_key,
        ...(row.actor === null ? {} : { actor: row.actor }),
        ...(parts[1] === null ? {} : { amount: { amount: parts[1] as number, currency: parts[2] as string } }) });
    } catch (error) {
      rethrowWorkersLimit(error);
      const db = orm(deps.database);
      await db
        .table("payment_operation")
        .where("id", row.id)
        .whereIn("status", ["pending", "unknown"])
        .update({ error: "Payment refund reconciliation failed" })
        .run();
    }
  }
}

export async function reconcilePendingRefunds(deps: Readonly<{ database: Database; config: Config; queue: Queue }>, now?: number) {
  const before = new Date((now ?? Date.now()) - 10 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_refund")
    .as("r")
    .project(
      expr.col("r.id"),
      expr.col("r.driver"),
      expr.col("r.account"),
      expr.col("r.mode"),
      expr.col("r.provider_refund_id"),
      expr.col("r.amount"),
      expr.col("r.currency"),
      expr.col("c.provider_charge_id"),
    )
    .join("payment_charge", "c", expr.eq(expr.col("c.id"), expr.col("r.charge_id")))
    .where(
      expr.all(
        expr.eq(expr.col("r.driver"), "stripe"),
        expr.eq(expr.col("r.status"), "pending"),
        expr.not(expr.isNull(expr.col("r.provider_refund_id"))),
        expr.lt(expr.col("r.updated_at"), before),
      ),
    )
    .orderByExpression(expr.col("r.updated_at"))
    .limit(50)
    .getResult<{
      id: string;
      driver: string;
      account: string;
      mode: string;
      provider_refund_id: string;
      amount: number;
      currency: string;
      provider_charge_id: string;
    }>();
  if (!rows.results.length) return;
  const { createStripeDriver } = await import("./drivers/stripe.ts");
  const { recordRefundObservation } = await import("./refund.ts");
  for (const row of rows.results) {
    try {
      const db = orm(deps.database);
      const claim = await db
        .table("payment_refund")
        .where("id", row.id)
        .where("status", "pending")
        .where("updated_at", "<", before)
        .update({ updated_at: new Date(now ?? Date.now()).toISOString() })
        .run();
      if (!claim.rowsWritten) continue;
      const record = await deps.config.get(`payment.driver.${row.driver}`);
      const value = record?.value;
      if (row.driver !== "stripe" || record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Payment source is unavailable");
      const settings = value as Readonly<Record<string, unknown>>;
      if ((row.mode !== "test" && row.mode !== "live") || settings.accountId !== row.account || settings.mode !== row.mode ||
        !isStripeApiKey(settings.apiKey, row.mode)) throw new Error("Payment source configuration changed");
      const driver = createStripeDriver({ apiKey: settings.apiKey });
      if ((await driver.getAccount()).id !== row.account) throw new Error("Payment account mismatch");
      const refund = await driver.getRefund(row.provider_refund_id);
      let observed: ReturnType<typeof driver.normalizeRefund>;
      try {
        if (refund.id !== row.provider_refund_id || !refund.metadata || typeof refund.metadata !== "object" ||
          !("refund_id" in refund.metadata) || refund.metadata.refund_id !== row.id) throw new Error("Stripe refund identity mismatch");
        observed = driver.normalizeRefund(refund, { chargeId: row.provider_charge_id, amount: Number(row.amount), currency: row.currency, mode: row.mode });
      } catch (error) {
        rethrowWorkersLimit(error);
        const db = orm(deps.database);
        await db
          .table("payment_operation")
          .where(
            expr.all(
              expr.eq(expr.col("object_id"), row.id),
              expr.eq(expr.col("kind"), "refund"),
              db
                .table("payment_refund")
                .project(expr.number(1))
                .where(
                  expr.all(
                    expr.eq(expr.col("id"), row.id),
                    expr.eq(expr.col("status"), "pending"),
                    expr.eq(expr.col("provider_refund_id"), row.provider_refund_id),
                  ),
                )
                .exists(),
            ),
          )
          .update({ error: "Stripe refund does not match local payment" })
          .run();
        continue;
      }
      await recordRefundObservation(deps, { refundId: row.id, providerRefundId: observed.id, status: observed.status });
      await db
        .table("payment_operation")
        .where("object_id", row.id)
        .where("kind", "refund")
        .update({ error: null })
        .run();
    } catch (error) {
      rethrowWorkersLimit(error);
      const db = orm(deps.database);
      await db
        .table("payment_operation")
        .where(
          expr.all(
            expr.eq(expr.col("object_id"), row.id),
            expr.eq(expr.col("kind"), "refund"),
            db
              .table("payment_refund")
              .project(expr.number(1))
              .where(
                expr.all(
                  expr.eq(expr.col("id"), row.id),
                  expr.eq(expr.col("status"), "pending"),
                  expr.eq(expr.col("provider_refund_id"), row.provider_refund_id),
                ),
              )
              .exists(),
          ),
        )
        .update({ error: "Payment refund reconciliation failed" })
        .run();
    }
  }
}

export async function retryPaymentCancellations(deps: Readonly<{ database: Database; config: Config; queue: Queue }>, now?: number) {
  const before = new Date((now ?? Date.now()) - 10 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_operation")
    .as("o")
    .project(
      expr.col("o.id"),
      expr.col("o.idempotency_key"),
      expr.col("o.fingerprint"),
      expr.col("o.actor"),
      expr.col("o.object_id"),
    )
    .join(
      "payment_subscription",
      "s",
      expr.all(
        expr.eq(expr.col("s.id"), expr.col("o.object_id")),
        expr.eq(expr.col("s.driver"), expr.col("o.driver")),
        expr.eq(expr.col("s.account"), expr.col("o.account")),
        expr.eq(expr.col("s.mode"), expr.col("o.mode")),
      ),
    )
    .where(
      expr.all(
        expr.eq(expr.col("o.driver"), "stripe"),
        expr.eq(expr.col("o.kind"), "cancel"),
        expr.in(expr.col("o.status"), ["pending", "unknown"]),
        expr.lt(expr.col("o.updated_at"), before),
      ),
    )
    .orderByExpression(expr.col("o.updated_at"))
    .limit(50)
    .getResult<{
      id: string;
      idempotency_key: string;
      fingerprint: string;
      actor: string | null;
      object_id: string;
    }>();
  if (!rows.results.length) return;
  const { createSubscriptionService } = await import("./subscription.ts");
  const { createStripeDriver } = await import("./drivers/stripe.ts");
  const { parseStripeSourceSettings } = await import("./drivers/stripe-config.ts");
  const service = createSubscriptionService({ ...deps, retryWindowMs: () => stripeIdempotencyWindowMs, parseSourceSettings: (_key, value) => parseStripeSourceSettings(value), async reconcileSubscription(input) {
    if (input.driver !== "stripe") throw new Error("Unsupported payment driver");
    const { reconcileStripeSubscription } = await import("./drivers/stripe-subscription.ts");
    return reconcileStripeSubscription(deps, input);
  }, async resolveDriver(input) {
    if (input.key !== "stripe") throw new Error("Unsupported payment driver");
    return createStripeDriver({ apiKey: input.settings.apiKey });
  } });
  for (const row of rows.results) {
    try {
      const db = orm(deps.database);
      const claim = await db
        .table("payment_operation")
        .where("id", row.id)
        .whereIn("status", ["pending", "unknown"])
        .where("updated_at", "<", before)
        .update({ updated_at: new Date(now ?? Date.now()).toISOString() })
        .run();
      if (!claim.rowsWritten) continue;
      const parts: unknown = JSON.parse(row.fingerprint);
      if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== row.object_id || parts[2] !== row.actor ||
        (parts[1] !== "now" && parts[1] !== "period_end")) throw new Error("Invalid stored cancellation operation");
      await service.cancelSubscription({ subscriptionId: row.object_id, when: parts[1], idempotencyKey: row.idempotency_key,
        ...(row.actor === null ? {} : { actor: row.actor }) });
      await db
        .table("payment_operation")
        .where("id", row.id)
        .where("status", "succeeded")
        .update({ error: null })
        .run();
    } catch (error) {
      rethrowWorkersLimit(error);
      const db = orm(deps.database);
      await db
        .table("payment_operation")
        .where("id", row.id)
        .whereIn("status", ["pending", "unknown"])
        .update({ error: "Payment cancellation reconciliation failed" })
        .run();
    }
  }
}

export async function retryPaymentCheckouts(deps: Readonly<{ database: Database; config: Config }>, now = Date.now()) {
  const before = new Date(now - 10 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_operation")
    .as("o")
    .project(
      expr.col("o.id"),
      expr.col("o.idempotency_key"),
      expr.col("o.driver"),
      expr.col("o.account"),
      expr.col("o.mode"),
      expr.col("o.created_at"),
      expr.col("o.retry_until"),
      { expression: expr.col("c.id"), as: "checkout_id" },
      expr.col("c.amount"),
      expr.col("c.currency"),
      expr.col("c.subject_kind"),
      expr.col("c.subject_id"),
      expr.col("c.reference_kind"),
      expr.col("c.reference_id"),
      expr.col("c.purchase_snapshot"),
      expr.col("c.return_url"),
      expr.col("c.cancel_url"),
    )
    .join(
      "payment_checkout",
      "c",
      expr.all(
        expr.eq(expr.col("c.id"), expr.col("o.object_id")),
        expr.eq(expr.col("c.driver"), expr.col("o.driver")),
        expr.eq(expr.col("c.account"), expr.col("o.account")),
        expr.eq(expr.col("c.mode"), expr.col("o.mode")),
      ),
    )
    .where(
      expr.all(
        expr.eq(expr.col("o.driver"), "stripe"),
        expr.eq(expr.col("o.kind"), "checkout"),
        expr.in(expr.col("o.status"), ["pending", "unknown"]),
        expr.in(expr.col("c.status"), ["creating", "unknown"]),
        expr.lt(expr.col("o.updated_at"), before),
      ),
    )
    .orderByExpression(expr.col("o.updated_at"))
    .limit(50)
    .getResult<{
      id: string;
      idempotency_key: string;
      driver: string;
      account: string;
      mode: string;
      created_at: string;
      retry_until: string | null;
      checkout_id: string;
      amount: number;
      currency: string;
      subject_kind: string;
      subject_id: string;
      reference_kind: string;
      reference_id: string;
      purchase_snapshot: string;
      return_url: string | null;
      cancel_url: string | null;
    }>();
  if (!rows.results.length) return;
  const { createCheckoutService } = await import("./checkout.ts");
  const { createStripeDriver } = await import("./drivers/stripe.ts");
  const { parseStripeCheckoutSettings } = await import("./drivers/stripe-config.ts");
  for (const row of rows.results) {
    try {
      const db = orm(deps.database);
      const claim = await db
        .table("payment_operation")
        .where("id", row.id)
        .whereIn("status", ["pending", "unknown"])
        .where("updated_at", "<", before)
        .update({ updated_at: new Date(now).toISOString() })
        .run();
      if (!claim.rowsWritten) continue;
      if (row.driver !== "stripe" || (row.mode !== "test" && row.mode !== "live") || !row.return_url || !row.cancel_url) throw new Error("Invalid stored checkout operation");
      const snapshot: unknown = JSON.parse(row.purchase_snapshot);
      if (!snapshot || typeof snapshot !== "object" || !("kind" in snapshot)) throw new Error("Invalid stored checkout snapshot");
      if (!Number.isFinite(Date.parse(row.created_at))) throw new Error("Invalid payment operation time");
      const deadline = await capPaymentRetryDeadline(deps.database, { operationId: row.id, createdAt: row.created_at, windowMs: stripeIdempotencyWindowMs });
      if (!paymentRetryAllowed({ deadline, createdAt: row.created_at, windowMs: stripeIdempotencyWindowMs, now })) {
        await recoverOlderCheckout(deps, row, snapshot, now);
        continue;
      }
      let purchase: import("./contracts.ts").CheckoutPurchase;
      if (snapshot.kind === "one_time" && "amount" in snapshot && "description" in snapshot && typeof snapshot.description === "string") {
        purchase = { kind: "one_time", amount: snapshot.amount as import("./contracts.ts").Money, description: snapshot.description,
          ...("lineItems" in snapshot ? { lineItems: snapshot.lineItems as readonly import("./contracts.ts").CheckoutLine[] } : {}) };
      } else if (snapshot.kind === "recurring" && "amount" in snapshot && "description" in snapshot && typeof snapshot.description === "string" && "interval" in snapshot && (snapshot.interval === "month" || snapshot.interval === "year")) {
        purchase = { kind: "recurring", amount: snapshot.amount as import("./contracts.ts").Money, description: snapshot.description, interval: snapshot.interval,
          ...("trialDays" in snapshot && typeof snapshot.trialDays === "number" ? { trialDays: snapshot.trialDays } : {}) };
      } else throw new Error("Invalid stored checkout purchase");
      const service = createCheckoutService({ ...deps, retryWindowMs: () => stripeIdempotencyWindowMs, allowedOrigins: [new URL(row.return_url).origin, new URL(row.cancel_url).origin],
        expectedScope: { account: row.account, mode: row.mode }, parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value), async resolveDriver(input) {
          if (input.key !== "stripe") throw new Error("Unsupported payment driver");
          return createStripeDriver({ apiKey: input.settings.apiKey });
        } });
      const checkout = await service.createCheckout({ driver: row.driver, subject: { kind: row.subject_kind, id: row.subject_id },
        reference: { kind: row.reference_kind, id: row.reference_id }, purchase, idempotencyKey: row.idempotency_key,
        returnUrl: row.return_url, cancelUrl: row.cancel_url });
      if (checkout.status !== "unknown" && checkout.status !== "creating") await db.table("payment_operation").where("id", row.id).update({ error: null }).run();
    } catch (error) {
      rethrowWorkersLimit(error);
      const db = orm(deps.database);
      await db
        .table("payment_operation")
        .where("id", row.id)
        .whereIn("status", ["pending", "unknown"])
        .update({ error: "Payment checkout reconciliation failed" })
        .run();
    }
  }
}

async function recoverOlderCheckout(deps: Readonly<{ database: Database; config: Config }>, row: Readonly<{
  id: string; driver: string; account: string; mode: string; created_at: string; checkout_id: string; amount: number; currency: string; return_url: string | null; cancel_url: string | null;
}>, purchase: object & Record<"kind", unknown>, now: number) {
  if (row.driver !== "stripe" || (row.mode !== "test" && row.mode !== "live")) throw new Error("Unsupported payment source");
  const record = await deps.config.get(`payment.driver.${row.driver}`);
  const value = record?.value;
  if (record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Payment source is unavailable");
  const settings = value as Readonly<Record<string, unknown>>;
  if (settings.accountId !== row.account || settings.mode !== row.mode || !isStripeApiKey(settings.apiKey, row.mode)) throw new Error("Payment source configuration changed");
  const { createStripeDriver } = await import("./drivers/stripe.ts");
  const driver = createStripeDriver({ apiKey: settings.apiKey });
  if ((await driver.getAccount()).id !== row.account) throw new Error("Payment account mismatch");
  const created = Math.floor(Date.parse(row.created_at) / 1000);
  let cursor: string | undefined;
  let foundId: string | undefined;
  for (let pageNumber = 0; ; pageNumber += 1) {
    if (pageNumber >= 100) throw new Error("Checkout history requires reconciliation");
    const page = await driver.listCheckoutSessions(Math.max(0, created - 300), Math.floor(now / 1000) + 300, cursor);
    if (typeof page.has_more !== "boolean" || !Array.isArray(page.data) || (page.has_more && !page.data.length)) throw new Error("Invalid checkout page");
    for (const item of page.data) {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || item.id === cursor) throw new Error("Invalid checkout page");
      if (item.client_reference_id !== row.checkout_id || !item.metadata || typeof item.metadata !== "object" || item.metadata.checkout_id !== row.checkout_id) continue;
      if (foundId) throw new Error("Multiple matching checkout sessions");
      foundId = item.id;
    }
    if (!page.has_more) break;
    const next = (page.data[page.data.length - 1] as { id: string }).id;
    if (next === cursor) throw new Error("Invalid checkout cursor");
    cursor = next;
  }
  if (!foundId) throw new Error("Provider checkout not found");
  const session = await driver.getCheckout(foundId);
  if (purchase.kind !== "one_time" && purchase.kind !== "recurring") throw new Error("Invalid checkout purchase");
  const recurring = purchase.kind === "recurring";
  const trialTotal = recurring && "trialDays" in purchase && Boolean(purchase.trialDays) && session.amount_total === 0;
  if (!row.return_url || !row.cancel_url) throw new Error("Payment return URLs missing");
  const successUrl = new URL(row.return_url);
  const cancelUrl = new URL(row.cancel_url);
  successUrl.searchParams.set("payment_checkout", row.checkout_id);
  cancelUrl.searchParams.set("payment_checkout", row.checkout_id);
  if (session.id !== foundId || session.livemode !== (row.mode === "live") || session.client_reference_id !== row.checkout_id ||
    !session.metadata || typeof session.metadata !== "object" || !("checkout_id" in session.metadata) || session.metadata.checkout_id !== row.checkout_id ||
    session.mode !== (recurring ? "subscription" : "payment") || session.currency !== row.currency.toLowerCase() ||
    (session.amount_total !== Number(row.amount) && !trialTotal) || session.success_url !== successUrl.href || session.cancel_url !== cancelUrl.href ||
    !["open", "complete", "expired"].includes(String(session.status))) throw new Error("Provider checkout mismatch");
  let url: string | null = null;
  if (session.status === "open") {
    if (typeof session.url !== "string") throw new Error("Provider checkout URL missing");
    const parsed = new URL(session.url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("Invalid provider checkout URL");
    url = parsed.href;
  }
  const observedAt = new Date().toISOString();
  const db = orm(deps.database);
  await deps.database.batch([
    db
      .table("payment_checkout")
      .where(
        expr.all(
          expr.eq(expr.col("id"), row.checkout_id),
          expr.in(expr.col("status"), ["creating", "unknown"]),
          expr.any(
            expr.isNull(expr.col("provider_checkout_id")),
            expr.eq(expr.col("provider_checkout_id"), foundId),
          ),
        ),
      )
      .update({
        provider_checkout_id: foundId,
        url: url,
        status: session.status === "open" ? "open" : "unknown",
        version: expr.add(expr.col("version"), expr.number(1)),
        updated_at: observedAt,
      })
      .statement(),
    db
      .table("payment_operation")
      .where(
        expr.all(
          expr.eq(expr.col("id"), row.id),
          expr.in(expr.col("status"), ["pending", "unknown"]),
          db
            .table("payment_checkout")
            .project(expr.number(1))
            .where(
              expr.all(
                expr.eq(expr.col("id"), row.checkout_id),
                expr.eq(expr.col("provider_checkout_id"), foundId),
              ),
            )
            .exists(),
        ),
      )
      .update({ status: "succeeded", error: null, updated_at: observedAt })
      .statement(),
  ]);
}

export async function reconcilePendingCheckouts(deps: Readonly<{ database: Database; config: Config; queue: Queue }>, now?: number, options: Readonly<{ fetch?: typeof fetch }> = {}) {
  const before = new Date((now ?? Date.now()) - 30 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_checkout")
    .as("c")
    .project(
      expr.col("c.id"),
      expr.col("c.driver"),
      expr.col("c.account"),
      expr.col("c.mode"),
      expr.col("c.provider_checkout_id"),
      expr.col("c.purchase_snapshot"),
      expr.col("c.amount"),
      expr.col("c.currency"),
    )
    .where(
      expr.all(
        expr.eq(expr.col("c.driver"), "stripe"),
        expr.in(expr.col("c.status"), ["open", "completed", "unknown"]),
        expr.not(expr.isNull(expr.col("c.provider_checkout_id"))),
        expr.lt(expr.col("c.updated_at"), before),
        expr.any(
          expr.in(expr.col("c.status"), ["unknown", "open"]),
          expr.not(
            db
              .table("payment_charge")
              .as("p")
              .project(expr.number(1))
              .where(
                expr.all(
                  expr.eq(expr.col("p.checkout_id"), expr.col("c.id")),
                  expr.eq(expr.col("p.status"), "succeeded"),
                ),
              )
              .exists(),
          ),
        ),
      ),
    )
    .orderByExpression(expr.col("c.updated_at"))
    .limit(50)
    .getResult<{
      id: string;
      driver: string;
      account: string;
      mode: string;
      provider_checkout_id: string;
      purchase_snapshot: string;
      amount: number;
      currency: string;
    }>();
  if (!rows.results.length) return;
  const { createStripeDriver } = await import("./drivers/stripe.ts");
  const { reconcileStripeCheckout } = await import("./checkout.ts");
  const { reconcileStripeCheckoutCharge } = await import("./checkout-charge.ts");
  for (const row of rows.results) {
    try {
      const db = orm(deps.database);
      const claim = await db
        .table("payment_checkout")
        .where("id", row.id)
        .whereIn("status", ["open", "completed", "unknown"])
        .where("updated_at", "<", before)
        .update({ updated_at: new Date(now ?? Date.now()).toISOString() })
        .run();
      if (!claim.rowsWritten) continue;
      const purchase: unknown = JSON.parse(row.purchase_snapshot);
      if (!purchase || typeof purchase !== "object" || !("kind" in purchase) || (purchase.kind !== "one_time" && purchase.kind !== "recurring")) throw new Error("Invalid checkout purchase");
      const record = await deps.config.get(`payment.driver.${row.driver}`);
      const value = record?.value;
      if (row.driver !== "stripe" || record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Payment source is unavailable");
      const settings = value as Readonly<Record<string, unknown>>;
      if ((row.mode !== "test" && row.mode !== "live") || settings.accountId !== row.account || settings.mode !== row.mode ||
        !isStripeApiKey(settings.apiKey, row.mode)) throw new Error("Payment source configuration changed");
      const driver = createStripeDriver({ apiKey: settings.apiKey, fetch: options.fetch });
      if ((await driver.getAccount()).id !== row.account) throw new Error("Payment account mismatch");
      const session = await driver.getCheckout(row.provider_checkout_id);
      await reconcileStripeCheckout(deps, { account: row.account, mode: row.mode, providerCheckoutId: row.provider_checkout_id,
        reader: { ...driver, async getCheckout() { return session; } } });
      if (purchase.kind === "recurring") continue;
      if (!await reconcileStripeCheckoutCharge(deps, { account: row.account, mode: row.mode, session, reader: driver })) continue;
      await db
        .table("payment_operation")
        .where("object_id", row.id)
        .where("kind", "checkout")
        .update({ error: null })
        .run();
    } catch (error) {
      rethrowWorkersLimit(error);
      const db = orm(deps.database);
      await db
        .table("payment_operation")
        .where("object_id", row.id)
        .where("kind", "checkout")
        .update({ error: "Payment checkout reconciliation failed" })
        .run();
    }
  }
}

export async function reconcilePaymentSubscriptions(deps: Readonly<{ database: Database; config: Config; queue: Queue }>, now?: number) {
  const before = new Date((now ?? Date.now()) - 30 * 60 * 1000).toISOString();
  const db = orm(deps.database);
  const rows = await db
    .table("payment_subscription")
    .project(
      expr.col("id"),
      expr.col("driver"),
      expr.col("account"),
      expr.col("mode"),
      expr.col("provider_subscription_id"),
      expr.col("reconcile_cursor"),
      expr.col("reconcile_pass_error"),
    )
    .where(
      expr.all(
        expr.eq(expr.col("driver"), "stripe"),
        expr.any(expr.isNull(expr.col("reconcile_at")), expr.lt(expr.col("reconcile_at"), before)),
      ),
    )
    .orderBy("reconcile_at")
    .limit(20)
    .getResult<{
      id: string;
      driver: string;
      account: string;
      mode: string;
      provider_subscription_id: string;
      reconcile_cursor: string | null;
      reconcile_pass_error: number;
    }>();
  if (!rows.results.length) return;
  const { createStripeDriver } = await import("./drivers/stripe.ts");
  const { reconcileStripeInvoice } = await import("./invoice.ts");
  const { reconcileStripeSubscription } = await import("./drivers/stripe-subscription.ts");
  for (const row of rows.results) {
    const claimedAt = new Date(now ?? Date.now()).toISOString();
    try {
      const db = orm(deps.database);
      const claim = await db
        .table("payment_subscription")
        .where(
          expr.all(
            expr.eq(expr.col("id"), row.id),
            expr.any(expr.isNull(expr.col("reconcile_at")), expr.lt(expr.col("reconcile_at"), before)),
          ),
        )
        .update({ reconcile_at: claimedAt })
        .run();
      if (!claim.rowsWritten) continue;
      const record = await deps.config.get(`payment.driver.${row.driver}`);
      const value = record?.value;
      if (row.driver !== "stripe" || record?.visibility !== "private" || !value || typeof value !== "object" || Array.isArray(value)) throw new Error("Payment source is unavailable");
      const settings = value as Readonly<Record<string, unknown>>;
      if ((row.mode !== "test" && row.mode !== "live") || settings.accountId !== row.account || settings.mode !== row.mode ||
        !isStripeApiKey(settings.apiKey, row.mode)) throw new Error("Payment source configuration changed");
      const driver = createStripeDriver({ apiKey: settings.apiKey });
      if ((await driver.getAccount()).id !== row.account) throw new Error("Payment account mismatch");
      await reconcileStripeSubscription(deps, { account: row.account, mode: row.mode, providerSubscriptionId: row.provider_subscription_id, reader: driver });
      const page = await driver.listInvoices(row.provider_subscription_id, row.reconcile_cursor ?? undefined);
      if (typeof page.has_more !== "boolean" || !Array.isArray(page.data) || (page.has_more && !page.data.length)) throw new Error("Invalid invoice page");
      let failed = false;
      let last: string | undefined;
      for (const invoice of page.data) {
        if (!invoice || typeof invoice !== "object" || typeof invoice.id !== "string" || !/^in_[a-zA-Z0-9]+$/.test(invoice.id)) throw new Error("Invalid invoice identity");
        last = invoice.id;
        if (!["paid", "open", "void", "uncollectible"].includes(String(invoice.status))) continue;
        try {
          if (!invoice.parent || typeof invoice.parent !== "object" || invoice.parent.type !== "subscription_details" ||
            !invoice.parent.subscription_details || typeof invoice.parent.subscription_details !== "object" ||
            invoice.parent.subscription_details.subscription !== row.provider_subscription_id || invoice.livemode !== (row.mode === "live")) throw new Error("Invoice subscription mismatch");
          await reconcileStripeInvoice(deps, { account: row.account, mode: row.mode, eventType: invoice.status === "paid" ? "invoice.paid" : "invoice.payment_failed", objectId: invoice.id, expectedSubscriptionId: row.provider_subscription_id, reader: driver });
        } catch (error) { rethrowWorkersLimit(error); failed = true; }
      }
      const passFailed = failed || Number(row.reconcile_pass_error) !== 0;
      await db
        .table("payment_subscription")
        .where(
          expr.all(
            expr.eq(expr.col("id"), row.id),
            expr.eq(expr.col("reconcile_at"), claimedAt),
            expr.any(
              expr.eq(expr.col("reconcile_cursor"), row.reconcile_cursor),
              expr.all(expr.isNull(expr.col("reconcile_cursor")), expr.isNull(row.reconcile_cursor)),
            ),
          ),
        )
        .update({
          reconcile_cursor: page.has_more ? last : null,
          reconcile_error: passFailed ? "One or more invoices require reconciliation" : null,
          reconcile_pass_error: page.has_more && passFailed ? 1 : 0,
        })
        .run();
    } catch (error) {
      rethrowWorkersLimit(error);
      const db = orm(deps.database);
      await db
        .table("payment_subscription")
        .where("id", row.id)
        .where("reconcile_at", claimedAt)
        .update({ reconcile_error: "Subscription reconciliation failed" })
        .run();
    }
  }
}

function rethrowWorkersLimit(error: unknown): void {
  if (isWorkersPlatformLimitError(error)) throw new Error("Payment reconciliation exceeded resource limits");
}
