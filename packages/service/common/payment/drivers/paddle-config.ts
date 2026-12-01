import type { CheckoutPurchase } from "../contracts.ts";
import type { CheckoutSettings, PaymentSourceSettings } from "../registry.ts";

const taxCategories = new Set(["digital-goods", "ebooks", "implementation-services", "professional-services", "saas", "software-programming-services", "standard", "training-services", "website-hosting"]);
const currencies = new Set(["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "HKD", "SGD", "SEK", "ARS", "BRL", "CLP", "CNY", "COP", "CZK", "DKK", "HUF", "ILS", "INR", "KRW", "MXN", "NOK", "NZD", "PEN", "PLN", "RUB", "THB", "TRY", "TWD", "UAH", "VND", "ZAR"]);

export function parsePaddleSourceSettings(value: Readonly<Record<string, unknown>>): PaymentSourceSettings {
  if ((value.mode !== "test" && value.mode !== "live") || typeof value.accountId !== "string" || !/^ntfset_[a-z0-9]{26}$/.test(value.accountId) ||
    typeof value.apiKey !== "string" || !/^[\x21-\x7e]{1,512}$/.test(value.apiKey) || typeof value.checkoutPage !== "string" ||
    typeof value.taxCategory !== "string" || !taxCategories.has(value.taxCategory) || typeof value.clientToken !== "string" ||
    !(value.mode === "test" ? /^test_[A-Za-z0-9]{27}$/ : /^live_[A-Za-z0-9]{27}$/).test(value.clientToken)) throw new Error("Payment source configuration changed");
  let page: URL;
  try { page = new URL(value.checkoutPage); } catch { throw new Error("Payment source configuration changed"); }
  if (page.protocol !== "https:" || page.username || page.password || page.search || page.hash) throw new Error("Payment source configuration changed");
  return { accountId: value.accountId, mode: value.mode, apiKey: value.apiKey, options: { checkoutPage: page.toString(), taxCategory: value.taxCategory, clientToken: value.clientToken } };
}

export function parsePaddleCheckoutSettings(value: Readonly<Record<string, unknown>>): CheckoutSettings {
  let source: PaymentSourceSettings;
  try { source = parsePaddleSourceSettings(value); } catch { throw new Error("Payment driver is not configured"); }
  if (typeof value.webhookSecret !== "string" || !/^pdl_ntfset_[A-Za-z0-9]{26}_[A-Za-z0-9]{32}$/.test(value.webhookSecret)) throw new Error("Payment driver is not configured");
  return { ...source, enabled: value.enabled === true };
}

export function validatePaddleCheckoutInput(input: Readonly<{ purchase: CheckoutPurchase }>) {
  if (input.purchase.description.trim().length < 2 || input.purchase.description.length > 200 || !currencies.has(input.purchase.amount.currency)) throw new TypeError("Invalid Paddle checkout");
}
