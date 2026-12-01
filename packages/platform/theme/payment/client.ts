export type PaymentAudience = "guest" | "member";
export type PaymentCheckoutStatus = "creating" | "open" | "completed" | "expired" | "failed" | "unknown";
export type PaymentCheckout = Readonly<{
  id: string; status: PaymentCheckoutStatus; url?: string;
  clientAction?: Readonly<{ sdk: string; data: Readonly<Record<string, unknown>> }>;
  chargeStatus?: "pending" | "succeeded" | "failed";
  subscriptionStatus?: "pending" | "trialing" | "active" | "past_due" | "paused" | "canceled" | "ended";
}>;
export type PaymentMethod = Readonly<{
  key: string;
  capabilities: Readonly<{
    oneTime: boolean; recurring: boolean; adHocAmount: boolean; trial: boolean;
    refund: "none" | "full" | "partial"; cancellation: readonly ("now" | "period_end")[];
  }>;
}>;

export class PaymentClientError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "PaymentClientError";
    this.status = status;
    this.code = code;
  }
}

export async function listPaymentMethods(): Promise<readonly PaymentMethod[]> {
  const value = await request("/_/public/payment/methods");
  if (!Array.isArray(value)) throw new PaymentClientError(502, "payment_invalid_response", "Invalid payment response");
  return value as PaymentMethod[];
}

export async function openCheckout(input: Readonly<{ audience: PaymentAudience; checkoutId: string }>): Promise<PaymentCheckout> {
  const result = checkout(await request(`/_/${input.audience}/payment/checkout-open`, { checkoutId: input.checkoutId }));
  await navigate(result);
  return result;
}

export async function readCheckout(input: Readonly<{ audience: PaymentAudience; checkoutId: string }>): Promise<PaymentCheckout> {
  const query = new URLSearchParams({ checkoutId: input.checkoutId });
  return checkout(await request(`/_/${input.audience}/payment/checkout-status?${query}`));
}

async function request(path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: body === undefined ? "GET" : "POST", credentials: "same-origin",
      headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new PaymentClientError(0, "payment_network_error", "Payment service could not be reached");
  }
  let envelope: unknown;
  try {
    envelope = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw new PaymentClientError(0, "payment_network_error", "Payment response could not be read");
    envelope = null;
  }
  if (!response.ok || !envelope || typeof envelope !== "object" || !("data" in envelope)) {
    const error = envelope && typeof envelope === "object" && "error" in envelope ? envelope.error : undefined;
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "payment_request_failed";
    throw new PaymentClientError(response.status, code, "Payment request failed");
  }
  return envelope.data;
}

function checkout(value: unknown): PaymentCheckout {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" ||
    !("status" in value) || typeof value.status !== "string" ||
    !["creating", "open", "completed", "expired", "failed", "unknown"].includes(value.status)) {
    throw new PaymentClientError(502, "payment_invalid_response", "Invalid payment response");
  }
  const url = "url" in value ? value.url : undefined;
  if (url !== undefined) {
    if (typeof url !== "string") throw new PaymentClientError(502, "payment_invalid_response", "Invalid payment URL");
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new PaymentClientError(502, "payment_invalid_response", "Invalid payment URL"); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new PaymentClientError(502, "payment_invalid_response", "Invalid payment URL");
  }
  const chargeStatus = "chargeStatus" in value ? value.chargeStatus : undefined;
  const clientAction = "clientAction" in value ? value.clientAction : undefined;
  if (clientAction !== undefined && (value.status !== "open" || url !== undefined || !clientAction || typeof clientAction !== "object" || Array.isArray(clientAction) ||
    !("sdk" in clientAction) || typeof clientAction.sdk !== "string" || !/^[a-z][a-z0-9._-]{0,63}$/.test(clientAction.sdk) ||
    !("data" in clientAction) || !clientAction.data || typeof clientAction.data !== "object" || Array.isArray(clientAction.data))) {
    throw new PaymentClientError(502, "payment_invalid_response", "Invalid payment client action");
  }
  const subscriptionStatus = "subscriptionStatus" in value ? value.subscriptionStatus : undefined;
  if ((chargeStatus !== undefined && (typeof chargeStatus !== "string" || !["pending", "succeeded", "failed"].includes(chargeStatus))) ||
    (subscriptionStatus !== undefined && (typeof subscriptionStatus !== "string" || !["pending", "trialing", "active", "past_due", "paused", "canceled", "ended"].includes(subscriptionStatus)))) {
    throw new PaymentClientError(502, "payment_invalid_response", "Invalid payment status");
  }
  return { id: value.id, status: value.status as PaymentCheckoutStatus, ...(typeof url === "string" ? { url } : {}),
    ...(clientAction ? { clientAction: clientAction as NonNullable<PaymentCheckout["clientAction"]> } : {}),
    ...(chargeStatus ? { chargeStatus: chargeStatus as NonNullable<PaymentCheckout["chargeStatus"]> } : {}),
    ...(subscriptionStatus ? { subscriptionStatus: subscriptionStatus as NonNullable<PaymentCheckout["subscriptionStatus"]> } : {}) };
}

async function navigate(value: PaymentCheckout) {
  if (value.status === "open" && value.url) window.location.assign(value.url);
  if (value.status === "open" && value.clientAction?.sdk === "paddle") {
    try { await (await import("./paddle.ts")).openPaddleCheckout(value.clientAction.data); }
    catch { throw new PaymentClientError(0, "payment_checkout_unavailable", "Payment checkout could not be opened"); }
  }
}
