import { retryPaymentCheckouts } from "@service/common/payment/reconciliation.ts";
import assert from "node:assert/strict";
import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "@service/common/config/contracts.ts";
import type { Payment } from "@service/common/payment/contracts.ts";
import { stripeIdempotencyWindowMs } from "@service/common/payment/driver-capabilities.ts";
import { parseStripeCheckoutSettings } from "@service/common/payment/drivers/stripe-config.ts";
import { normalizeStripeCheckout } from "@service/common/payment/drivers/stripe.ts";
import { createCheckoutService } from "@service/common/payment/checkout.ts";

export async function exerciseCheckoutRetry(
  db: Database,
  config: Config,
  subjectKind: string,
  subjectId: string,
) {
  await config.set("payment.driver.stripe", {
    visibility: "private",
    value: {
      enabled: true,
      accountId: "acct_123",
      mode: "test",
      apiKey: "sk_test_secret",
      webhookSecret: "whsec_test",
    },
  });
  const attempts: Array<{ idempotencyKey: string; trialDays?: number; interval?: string }> = [];
  const service = createCheckoutService({
    database: db,
    config,
    allowedOrigins: ["https://site.test"],
    retryWindowMs: () => stripeIdempotencyWindowMs,
    parseCheckoutSettings: (_key, value) => parseStripeCheckoutSettings(value),
    resolveDriver: async () => ({
      async getAccount() {
        return { id: "acct_123" };
      },
      async createCheckout(request) {
        attempts.push({
          idempotencyKey: request.idempotencyKey,
          trialDays: request.trialDays,
          interval: "interval" in request.price ? request.price.interval : undefined,
        });
        if (attempts.length === 1) throw new Error("network timeout");
        return {
          id: "cs_business",
          url: "https://checkout.stripe.com/test",
          livemode: false,
          status: "open",
          mode: "subscription",
          currency: "usd",
          amount_total: 0,
          client_reference_id: request.checkoutId,
          metadata: { checkout_id: request.checkoutId },
          success_url: request.successUrl,
          cancel_url: request.cancelUrl,
        };
      },
      normalizeCheckout: normalizeStripeCheckout,
    }),
  });
  const input = {
    driver: "stripe",
    subject: { kind: subjectKind, id: subjectId },
    reference: { kind: "order", id: "order_1" },
    purchase: {
      kind: "recurring",
      amount: { amount: 1200, currency: "USD" },
      description: "Plan",
      interval: "month",
      trialDays: 14,
    },
    idempotencyKey: "business-subscription",
    returnUrl: "https://site.test/success",
    cancelUrl: "https://site.test/cancel",
  } satisfies Parameters<Payment["createCheckout"]>[0];
  const unknown = await service.createCheckout(input);
  assert.equal(unknown.status, "unknown");
  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === "/v1/account") return Response.json({ id: "acct_123" });
      assert.equal(path, "/v1/checkout/sessions");
      const form = options?.body as URLSearchParams;
      assert.equal(form.get("client_reference_id"), unknown.id);
      attempts.push({ idempotencyKey: new Headers(options?.headers).get("idempotency-key")!,
        trialDays: Number(form.get("subscription_data[trial_period_days]")), interval: form.get("line_items[0][price_data][recurring][interval]")! });
      return Response.json({ id: "cs_business", url: "https://checkout.stripe.com/test", livemode: false, status: "open",
        mode: "subscription", currency: "usd", amount_total: 0, client_reference_id: unknown.id, metadata: { checkout_id: unknown.id },
        success_url: form.get("success_url"), cancel_url: form.get("cancel_url") });
    };
    await retryPaymentCheckouts({ database: db, config }, Date.now() + 11 * 60_000);
  } finally { globalThis.fetch = previousFetch; }
  const recovered = await service.getCheckout(unknown.id);
  assert.ok(recovered);
  assert.equal((await service.createCheckout(input)).id, recovered.id);
  assert.equal(recovered.id, unknown.id);
  assert.equal(recovered.status, "open");
  assert.equal(attempts[0]?.idempotencyKey, attempts[1]?.idempotencyKey);
  assert.deepEqual([attempts[1]?.interval, attempts[1]?.trialDays], ["month", 14]);
  await assert.rejects(
    () => service.createCheckout({ ...input, purchase: { ...input.purchase, trialDays: 7 } }),
    /idempotency key conflict/,
  );
  assert.equal(
    await db.prepare("select id from payment_charge where checkout_id=?").bind(unknown.id).first(),
    null,
  );
  return [unknown.status, recovered.status, attempts.length];
}
