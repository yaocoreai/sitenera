import { assertMoney, type Money } from "../contracts.ts";

export function waffoMoney(value: Money): string {
  assertMoney(value);
  const scale = new Intl.NumberFormat("en", { style: "currency", currency: value.currency }).resolvedOptions().maximumFractionDigits;
  if (scale === undefined || scale < 0 || scale > 3) throw new TypeError("Unsupported Waffo currency");
  const digits = String(value.amount).padStart(scale + 1, "0");
  return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
}

export function matchesWaffoMoney(value: unknown, expected: Money): boolean {
  if (typeof value !== "string" || value.length > 40 || !/^(0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return false;
  const normalize = (amount: string) => { const [whole, fraction = ""] = amount.split("."); return `${whole}.${fraction.replace(/0+$/, "")}`; };
  return normalize(value) === normalize(waffoMoney(expected));
}
