import type { CheckoutSettings, PaymentSourceSettings } from "../registry.ts";

export function isStripeApiKey(value: unknown, mode: unknown): value is string {
  if (typeof value !== "string" || (mode !== "test" && mode !== "live") || /[\r\n]/.test(value)) return false;
  return ["sk", "rk"].some((kind) => {
    const prefix = `${kind}_${mode}_`;
    return value.startsWith(prefix) && value.length > prefix.length;
  });
}

export function parseStripeSourceSettings(value: Readonly<Record<string, unknown>>): PaymentSourceSettings {
  if ((value.mode !== "test" && value.mode !== "live") || typeof value.accountId !== "string" || !/^acct_[a-zA-Z0-9]+$/.test(value.accountId) ||
    !isStripeApiKey(value.apiKey, value.mode)) throw new Error("Payment source configuration changed");
  return { accountId: value.accountId, mode: value.mode, apiKey: value.apiKey };
}

export function parseStripeCheckoutSettings(value: Readonly<Record<string, unknown>>): CheckoutSettings {
  let source: PaymentSourceSettings;
  try { source = parseStripeSourceSettings(value); }
  catch { throw new Error("Payment driver is not configured"); }
  if (typeof value.webhookSecret !== "string" || !value.webhookSecret.startsWith("whsec_")) {
    throw new Error("Payment driver is not configured");
  }
  return { ...source, enabled: value.enabled === true };
}
