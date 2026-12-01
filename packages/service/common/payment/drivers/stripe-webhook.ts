import type { VerifiedPaymentEvent } from "../contracts.ts";
import { PaymentWebhookRejected } from "../driver-capabilities.ts";

const encoder = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true });

export class StripeWebhookRejected extends PaymentWebhookRejected {
  constructor(message: string) { super(message); this.name = "StripeWebhookRejected"; }
}

export async function verifyStripeWebhook(input: Readonly<{
  body: Uint8Array;
  signature: string | null;
  secret: string;
  now?: number;
  toleranceSeconds?: number;
}>): Promise<VerifiedPaymentEvent> {
  if (!input.secret || !input.signature) throw new StripeWebhookRejected("Invalid Stripe webhook signature");
  const parts = input.signature.split(",").map((part) => part.trim().split("=", 2));
  const timestamps = parts.filter(([key]) => key === "t").map(([, value]) => value);
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  const timestamp = timestamps[0];
  if (timestamps.length !== 1 || !timestamp || !/^\d+$/.test(timestamp) || !signatures.length) {
    throw new StripeWebhookRejected("Invalid Stripe webhook signature");
  }
  const seconds = Number(timestamp);
  const tolerance = input.toleranceSeconds ?? 300;
  const now = input.now ?? Date.now();
  if (!Number.isSafeInteger(seconds) || !Number.isFinite(now) || !Number.isFinite(tolerance) || tolerance < 0 ||
    Math.abs(Math.floor(now / 1000) - seconds) > tolerance) {
    throw new StripeWebhookRejected("Expired Stripe webhook signature");
  }
  const prefix = encoder.encode(`${timestamp}.`);
  const message = new Uint8Array(prefix.length + input.body.length);
  message.set(prefix);
  message.set(input.body, prefix.length);
  const key = await crypto.subtle.importKey("raw", encoder.encode(input.secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  let valid = false;
  for (const candidate of signatures) {
    if (!candidate || !/^[0-9a-f]{64}$/i.test(candidate)) continue;
    const signature = new Uint8Array(candidate.match(/../g)!.map((pair) => parseInt(pair, 16)));
    if (await crypto.subtle.verify("HMAC", key, signature, message)) valid = true;
  }
  if (!valid) throw new StripeWebhookRejected("Invalid Stripe webhook signature");
  let value: unknown;
  try { value = JSON.parse(utf8.decode(input.body)); } catch { throw new StripeWebhookRejected("Invalid Stripe webhook payload"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new StripeWebhookRejected("Invalid Stripe webhook payload");
  const event = value as Record<string, unknown>;
  if (typeof event.id !== "string" || !event.id || typeof event.type !== "string" || !event.type ||
    typeof event.livemode !== "boolean" || !event.data || typeof event.data !== "object" || Array.isArray(event.data) ||
    (event.account !== undefined && typeof event.account !== "string")) {
    throw new StripeWebhookRejected("Invalid Stripe webhook payload");
  }
  return { id: event.id, type: event.type, live: event.livemode, data: event.data as Record<string, unknown>,
    ...(typeof event.account === "string" ? { account: event.account } : {}) };
}
