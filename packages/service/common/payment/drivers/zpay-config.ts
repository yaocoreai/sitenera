import type { CheckoutSettings, PaymentSourceSettings } from "../registry.ts";
import type { CheckoutPurchase } from "../contracts.ts";

export function parseZPaySourceSettings(value: Readonly<Record<string, unknown>>): PaymentSourceSettings {
  if (value.mode !== "live" || typeof value.accountId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(value.accountId) ||
    typeof value.apiKey !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(value.apiKey) ||
    (value.channel !== "alipay" && value.channel !== "wxpay") || typeof value.webhookOrigin !== "string") throw new Error("Payment source configuration changed");
  let origin: URL;
  try { origin = new URL(value.webhookOrigin); } catch { throw new Error("Payment source configuration changed"); }
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("Payment source configuration changed");
  return { accountId: value.accountId, mode: "live", apiKey: value.apiKey, options: { channel: value.channel, webhookOrigin: origin.origin } };
}

export function parseZPayCheckoutSettings(value: Readonly<Record<string, unknown>>): CheckoutSettings {
  let source: PaymentSourceSettings;
  try { source = parseZPaySourceSettings(value); } catch { throw new Error("Payment driver is not configured"); }
  return { ...source, enabled: value.enabled === true };
}

export function validateZPayCheckoutInput(input: Readonly<{ purchase: CheckoutPurchase; returnUrl: string }>) {
  if (input.purchase.kind !== "one_time" || input.purchase.amount.currency !== "CNY" || input.purchase.description.length > 100) throw new TypeError("Invalid ZPAY checkout");
  const url = new URL(input.returnUrl);
  if (url.search || url.hash) throw new TypeError("ZPAY return URL cannot contain query parameters or a fragment");
}

export function createZPayCheckoutId(): string {
  let result = "";
  while (result.length < 32) {
    for (const byte of crypto.getRandomValues(new Uint8Array(48))) {
      if (result.length === 0) { if (byte < 252) result += String(byte % 9 + 1); }
      else if (byte < 250) result += String(byte % 10);
      if (result.length === 32) break;
    }
  }
  return result;
}
