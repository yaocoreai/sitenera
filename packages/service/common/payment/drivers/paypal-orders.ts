import type { Money } from "../contracts.ts";
import { matchesPayPalMoney, paypalMoney, paypalRequestId } from "./paypal-money.ts";
import type { createPayPalClient } from "./paypal-client.ts";

type PayPalClient = ReturnType<typeof createPayPalClient>;
type OrderInput = Readonly<{ checkoutId: string; merchantId: string; amount: Money; description: string; returnUrl: string; cancelUrl: string; idempotencyKey: string }>;

export async function createPayPalOrder(client: PayPalClient, input: OrderInput) {
  if (!input.checkoutId || !/^[A-Za-z0-9]{1,64}$/.test(input.merchantId) || !input.description.trim()) throw new TypeError("Invalid PayPal order");
  return client.request({ method: "POST", path: "/v2/checkout/orders", representation: true, idempotencyKey: await paypalRequestId(input.idempotencyKey, "order"), body: {
    intent: "CAPTURE",
    purchase_units: [{ reference_id: input.checkoutId, custom_id: input.checkoutId, description: input.description, payee: { merchant_id: input.merchantId }, amount: paypalMoney(input.amount) }],
    payment_source: { paypal: { experience_context: { user_action: "PAY_NOW", return_url: input.returnUrl, cancel_url: input.cancelUrl } } },
  } });
}

export function normalizePayPalOrder(order: Readonly<Record<string, unknown>>, expected: Readonly<{ checkoutId: string; merchantId: string; amount: Money; mode: "test" | "live" }>) {
  const units = Array.isArray(order.purchase_units) ? order.purchase_units : [];
  const unit = units.length === 1 && units[0] && typeof units[0] === "object" ? units[0] as Record<string, unknown> : undefined;
  const amount = unit?.amount && typeof unit.amount === "object" ? unit.amount as Record<string, unknown> : undefined;
  const payee = unit?.payee && typeof unit.payee === "object" ? unit.payee as Record<string, unknown> : undefined;
  const links = Array.isArray(order.links) ? order.links : [];
  const link = links.find((item) => item && typeof item === "object" && ["approve", "payer-action"].includes(String((item as Record<string, unknown>).rel)) && typeof (item as Record<string, unknown>).href === "string") as Record<string, unknown> | undefined;
  let approval: URL;
  try { approval = new URL(String(link?.href ?? "")); } catch { throw new Error("Invalid PayPal order response"); }
  const allowedHost = expected.mode === "test" ? "www.sandbox.paypal.com" : "www.paypal.com";
  if (typeof order.id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(order.id) || order.status !== "PAYER_ACTION_REQUIRED" && order.status !== "CREATED" ||
    unit?.custom_id !== expected.checkoutId || unit.reference_id !== expected.checkoutId || payee?.merchant_id !== expected.merchantId ||
    !matchesPayPalMoney(amount, expected.amount) || approval.protocol !== "https:" || approval.hostname !== allowedHost || approval.username || approval.password || approval.port) throw new Error("Invalid PayPal order response");
  return { id: order.id, url: approval.toString() };
}

export async function capturePayPalOrder(client: PayPalClient, input: Readonly<{ orderId: string; idempotencyKey: string }>) {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(input.orderId)) throw new TypeError("Invalid PayPal order ID");
  return client.request({ method: "POST", path: `/v2/checkout/orders/${encodeURIComponent(input.orderId)}/capture`, body: {}, representation: true, idempotencyKey: await paypalRequestId(input.idempotencyKey, "capture") });
}

export async function getPayPalOrder(client: PayPalClient, orderId: string) {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(orderId)) throw new TypeError("Invalid PayPal order ID");
  return client.request({ method: "GET", path: `/v2/checkout/orders/${encodeURIComponent(orderId)}` });
}

export function assertPayPalOrderIdentity(order: Readonly<Record<string, unknown>>, expected: Readonly<{ orderId: string; checkoutId: string; merchantId: string; amount: Money }>) {
  const units = Array.isArray(order.purchase_units) ? order.purchase_units : [];
  const unit = units.length === 1 && units[0] && typeof units[0] === "object" ? units[0] as Record<string, unknown> : undefined;
  const payee = unit?.payee && typeof unit.payee === "object" ? unit.payee as Record<string, unknown> : undefined;
  const amount = unit?.amount && typeof unit.amount === "object" ? unit.amount as Record<string, unknown> : undefined;
  if (order.id !== expected.orderId || unit?.reference_id !== expected.checkoutId || unit.custom_id !== expected.checkoutId ||
    payee?.merchant_id !== expected.merchantId || !matchesPayPalMoney(amount, expected.amount)) {
    throw new Error("Invalid PayPal order identity");
  }
}

export function normalizePayPalCapture(order: Readonly<Record<string, unknown>>, expected: Readonly<{ orderId: string; checkoutId: string; merchantId: string; amount: Money }>) {
  const units = Array.isArray(order.purchase_units) ? order.purchase_units : [];
  const unit = units.length === 1 && units[0] && typeof units[0] === "object" ? units[0] as Record<string, unknown> : undefined;
  const payee = unit?.payee && typeof unit.payee === "object" ? unit.payee as Record<string, unknown> : undefined;
  const payments = unit?.payments && typeof unit.payments === "object" ? unit.payments as Record<string, unknown> : undefined;
  const captures = Array.isArray(payments?.captures) ? payments.captures : [];
  const capture = captures.length === 1 && captures[0] && typeof captures[0] === "object" ? captures[0] as Record<string, unknown> : undefined;
  const amount = capture?.amount && typeof capture.amount === "object" ? capture.amount as Record<string, unknown> : undefined;
  const statuses = { COMPLETED: "succeeded", PENDING: "pending", DECLINED: "failed", FAILED: "failed" } as const;
  const status = typeof capture?.status === "string" && Object.hasOwn(statuses, capture.status) ? statuses[capture.status as keyof typeof statuses] : undefined;
  if (order.id !== expected.orderId || unit?.reference_id !== expected.checkoutId || unit.custom_id !== expected.checkoutId || payee?.merchant_id !== expected.merchantId ||
    typeof capture?.id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(capture.id) || !status ||
    !matchesPayPalMoney(amount, expected.amount)) throw new Error("Invalid PayPal capture response");
  return { id: capture.id, status };
}
