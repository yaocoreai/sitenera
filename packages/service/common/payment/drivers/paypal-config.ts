import type { CheckoutSettings, PaymentSourceSettings } from "../registry.ts";
import type { CheckoutPurchase } from "../contracts.ts";
import { paypalMoney } from "./paypal-money.ts";

export function parsePayPalSourceSettings(value: Readonly<Record<string, unknown>>): PaymentSourceSettings {
  if ((value.mode !== "test" && value.mode !== "live") || typeof value.accountId !== "string" || !/^[\x21-\x7e]{1,255}$/.test(value.accountId) || value.accountId.includes(":") ||
    typeof value.merchantId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(value.merchantId) ||
    typeof value.apiKey !== "string" || !/^[\x21-\x7e]{1,512}$/.test(value.apiKey)) throw new Error("Payment source configuration changed");
  return { accountId: value.accountId, mode: value.mode, apiKey: value.apiKey, options: { merchantId: value.merchantId } };
}

export function parsePayPalCheckoutSettings(value: Readonly<Record<string, unknown>>): CheckoutSettings {
  let source: PaymentSourceSettings;
  try { source = parsePayPalSourceSettings(value); } catch { throw new Error("Payment driver is not configured"); }
  if (typeof value.webhookId !== "string" || !/^[A-Za-z0-9-]{1,128}$/.test(value.webhookId)) throw new Error("Payment driver is not configured");
  return { ...source, enabled: value.enabled === true };
}

export function validatePayPalCheckoutInput(input: Readonly<{ purchase: CheckoutPurchase }>) {
  if (!input.purchase.description.trim() || input.purchase.description.length > 127 ||
    (input.purchase.kind === "recurring" && input.purchase.trialDays !== undefined && input.purchase.trialDays > 365)) throw new TypeError("Invalid PayPal checkout");
  paypalMoney(input.purchase.amount);
}
