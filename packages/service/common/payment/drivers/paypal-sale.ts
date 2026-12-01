import type { Money } from "../contracts.ts";
import type { createPayPalClient } from "./paypal-client.ts";
import { matchesPayPalMoney, paypalMoney, paypalRequestId } from "./paypal-money.ts";

type Client = ReturnType<typeof createPayPalClient>;
const valid = (id: string) => /^[A-Za-z0-9-]{1,64}$/.test(id);

export async function refundPayPalSale(client: Client, input: Readonly<{ saleId: string; amount: Money; idempotencyKey: string }>) {
  if (!valid(input.saleId)) throw new TypeError("Invalid PayPal sale ID");
  const amount = paypalMoney(input.amount);
  return client.request({ method: "POST", path: `/v1/payments/sale/${input.saleId}/refund`, body: { amount: { currency: amount.currency_code, total: amount.value } },
    idempotencyKey: await paypalRequestId(input.idempotencyKey, "sale_refund"), representation: true });
}

export function getPayPalSale(client: Client, saleId: string) {
  if (!valid(saleId)) throw new TypeError("Invalid PayPal sale ID");
  return client.request({ method: "GET", path: `/v1/payments/sale/${saleId}` });
}

export function getPayPalSaleRefund(client: Client, refundId: string) {
  if (!valid(refundId)) throw new TypeError("Invalid PayPal refund ID");
  return client.request({ method: "GET", path: `/v1/payments/refund/${refundId}` });
}

export function normalizePayPalSaleRefund(refund: Readonly<Record<string, unknown>>, expected: Readonly<{ saleId: string; amount: Money }>) {
  const amount = refund.amount && typeof refund.amount === "object" && !Array.isArray(refund.amount) ? refund.amount as Record<string, unknown> : {};
  const states = { completed: "succeeded", pending: "pending", failed: "failed", cancelled: "failed" } as const;
  const status = typeof refund.state === "string" && Object.hasOwn(states, refund.state) ? states[refund.state as keyof typeof states] : undefined;
  if (typeof refund.id !== "string" || !valid(refund.id) || refund.sale_id !== expected.saleId || !status ||
    !matchesPayPalMoney({ currency_code: amount.currency, value: amount.total }, expected.amount)) throw new Error("Invalid PayPal sale refund response");
  return { id: refund.id, status };
}
