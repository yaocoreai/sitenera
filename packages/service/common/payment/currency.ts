import type { Config } from "../config/contracts.ts";

export const paymentCurrencyConfigKey = "payment.currency";

function normalizeCurrency(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z]{3}$/i.test(value.trim())) throw new Error("Payment currency is not configured");
  return value.trim().toUpperCase();
}

export async function readPaymentCurrency(config: Config): Promise<string> {
  return normalizeCurrency((await config.get(paymentCurrencyConfigKey))?.value);
}

export async function preparePaymentCurrency(config: Config, currency: string) {
  const value = normalizeCurrency(currency);
  const current = await config.get(paymentCurrencyConfigKey);
  if (current && normalizeCurrency(current.value) !== value) throw new Error("Payment currency cannot be changed");
  return config.prepareSet(paymentCurrencyConfigKey, { value, visibility: "private" }, "system", current?.version ?? 0);
}

export function preparePaymentCurrencyRemoval(config: Config) {
  return config.prepareDelete(paymentCurrencyConfigKey, "system");
}
