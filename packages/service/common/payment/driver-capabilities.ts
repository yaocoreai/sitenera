import type { PaymentCapabilities } from "./contracts.ts";

export const stripeIdempotencyWindowMs = 23 * 60 * 60 * 1000;

export const stripeCapabilities: PaymentCapabilities = Object.freeze({
  oneTime: true, recurring: true, adHocAmount: true, trial: true,
  refund: "partial", cancellation: Object.freeze(["now", "period_end"] as const),
});

export class PaymentUnsupportedError extends Error {
  readonly code = "payment_unsupported";
  constructor(operation: string) { super(`Payment operation is unsupported: ${operation}`); this.name = "PaymentUnsupportedError"; }
}

export class PaymentWebhookRejected extends Error {
  constructor(message: string) { super(message); this.name = "PaymentWebhookRejected"; }
}
