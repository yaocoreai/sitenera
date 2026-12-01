import { PaymentWebhookRejected } from "../driver-capabilities.ts";

const encoder = new TextEncoder();

async function verifyHmac(secret: string, signatures: readonly string[], body: Uint8Array) {
  if (!secret || body.length > 1024 * 1024) throw new PaymentWebhookRejected("Invalid payment webhook signature");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  let valid = false;
  for (const signature of signatures) {
    if (!/^[a-f0-9]{64}$/i.test(signature)) continue;
    const bytes = new Uint8Array(signature.match(/../g)!.map((pair) => parseInt(pair, 16)));
    if (await crypto.subtle.verify("HMAC", key, bytes, Uint8Array.from(body))) valid = true;
  }
  if (!valid) throw new PaymentWebhookRejected("Invalid payment webhook signature");
}

function parseEvent(body: Uint8Array): Readonly<Record<string, unknown>> {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); }
  catch { throw new PaymentWebhookRejected("Invalid payment webhook body"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PaymentWebhookRejected("Invalid payment webhook body");
  return value as Readonly<Record<string, unknown>>;
}

export async function verifyCreemWebhook(input: Readonly<{ body: Uint8Array; signature: string | null; secret: string }>) {
  await verifyHmac(input.secret, input.signature ? [input.signature] : [], input.body);
  return parseEvent(input.body);
}

export async function verifyPaddleWebhook(input: Readonly<{ body: Uint8Array; signature: string | null; secret: string; now?: number; toleranceSeconds?: number }>) {
  const fields = (input.signature ?? "").split(";").map((part) => part.trim().split("=", 2));
  const timestamps = fields.filter(([key]) => key === "ts").map(([, value]) => value);
  const signatures = fields.filter(([key]) => key === "h1").map(([, value]) => value ?? "");
  const timestamp = timestamps[0];
  const tolerance = input.toleranceSeconds ?? 5;
  const now = input.now ?? Date.now();
  if (timestamps.length !== 1 || !timestamp || !/^\d+$/.test(timestamp) || !Number.isSafeInteger(Number(timestamp)) ||
    !Number.isFinite(tolerance) || tolerance < 0 || !Number.isFinite(now) || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > tolerance) {
    throw new PaymentWebhookRejected("Invalid Paddle webhook timestamp");
  }
  const prefix = encoder.encode(`${timestamp}:`);
  const signed = new Uint8Array(prefix.length + input.body.length);
  signed.set(prefix);
  signed.set(input.body, prefix.length);
  await verifyHmac(input.secret, signatures, signed);
  return parseEvent(input.body);
}
