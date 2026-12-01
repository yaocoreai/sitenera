import type { CheckoutPurchase } from "../contracts.ts";
import type { CheckoutSettings, PaymentSourceSettings } from "../registry.ts";

export function parseCreemSourceSettings(value: Readonly<Record<string, unknown>>): PaymentSourceSettings {
  if ((value.mode !== "test" && value.mode !== "live") || typeof value.accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.accountId) ||
    typeof value.apiKey !== "string" || !/^[\x21-\x7e]{1,512}$/.test(value.apiKey) ||
    typeof value.webhookId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value.webhookId) ||
    !["saas", "digital-goods-service", "ebooks"].includes(String(value.taxCategory))) throw new Error("Payment source configuration changed");
  return { accountId: value.accountId, mode: value.mode, apiKey: value.apiKey, options: { webhookId: value.webhookId, taxCategory: value.taxCategory as string } };
}

export function parseCreemCheckoutSettings(value: Readonly<Record<string, unknown>>): CheckoutSettings {
  let source: PaymentSourceSettings;
  try { source = parseCreemSourceSettings(value); } catch { throw new Error("Payment driver is not configured"); }
  if (typeof value.webhookSecret !== "string" || !/^[\x21-\x7e]{1,512}$/.test(value.webhookSecret)) throw new Error("Payment driver is not configured");
  return { ...source, enabled: value.enabled === true };
}

export function validateCreemCheckoutInput(input: Readonly<{ purchase: CheckoutPurchase }>) {
  const purchase = input.purchase;
  if ((purchase.amount.currency !== "USD" && purchase.amount.currency !== "EUR") || purchase.amount.amount < 100 || !purchase.description.trim()) throw new TypeError("Invalid Creem checkout");
}
