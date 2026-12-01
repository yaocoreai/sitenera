import { verifyWebhook } from "@waffo/pancake-ts";
import { PaymentWebhookRejected } from "../driver-capabilities.ts";

export function verifyWaffoWebhook(input: Readonly<{ body: Uint8Array; signature: string | null; mode: "test" | "live"; storeId: string; publicKey?: string }>) {
  const parts = input.signature?.split(",").map((part) => part.trim()) ?? [];
  if (parts.filter((part) => part.startsWith("t=")).length !== 1 || parts.filter((part) => part.startsWith("v1=")).length !== 1 || parts.length !== 2) throw new PaymentWebhookRejected("Invalid Waffo webhook");
  let value: unknown;
  try {
    const body = new TextDecoder("utf-8", { fatal: true }).decode(input.body);
    value = verifyWebhook(body, input.signature, { environment: input.mode === "test" ? "test" : "prod", ...(input.publicKey ? { publicKey: input.publicKey } : {}) });
  } catch { throw new PaymentWebhookRejected("Invalid Waffo webhook"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PaymentWebhookRejected("Invalid Waffo webhook");
  const event = value as Readonly<Record<string, unknown>>;
  if (typeof event.id !== "string" || !/^[\x21-\x7e]{1,255}$/.test(event.id) ||
    typeof event.eventId !== "string" || !/^[\x21-\x7e]{1,255}$/.test(event.eventId) || typeof event.eventType !== "string" || !/^[a-z][a-z0-9_.]{0,127}$/.test(event.eventType) ||
    event.storeId !== input.storeId || event.mode !== (input.mode === "test" ? "test" : "prod") || !event.data || typeof event.data !== "object" || Array.isArray(event.data)) throw new PaymentWebhookRejected("Invalid Waffo webhook");
  return event;
}
