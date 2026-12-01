import type { Money } from "../contracts.ts";
import type { createPayPalClient } from "./paypal-client.ts";
import { matchesPayPalMoney, paypalMoney, paypalRequestId } from "./paypal-money.ts";

type PayPalClient = ReturnType<typeof createPayPalClient>;

export async function refundPayPalCapture(client: PayPalClient, input: Readonly<{ captureId: string; amount: Money; idempotencyKey: string }>) {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(input.captureId)) throw new TypeError("Invalid PayPal capture ID");
  return client.request({ method: "POST", path: `/v2/payments/captures/${encodeURIComponent(input.captureId)}/refund`,
    body: { amount: paypalMoney(input.amount) }, idempotencyKey: await paypalRequestId(input.idempotencyKey, "refund"), representation: true });
}

export async function getPayPalRefund(client: PayPalClient, refundId: string) {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(refundId)) throw new TypeError("Invalid PayPal refund ID");
  return client.request({ method: "GET", path: `/v2/payments/refunds/${encodeURIComponent(refundId)}` });
}

export function normalizePayPalRefund(refund: Readonly<Record<string, unknown>>, expected: Money) {
  const amount = refund.amount && typeof refund.amount === "object" && !Array.isArray(refund.amount) ? refund.amount as Record<string, unknown> : undefined;
  const statuses = { COMPLETED: "succeeded", PENDING: "pending", FAILED: "failed", CANCELLED: "failed" } as const;
  const status = typeof refund.status === "string" && Object.hasOwn(statuses, refund.status) ? statuses[refund.status as keyof typeof statuses] : undefined;
  if (typeof refund.id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(refund.id) || !status ||
    !matchesPayPalMoney(amount, expected)) throw new Error("Invalid PayPal refund response");
  return { id: refund.id, status };
}
