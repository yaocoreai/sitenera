import { orm } from "@platform/database/builder.ts";
import type { Database } from "@platform/capability/contracts.ts";
import { isDatabaseConstraintError } from "../../database/error.ts";
import type { Queue } from "../../queue/model/contracts.ts";
import { recordChargeObservation } from "../charge.ts";
import type { PaymentSourceSettings } from "../registry.ts";
import { assertPayPalOrderIdentity, normalizePayPalCapture } from "./paypal-orders.ts";
import { createPayPalDriver } from "./paypal.ts";

type Dependencies = Readonly<{ database: Database; queue: Queue }>;

export async function reconcilePayPalOrder(deps: Dependencies, input: Readonly<{ settings: PaymentSourceSettings; orderId: string; fetch?: typeof fetch; now?: number }>) {
  const { database } = deps;
  const { settings } = input;
  const db = orm(database);
  const row = await db
    .table("payment_checkout")
    .select("id", "amount", "currency")
    .where("driver", "paypal")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .where("provider_checkout_id", input.orderId)
    .first<{ id: string; amount: number; currency: string }>();
  if (!row) throw new Error("PayPal checkout is not available");
  const merchantId = settings.options?.merchantId;
  if (typeof merchantId !== "string") throw new Error("PayPal source configuration changed");
  const driver = createPayPalDriver(settings, input.fetch ? { fetch: input.fetch } : {});
  const expected = { orderId: input.orderId, checkoutId: row.id, merchantId, amount: { amount: Number(row.amount), currency: row.currency } };
  let order = await driver.getOrder(input.orderId);
  assertPayPalOrderIdentity(order, expected);
  if (order.status === "CREATED" || order.status === "PAYER_ACTION_REQUIRED") return null;
  if (order.status === "APPROVED") {
    const key = `paypal-capture-${row.id}`;
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new TypeError("Invalid reconciliation time");
    const timestamp = new Date(now).toISOString();
    const retryUntil = new Date(now + 5 * 60 * 60 * 1000).toISOString();
    try {
      const db = orm(database);
      await db
        .table("payment_operation")
        .insert({
          id: crypto.randomUUID(),
          driver: "paypal",
          account: settings.accountId,
          mode: settings.mode,
          kind: "capture",
          idempotency_key: key,
          fingerprint: input.orderId,
          provider_idempotency_key: key,
          retry_until: retryUntil,
          object_id: row.id,
          status: "pending",
          created_at: timestamp,
          updated_at: timestamp,
        })
        .run();
    } catch (error) {
      if (!isDatabaseConstraintError(error, "unique", "payment_operation")) throw error;
    }
    const db = orm(database);
    const operation = await db
      .table("payment_operation")
      .select("fingerprint", "provider_idempotency_key", "retry_until")
      .where("kind", "capture")
      .where("idempotency_key", key)
      .where("driver", "paypal")
      .where("account", settings.accountId)
      .where("mode", settings.mode)
      .where("object_id", row.id)
      .first<{ fingerprint: string; provider_idempotency_key: string; retry_until: string | null }>();
    if (!operation || operation.fingerprint !== input.orderId || operation.provider_idempotency_key !== key || !operation.retry_until || Date.parse(operation.retry_until) <= now) {
      throw new Error("PayPal capture requires reconciliation");
    }
    order = await driver.captureOrder({ orderId: input.orderId, idempotencyKey: key });
  }
  if (order.status !== "COMPLETED") throw new Error("PayPal order is not ready");
  const capture = normalizePayPalCapture(order, expected);
  if (capture.status === "pending") return null;
  await recordChargeObservation(deps, { driver: "paypal", account: settings.accountId, mode: settings.mode, checkoutId: row.id,
    providerChargeId: capture.id, amount: expected.amount, status: capture.status, completeCheckout: capture.status === "succeeded" });
  await db
    .table("payment_operation")
    .where("kind", "capture")
    .where("object_id", row.id)
    .where("driver", "paypal")
    .where("account", settings.accountId)
    .where("mode", settings.mode)
    .update({ status: "succeeded", error: null, updated_at: new Date().toISOString() })
    .run();
  return capture;
}
