import { PaymentWebhookRejected } from "../driver-capabilities.ts";
import type { createPayPalClient } from "./paypal-client.ts";

type PayPalClient = ReturnType<typeof createPayPalClient>;

export async function verifyPayPalWebhook(input: Readonly<{ client: PayPalClient; body: Uint8Array; headers: Headers; webhookId: string }>) {
  if (!/^[A-Za-z0-9-]{1,128}$/.test(input.webhookId) || input.body.length === 0 || input.body.length > 1024 * 1024) throw new PaymentWebhookRejected("Invalid PayPal webhook");
  const header = (name: string) => {
    const value = input.headers.get(name);
    if (!value || value.length > 2048 || /[\r\n]/.test(value)) throw new PaymentWebhookRejected("Invalid PayPal webhook headers");
    return value;
  };
  let event: unknown;
  try { event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.body)); }
  catch { throw new PaymentWebhookRejected("Invalid PayPal webhook body"); }
  if (!event || typeof event !== "object" || Array.isArray(event) ||
    typeof (event as Record<string, unknown>).id !== "string" || typeof (event as Record<string, unknown>).event_type !== "string") {
    throw new PaymentWebhookRejected("Invalid PayPal webhook body");
  }
  const result = await input.client.request({ method: "POST", path: "/v1/notifications/verify-webhook-signature", body: {
    auth_algo: header("paypal-auth-algo"), cert_url: header("paypal-cert-url"),
    transmission_id: header("paypal-transmission-id"), transmission_sig: header("paypal-transmission-sig"),
    transmission_time: header("paypal-transmission-time"), webhook_id: input.webhookId, webhook_event: event,
  } });
  if (result.verification_status !== "SUCCESS") throw new PaymentWebhookRejected("Invalid PayPal webhook signature");
  return event as Readonly<{ id: string; event_type: string }> & Readonly<Record<string, unknown>>;
}
