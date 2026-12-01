import { assertMoney, type Money } from "../contracts.ts";

const supportedCurrencies = new Set(["AUD", "BRL", "CAD", "CNY", "CZK", "DKK", "EUR", "HKD", "HUF", "ILS", "JPY", "MYR", "MXN", "TWD", "NZD", "NOK", "PHP", "PLN", "GBP", "RUB", "SGD", "SEK", "CHF", "THB", "USD"]);
const wholeCurrencies = new Set(["HUF", "JPY", "TWD"]);

export function paypalMoney(money: Money): Readonly<{ currency_code: string; value: string }> {
  assertMoney(money);
  const currency = money.currency.toUpperCase();
  if (!supportedCurrencies.has(currency)) throw new TypeError("Unsupported PayPal currency");
  const scale = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const digits = String(money.amount).padStart(scale + 1, "0");
  if (wholeCurrencies.has(currency)) {
    const divisor = 10 ** scale;
    if (money.amount % divisor !== 0) throw new TypeError("PayPal currency does not support fractional units");
    return { currency_code: currency, value: String(money.amount / divisor) };
  }
  return { currency_code: currency, value: scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits };
}

export function matchesPayPalMoney(value: unknown, expected: Money): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = value as Record<string, unknown>;
  const wanted = paypalMoney(expected);
  if (actual.currency_code !== wanted.currency_code || typeof actual.value !== "string" || actual.value.length > 40 || !/^(0|[1-9]\d*)(?:\.\d+)?$/.test(actual.value)) return false;
  const canonical = (amount: string) => {
    const [whole, fraction = ""] = amount.split(".");
    return `${whole}.${fraction.replace(/0+$/, "")}`;
  };
  return canonical(actual.value) === canonical(wanted.value);
}

export async function paypalRequestId(operationKey: string, step: string): Promise<string> {
  if (!operationKey || !/^[a-z_]{1,32}$/.test(step)) throw new TypeError("Invalid PayPal operation identity");
  const bytes = new TextEncoder().encode(JSON.stringify([operationKey, step]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
