import type { CheckoutSettings, PaymentSourceSettings } from "../registry.ts";
import type { CheckoutPurchase } from "../contracts.ts";
import { checkoutReturnUrl } from "../return-url.ts";

const categories = new Set(["digital_goods", "saas", "software", "ebook", "online_course", "consulting", "professional_service"]);

export function parseWaffoSourceSettings(value: Readonly<Record<string, unknown>>): PaymentSourceSettings {
  if ((value.mode !== "test" && value.mode !== "live") || typeof value.accountId !== "string" || !/^MER_[A-Za-z0-9]{22}$/.test(value.accountId) ||
    typeof value.storeId !== "string" || !/^STO_[A-Za-z0-9]{22}$/.test(value.storeId) || typeof value.apiKey !== "string" || value.apiKey.length < 64 || value.apiKey.length > 4096 ||
    typeof value.taxCategory !== "string" || !categories.has(value.taxCategory)) throw new Error("Payment source configuration changed");
  return { accountId: value.accountId, mode: value.mode, apiKey: value.apiKey, options: { storeId: value.storeId, taxCategory: value.taxCategory } };
}

export function parseWaffoCheckoutSettings(value: Readonly<Record<string, unknown>>): CheckoutSettings {
  try { return { ...parseWaffoSourceSettings(value), enabled: value.enabled === true }; }
  catch { throw new Error("Payment driver is not configured"); }
}

export function validateWaffoCheckoutInput(input: Readonly<{ purchase: CheckoutPurchase; returnUrl: string }>) {
  if (!input.purchase.description.trim() || input.purchase.description.length > 64 || checkoutReturnUrl(input.returnUrl, "00000000-0000-4000-8000-000000000000").length > 512 ||
    (input.purchase.kind === "recurring" && input.purchase.trialDays !== undefined && input.purchase.trialDays > 365)) throw new TypeError("Invalid Waffo checkout");
}
