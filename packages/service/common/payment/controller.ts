import type { RequestContext } from "../route/controller.ts";
import { PaymentUnsupportedError, PaymentWebhookRejected } from "./driver-capabilities.ts";
import { paymentValidator } from "./validator.ts";

export async function listPaymentMethods(ctx: RequestContext) {
  return ctx.json(await (await ctx.app.payment()).listMethods());
}

export async function readPublicPayment(ctx: RequestContext) {
  ctx.header("cache-control", "no-store");
  const subject = paymentSubject(ctx);
  const { checkoutId } = ctx.parse(paymentValidator.status, ctx.query, "query");
  const checkout = await (await ctx.app.payment()).getOwnedCheckout({ id: checkoutId, subject });
  if (!checkout) ctx.fail(404, "payment_checkout_not_found", "Payment checkout is missing");
  return ctx.json(presentCheckout(checkout));
}

export async function openPublicPayment(ctx: RequestContext) {
  ctx.header("cache-control", "no-store");
  const subject = paymentSubject(ctx);
  const { checkoutId } = ctx.parse(paymentValidator.open, ctx.body, "body");
  const checkout = await (await ctx.app.payment()).getOwnedCheckout({ id: checkoutId, subject, open: true });
  if (!checkout) ctx.fail(404, "payment_checkout_not_found", "Payment checkout is missing");
  return ctx.json(presentCheckout(checkout));
}

function paymentSubject(ctx: RequestContext) {
  const principal = ctx.state.auth;
  if (!principal || (principal.audience !== "member" && principal.audience !== "guest") || principal.audience !== ctx.mate.audience) {
    ctx.fail(401, "auth_session_invalid", "Authentication is invalid");
  }
  return { kind: principal.audience, id: principal.accountId };
}

function presentCheckout(checkout: { id: string; status: string; url?: string; clientAction?: import("./contracts.ts").CheckoutClientAction; chargeStatus?: string; subscriptionStatus?: string }) {
  return { id: checkout.id, status: checkout.status, ...(checkout.status === "open" && checkout.url ? { url: checkout.url } : {}),
    ...(checkout.status === "open" && checkout.clientAction ? { clientAction: checkout.clientAction } : {}),
    ...(checkout.chargeStatus ? { chargeStatus: checkout.chargeStatus } : {}), ...(checkout.subscriptionStatus ? { subscriptionStatus: checkout.subscriptionStatus } : {}) };
}

export async function receivePaymentWebhook(ctx: RequestContext) {
  if (!ctx.rawBody) ctx.fail(400, "payment_webhook_invalid", "Webhook body is required");
  const { driver } = ctx.parse(paymentValidator.webhook, ctx.query, "query");
  try {
    await (await ctx.app.payment()).receiveWebhook({ driver, body: ctx.rawBody, headers: ctx.headers });
    return ctx.empty(200);
  } catch (error) {
    if (error instanceof PaymentWebhookRejected || error instanceof PaymentUnsupportedError) ctx.fail(400, "payment_webhook_invalid", "Invalid payment webhook");
    throw error;
  }
}

export async function receiveZPayNotification(ctx: RequestContext) {
  ctx.header("cache-control", "no-store");
  const params = new URLSearchParams();
  for (const [name, values] of Object.entries(ctx.query)) for (const value of values) params.append(name, value);
  try {
    await (await ctx.app.payment()).receiveWebhook({ driver: "zpay", body: new TextEncoder().encode(params.toString()), headers: ctx.headers });
    return ctx.text("success");
  } catch (error) {
    if (error instanceof PaymentWebhookRejected || error instanceof PaymentUnsupportedError) ctx.fail(400, "payment_webhook_invalid", "Invalid payment webhook");
    throw error;
  }
}
